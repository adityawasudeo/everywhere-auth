import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const extRequire = createRequire(path.resolve(process.cwd(), 'apps/extension/package.json'));
const { encode: encodeQr } = extRequire('uqr') as {
  encode: (
    text: string,
    opts?: { ecc?: string; border?: number }
  ) => { size: number; data: boolean[][] };
};

const EXTENSION_DIST = path.resolve(process.cwd(), 'apps/extension/dist-e2e');
const RFC_6238_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
const T_59S_MS = 59_000;
const T_60S_MS = 60_000;

function crc32Png(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32Png(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, Buffer.from(data), crcBuf]);
}

/** Pure-Node PNG encoder for a real uqr QR matrix (zero extra deps). */
function generateQrPngBuffer(text: string): Buffer {
  const qr = encodeQr(text, { ecc: 'M', border: 4 });
  const scale = 6;
  const width = qr.size * scale;
  const height = qr.size * scale;

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(height * (1 + width));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width);
    raw[rowStart] = 0; // filter type None
    const qy = Math.floor(y / scale);
    for (let x = 0; x < width; x++) {
      const dark = qr.data[qy]?.[Math.floor(x / scale)] === true;
      raw[rowStart + 1 + x] = dark ? 0 : 255;
    }
  }

  const idat = zlib.deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', new Uint8Array(0)),
  ]);
}

async function launchExtension(): Promise<{
  context: BrowserContext;
  extensionId: string;
  serviceWorker: import('@playwright/test').Worker;
  userDataDir: string;
  externalRequests: string[];
}> {
  if (!fs.existsSync(path.join(EXTENSION_DIST, 'manifest.json'))) {
    throw new Error(
      `Extension E2E build not found at ${EXTENSION_DIST}. Run pnpm --filter @everywhere-auth/extension build:e2e first.`
    );
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ewa-ext-e2e-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    acceptDownloads: true,
    args: [
      `--disable-extensions-except=${EXTENSION_DIST}`,
      `--load-extension=${EXTENSION_DIST}`,
      '--no-sandbox',
    ],
  });

  const externalRequests: string[] = [];
  context.on('request', (req) => {
    const url = req.url();
    if (
      url.startsWith('http://') ||
      url.startsWith('https://') ||
      url.startsWith('ws://') ||
      url.startsWith('wss://')
    ) {
      externalRequests.push(url);
    }
  });

  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const extensionId = new URL(serviceWorker.url()).host;

  return { context, extensionId, serviceWorker, userDataDir, externalRequests };
}

async function openSidePanel(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 400, height: 720 });
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await page.waitForLoadState('domcontentloaded');
  return page;
}

async function addAccount(
  page: Page,
  {
    displayName,
    issuer,
    accountId,
    secret,
  }: { displayName: string; issuer: string; accountId: string; secret: string }
): Promise<void> {
  await page.getByTestId('add-account-button').click();
  await page.getByTestId('input-display-name').fill(displayName);
  await page.getByTestId('input-issuer').fill(issuer);
  await page.getByTestId('input-account-id').fill(accountId);
  await page.getByTestId('input-secret').fill(secret);
  await page.getByTestId('submit-add-account').click();
  await expect(page.getByTestId('account-grid')).toBeVisible();
}

async function assertZeroAxeViolations(page: Page, label: string): Promise<void> {
  const light = await new AxeBuilder({ page }).analyze();
  expect(light.violations, `Light Axe violations on ${label}`).toEqual([]);
}

test('standalone MV3 extension: CRUD, .ewa worker export/import, VEK wrap, domain sort, QR image, bulk transfer, delete & Light/Dark Axe', async () => {
  const { context, extensionId, serviceWorker, userDataDir, externalRequests } =
    await launchExtension();
  const tempFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ewa-ext-files-'));

  try {
    const page = await openSidePanel(context, extensionId);

    // 1. Security & Auto-Suggest recommendation banners visible by default (zero-friction mode)
    await expect(page.getByTestId('extension-security-banner')).toBeVisible();
    await expect(page.getByTestId('extension-autofill-banner')).toBeVisible();
    await assertZeroAxeViolations(page, 'empty-banners-light');
    await page.getByTestId('autofill-banner-dismiss').click();
    await expect(page.getByTestId('extension-autofill-banner')).toBeHidden();
    await page.evaluate((ms) => window.__EWA_EXT_TEST__?.setClockTime(ms), T_59S_MS);

    await addAccount(page, {
      displayName: 'GitHub Work',
      issuer: 'GitHub',
      accountId: 'alice@example.com',
      secret: RFC_6238_SECRET,
    });

    // Open code detail & verify RFC 6238 6-digit SHA-1 vector at t=59s -> 287 082
    await page.getByTestId('account-tile').first().click();
    await expect(page.getByTestId('otp-code')).toHaveText('287 082');

    // Axe audit on Code Detail (Light)
    await assertZeroAxeViolations(page, 'code-detail-light');

    // Rollover at t=60s
    await page.evaluate((ms) => window.__EWA_EXT_TEST__?.setClockTime(ms), T_60S_MS);
    await expect(page.getByTestId('otp-code')).not.toHaveText('287 082');
    await page.getByTestId('close-code-detail').click();

    // Reload Side Panel and verify persistence in chrome.storage.local (and dismissed banner stays hidden)
    await page.reload();
    await expect(page.getByTestId('account-tile')).toHaveCount(1);
    await expect(page.getByTestId('extension-autofill-banner')).toBeHidden();

    // 2. Real MV3 Web Worker Argon2id .ewa Export, zero-plaintext check, Wipe, Import & Keep Both
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-export').click();
    await expect(page.getByTestId('export-modal')).toBeVisible();
    await page.getByTestId('export-passphrase').fill('backup-passphrase-123');
    await page.getByTestId('export-passphrase-confirm').fill('backup-passphrase-123');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-submit').click(),
    ]);
    await expect(page.getByTestId('export-done-button')).toBeVisible();
    await page.getByTestId('export-done-button').click();
    const ewaPath = path.join(tempFilesDir, 'backup.ewa');
    await download.saveAs(ewaPath);
    const ewaBytes = fs.readFileSync(ewaPath);
    const ewaText = ewaBytes.toString('utf8');
    expect(ewaText).not.toContain(RFC_6238_SECRET);
    expect(ewaText).not.toContain('alice@example.com');
    expect(ewaText).not.toContain('GitHub Work');

    // Wipe all local data
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-security').click();
    await page.getByTestId('wipe-data-trigger').click();
    await page.getByTestId('wipe-data-confirm').click();
    await expect(page.getByTestId('empty-state')).toBeVisible();

    // Import .ewa: wrong passphrase error, then right passphrase restores account
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-import').click();
    await expect(page.getByTestId('import-modal')).toBeVisible();
    const [importChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('import-pick-file').click(),
    ]);
    await importChooser.setFiles(ewaPath);

    await page.getByTestId('import-passphrase').fill('wrong-backup-pass');
    await page.getByTestId('import-decrypt').click();
    await expect(page.getByTestId('import-error')).toBeVisible();

    await page.getByTestId('import-passphrase').fill('backup-passphrase-123');
    await page.getByTestId('import-decrypt').click();
    await page.getByTestId('confirm-import').click();
    await expect(page.getByTestId('account-tile')).toHaveCount(1);

    // Re-import same .ewa choosing Keep Both -> verify "(2)" suffix
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-import').click();
    const [reimportChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('import-pick-file').click(),
    ]);
    await reimportChooser.setFiles(ewaPath);
    await page.getByTestId('import-passphrase').fill('backup-passphrase-123');
    await page.getByTestId('import-decrypt').click();
    await page.locator('[data-testid$="-keep_both"]').first().click();
    await page.getByTestId('confirm-import').click();
    await expect(page.getByTestId('account-tile')).toHaveCount(2);
    await expect(page.getByTestId('account-grid')).toContainText('GitHub Work (2)');

    // 3. Active Tab Domain Sorting & QR Image Upload
    const qrPngPath = path.join(tempFilesDir, 'cloudflare-qr.png');
    fs.writeFileSync(
      qrPngPath,
      generateQrPngBuffer(
        `otpauth://totp/Cloudflare:ops@example.com?secret=${RFC_6238_SECRET}&issuer=Cloudflare`
      )
    );

    await page.getByTestId('add-account-button').click();
    await expect(page.getByTestId('manual-entry-form')).toBeVisible();
    await assertZeroAxeViolations(page, 'add-account-light');

    const [qrChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('scan-qr-image').click(),
    ]);
    await qrChooser.setFiles(qrPngPath);
    await expect(page.getByTestId('input-issuer')).toHaveValue('Cloudflare');
    await expect(page.getByTestId('input-account-id')).toHaveValue('ops@example.com');
    await page.getByTestId('submit-add-account').click();
    await expect(page.getByTestId('account-tile')).toHaveCount(3);

    await page.evaluate(() => window.__EWA_EXT_TEST__?.setActiveTabHostname('github.com'));
    await expect(page.getByTestId('suggested-accounts-section')).toBeVisible();
    await expect(page.getByTestId('suggested-accounts-section')).toContainText(
      'Suggested for github.com'
    );
    await expect(page.getByTestId('suggested-accounts-section')).toContainText('GitHub Work');
    await expect(page.getByTestId('other-accounts-section')).toContainText('Cloudflare');

    await assertZeroAxeViolations(page, 'grid-light');

    // 4. Bulk QR Transfer (Send Vault) & zero horizontal overflow at 400px + Double-Confirm Delete
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-qr-transfer').click();
    await page.getByTestId('qr-generate-button').click();
    await expect(page.getByTestId('qr-frame-counter')).toContainText('QR 1 of 1');
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(hasOverflow).toBe(false);
    await page.keyboard.press('Escape');

    // Double-confirm delete "GitHub Work (2)"
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-delete').click();
    await page.locator('[data-testid^="select-delete-"]').nth(1).click();
    await page.getByTestId('delete-continue-1').click();
    await page.getByTestId('delete-confirm-checkbox').check();
    await page.getByTestId('delete-confirm-final').click();
    await expect(page.getByTestId('account-tile')).toHaveCount(2);

    // 5. Optional Passphrase VEK Wrapping, Session Reload, Lock Now, SW Auto-Lock & Remove
    await page.getByTestId('banner-set-passphrase').click();
    await expect(page.getByTestId('security-settings-modal')).toBeVisible();
    await assertZeroAxeViolations(page, 'security-settings-light');

    await page.getByTestId('setup-pin-input').fill('correct-horse-battery');
    await page.getByTestId('setup-pin-confirm').fill('correct-horse-battery');
    await page.getByTestId('enable-pin-button').click();
    await expect(page.getByTestId('security-lock-now')).toBeVisible();

    // Inspect real chrome.storage.local & session: raw VEK deleted, wrapped VEK present, zero plaintext
    const storageSnapshot = await page.evaluate(async () => {
      const local = await chrome.storage.local.get(null);
      const session = await chrome.storage.session.get(null);
      return { local, session };
    });
    expect(storageSnapshot.local['ewa_vek_v1']).toBeUndefined();
    expect(typeof storageSnapshot.local['ewa_wrapped_vek_v1']).toBe('string');
    expect(typeof storageSnapshot.session['ewa_session_vek_v1']).toBe('string');
    const serializedLocal = JSON.stringify(storageSnapshot.local);
    expect(serializedLocal).not.toContain(RFC_6238_SECRET);
    expect(serializedLocal).not.toContain('alice@example.com');
    expect(serializedLocal).not.toContain('GitHub Work');

    // Reload Side Panel while session VEK is cached -> stays unlocked without prompt!
    await page.reload();
    await expect(page.getByTestId('account-grid')).toBeVisible();
    await expect(page.getByTestId('account-tile')).toHaveCount(2);

    // Lock Now -> session cleared & AppLockScreen rendered
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-lock-now').click();
    await expect(page.getByTestId('app-lock-screen')).toBeVisible();
    const postLockSession = await page.evaluate(async () => chrome.storage.session.get(null));
    expect(postLockSession['ewa_session_vek_v1']).toBeUndefined();

    await assertZeroAxeViolations(page, 'app-lock-light');

    // Wrong passphrase rejected
    await page.getByTestId('unlock-pin-input').fill('wrong-passphrase');
    await page.getByTestId('unlock-pin-submit').click();
    await expect(page.getByTestId('unlock-error')).toContainText('Incorrect passphrase');

    // Correct passphrase unlocks
    await page.getByTestId('unlock-pin-input').fill('correct-horse-battery');
    await page.getByTestId('unlock-pin-submit').click();
    await expect(page.getByTestId('account-grid')).toBeVisible();

    // Simulate background auto-lock from the REAL MV3 service worker context
    await serviceWorker.evaluate(async () => {
      await chrome.storage.session.clear();
    });
    await expect(page.getByTestId('app-lock-screen')).toBeVisible();

    // 6. Dark Theme Axe Audit across all 5 views (App Lock, Grid, Code Detail, Add Account, Security Settings)
    await page.emulateMedia({ colorScheme: 'dark' });
    await assertZeroAxeViolations(page, 'app-lock-dark');

    await page.getByTestId('unlock-pin-input').fill('correct-horse-battery');
    await page.getByTestId('unlock-pin-submit').click();
    await expect(page.getByTestId('account-grid')).toBeVisible();
    await assertZeroAxeViolations(page, 'grid-dark');

    await page.getByTestId('account-tile').first().click();
    await expect(page.getByTestId('otp-code')).toBeVisible();
    await assertZeroAxeViolations(page, 'code-detail-dark');
    await page.getByTestId('close-code-detail').click();

    await page.getByTestId('add-account-button').click();
    await expect(page.getByTestId('manual-entry-form')).toBeVisible();
    await assertZeroAxeViolations(page, 'add-account-dark');
    await page.keyboard.press('Escape');

    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-security').click();
    await expect(page.getByTestId('security-settings-modal')).toBeVisible();
    await expect(page.getByTestId('autofill-overlay-toggle')).toBeVisible();
    await expect(page.getByTestId('autofill-overlay-toggle')).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(fs.existsSync(path.join(EXTENSION_DIST, 'autofill-overlay.js'))).toBe(true);
    await assertZeroAxeViolations(page, 'security-settings-dark');

    // Disable Passphrase Protection -> wrapped VEK removed, raw VEK restored
    await page.getByTestId('remove-pin-input').fill('correct-horse-battery');
    await page.getByTestId('remove-pin-button').click();
    await expect(page.getByTestId('enable-pin-button')).toBeVisible();

    const postRemove = await page.evaluate(async () => chrome.storage.local.get(null));
    expect(postRemove['ewa_wrapped_vek_v1']).toBeUndefined();
    expect(typeof postRemove['ewa_vek_v1']).toBe('string');

    // NFR 1: Zero external network requests
    expect(externalRequests).toEqual([]);
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tempFilesDir, { recursive: true, force: true });
  }
});
