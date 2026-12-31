import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

const SECRET_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SECRET_B = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const EXPORT_PASSPHRASE = 'correct-horse-battery';

const MAIN_ENTRY = path.resolve('apps/desktop/dist/main.mjs');

async function launchDesktopApp(userDataDir: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      EWA_USER_DATA_DIR: userDataDir,
      EWA_ELECTRON_E2E: '1',
    },
  });
}

test('Electron desktop E2E: hardening, disk encryption, restart persistence, export/import, network block, and wipe', async () => {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ewa-electron-e2e-'));
  let app: ElectronApplication | null = null;

  try {
    app = await launchDesktopApp(userDataDir);
    const page = await app.firstWindow();

    // 1. Process, Sandbox, App Name & CSP Hardening Check
    await expect(page.getByTestId('empty-state')).toBeVisible({ timeout: 15_000 });
    const appName = await app.evaluate(({ app: electronApp }) => electronApp.getName());
    expect(appName).toBe('Everywhere Auth');

    const reloadResp = await page.reload();
    await expect(page.getByTestId('empty-state')).toBeVisible({ timeout: 15_000 });
    expect(reloadResp?.headers()['content-security-policy']).toContain("connect-src 'none'");
    expect(reloadResp?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(reloadResp?.headers()['x-content-type-options']).toBe('nosniff');

    const hardening = await page.evaluate(() => {
      const win = window as unknown as Record<string, unknown>;
      return {
        hasBridge: typeof win.everywhereAuth === 'object' && win.everywhereAuth !== null,
        hasRequire: typeof win.require !== 'undefined',
        hasProcess: typeof win.process !== 'undefined',
        href: window.location.href,
        popupBlocked: window.open('https://example.com') === null,
      };
    });
    expect(hardening.hasBridge).toBe(true);
    expect(hardening.hasRequire).toBe(false);
    expect(hardening.hasProcess).toBe(false);
    expect(hardening.href.startsWith('app://everywhere-auth/')).toBe(true);
    expect(hardening.popupBlocked).toBe(true);

    // 2. Add Account, Live Code, Copy & Real OS Clipboard Check (boundary-safe)
    await page.getByTestId('add-account-button').click();
    await expect(page.getByTestId('manual-entry-form')).toBeVisible();
    await page.getByTestId('input-issuer').fill('GitHub');
    await page.getByTestId('input-account-id').fill('alice@acme.io');
    await page.getByTestId('input-secret').fill(SECRET_A);
    await page.getByTestId('submit-add-account').click();

    await page.getByTestId('add-account-button').click();
    await page.getByTestId('input-issuer').fill('Gmail');
    await page.getByTestId('input-account-id').fill('alice@gmail.com');
    await page.getByTestId('input-secret').fill(SECRET_B);
    await page.getByTestId('submit-add-account').click();

    await expect(page.getByTestId('account-tile')).toHaveCount(2);

    await page.locator('[data-brand-slug="github"]').click();
    await expect(page.getByTestId('code-detail-modal')).toBeVisible();
    await expect(page.getByTestId('otp-code')).toHaveText(/^\d{3}\s+\d{3}$/);

    const otpBefore = (await page.getByTestId('otp-code').innerText()).replace(/\s+/g, '');
    await page.getByTestId('copy-code-button').click();
    await expect(page.getByTestId('copy-code-button')).toContainText(/Copied/i);
    const otpAfter = (await page.getByTestId('otp-code').innerText()).replace(/\s+/g, '');

    const clipboardText = await app.evaluate(({ clipboard }) => clipboard.readText());
    expect(clipboardText).toMatch(/^\d{6}$/);
    expect([otpBefore, otpAfter]).toContain(clipboardText);
    await page.getByTestId('close-code-detail').click();

    // 3. Zero Plaintext & 0o600 Permissions on Disk Verification (raw binary Buffer check)
    const vaultPath = path.join(userDataDir, 'vault.enc');
    const secretsPath = path.join(userDataDir, 'secrets.enc');
    const vaultDisk = await fs.readFile(vaultPath);
    const secretsDisk = await fs.readFile(secretsPath);
    for (const sensitive of [SECRET_A, SECRET_B, 'alice@acme.io', 'GitHub', 'Gmail']) {
      const needle = Buffer.from(sensitive, 'utf8');
      expect(vaultDisk.includes(needle)).toBe(false);
      expect(secretsDisk.includes(needle)).toBe(false);
    }
    if (process.platform !== 'win32') {
      expect((await fs.stat(vaultPath)).mode & 0o777).toBe(0o600);
      expect((await fs.stat(secretsPath)).mode & 0o777).toBe(0o600);
    }

    // 4. Encrypted Persistence Across App Restarts
    await app.close();
    app = await launchDesktopApp(userDataDir);
    const relaunchedPage = await app.firstWindow();
    await expect(relaunchedPage.getByTestId('account-tile')).toHaveCount(2, { timeout: 15_000 });
    await expect(relaunchedPage.getByText('GitHub', { exact: true })).toBeVisible();
    await expect(relaunchedPage.getByText('Gmail', { exact: true })).toBeVisible();

    // 5. Native Export (Cancel -> Stay on Form, then Save), Zero-Plaintext .ewa, Delete & Import Conflicts
    const backupPath = path.join(userDataDir, 'backup.ewa');
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined });
    });

    await relaunchedPage.getByTestId('menu-button').click();
    await relaunchedPage.getByTestId('menu-export').click();
    await relaunchedPage.getByTestId('export-passphrase').fill(EXPORT_PASSPHRASE);
    await relaunchedPage.getByTestId('export-passphrase-confirm').fill(EXPORT_PASSPHRASE);
    await relaunchedPage.getByTestId('export-submit').click();
    // Wait for Argon2id + canceled save dialog to settle and re-enable the submit button
    await expect(relaunchedPage.getByTestId('export-submit')).toHaveText(/Encrypt & Download/, {
      timeout: 15_000,
    });
    await expect(relaunchedPage.getByTestId('export-submit')).toBeEnabled();
    await expect(relaunchedPage.getByTestId('export-success')).toHaveCount(0);

    await app.evaluate(({ dialog }, targetPath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath });
    }, backupPath);
    await relaunchedPage.getByTestId('export-submit').click();
    await expect(relaunchedPage.getByTestId('export-success')).toBeVisible({ timeout: 15_000 });
    await relaunchedPage.getByTestId('export-done-button').click();

    const exportDisk = await fs.readFile(backupPath);
    for (const sensitive of [
      SECRET_A,
      SECRET_B,
      EXPORT_PASSPHRASE,
      'alice@acme.io',
      'GitHub',
      'Gmail',
    ]) {
      expect(exportDisk.includes(Buffer.from(sensitive, 'utf8'))).toBe(false);
    }

    // Delete Gmail via hamburger menu
    await relaunchedPage.getByTestId('menu-button').click();
    await relaunchedPage.getByTestId('menu-delete').click();
    await relaunchedPage.getByRole('button', { name: 'Delete Gmail' }).click();
    await relaunchedPage.getByTestId('delete-continue-1').click();
    await relaunchedPage.getByTestId('delete-confirm-checkbox').check();
    await relaunchedPage.getByTestId('delete-confirm-final').click();
    await expect(relaunchedPage.getByTestId('account-tile')).toHaveCount(1);

    // Import with wrong passphrase -> retry with right passphrase -> Keep Both
    await app.evaluate(({ dialog }, targetPath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
    }, backupPath);

    await relaunchedPage.getByTestId('menu-button').click();
    await relaunchedPage.getByTestId('menu-import').click();
    await relaunchedPage.getByTestId('import-pick-file').click();
    await relaunchedPage.getByTestId('import-passphrase').fill('wrong-passphrase');
    await relaunchedPage.getByTestId('import-decrypt').click();
    await expect(relaunchedPage.getByTestId('import-error')).toBeVisible({ timeout: 15_000 });

    await relaunchedPage.getByTestId('import-passphrase').fill(EXPORT_PASSPHRASE);
    await relaunchedPage.getByTestId('import-decrypt').click();
    await expect(relaunchedPage.getByTestId('conflict-dialog')).toBeVisible({ timeout: 15_000 });
    await relaunchedPage.getByTestId('confirm-import').click();

    await expect(relaunchedPage.getByTestId('account-tile')).toHaveCount(3);
    await expect(relaunchedPage.getByText('GitHub (2)', { exact: true })).toBeVisible();
    await expect(relaunchedPage.getByText('Gmail', { exact: true })).toBeVisible();

    // 6. Network Isolation Verification (NFR 1)
    const fetchRejected = await relaunchedPage.evaluate(async () => {
      try {
        await window.fetch('https://example.com');
        return false;
      } catch {
        return true;
      }
    });
    expect(fetchRejected).toBe(true);

    // 7. Wipe All Local Data
    await relaunchedPage.getByTestId('menu-button').click();
    await relaunchedPage.getByTestId('menu-security').click();
    await relaunchedPage.getByTestId('wipe-data-trigger').click();
    await relaunchedPage.getByTestId('wipe-data-confirm').click();
    await expect(relaunchedPage.getByTestId('empty-state')).toBeVisible({ timeout: 15_000 });

    await app.close();
    app = await launchDesktopApp(userDataDir);
    const wipedPage = await app.firstWindow();
    await expect(wipedPage.getByTestId('empty-state')).toBeVisible({ timeout: 15_000 });
  } finally {
    if (app) {
      await app.close().catch(() => undefined);
    }
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
