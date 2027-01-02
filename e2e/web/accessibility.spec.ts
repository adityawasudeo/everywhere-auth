import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

async function expectZeroAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations).toEqual([]);
}

for (const theme of ['light', 'dark'] as const) {
  test(`WCAG AA zero violations across key views in ${theme} mode`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/?mode=desktop&clock=1700000000000&theme=${theme}`);
    await expect(page.getByTestId('empty-state')).toBeVisible();

    // 1. Empty State
    await expectZeroAxeViolations(page);

    // 2. Add Account Manual Form with Live Preview
    await page.getByTestId('add-account-button').click();
    await page.getByTestId('input-issuer').fill('Gmail');
    await page.getByTestId('input-account-id').fill('alice@gmail.com');
    await page.getByTestId('input-secret').fill(RFC_SECRET);
    await expect(page.getByTestId('live-code-preview')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('submit-add-account').click();

    // Add diverse brand tiles (GitHub, Outlook, Google, Snapchat, Wise, Fallback)
    for (const [issuer, acct] of [
      ['GitHub', 'alice-dev'],
      ['Outlook', 'alice@outlook.com'],
      ['Google', 'alice@google.com'],
      ['Snapchat', 'alice.snap'],
      ['Wise', 'alice@wise.com'],
      ['Custom Service', 'alice@custom.io'],
    ] as const) {
      await page.getByTestId('add-account-button').click();
      await page.getByTestId('input-issuer').fill(issuer);
      await page.getByTestId('input-account-id').fill(acct);
      await page.getByTestId('input-secret').fill(RFC_SECRET);
      await page.getByTestId('submit-add-account').click();
    }

    // 3. Populated Account Grid
    await expect(page.getByTestId('account-tile')).toHaveCount(7);
    await expectZeroAxeViolations(page);

    // 4. Code Detail Modal
    await page.getByTestId('account-tile').first().click();
    await expect(page.getByTestId('code-detail-modal')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('close-code-detail').click();

    // 5. Hamburger Menu Drawer
    await page.getByTestId('menu-button').click();
    await expect(page.getByTestId('hamburger-menu')).toBeVisible();
    await expectZeroAxeViolations(page);

    // 6. Delete Step 2 Confirmation Dialog (via Hamburger Menu)
    await page.getByTestId('menu-delete').click();
    await page.locator('[data-testid^="select-delete-"]').first().click();
    await page.getByTestId('delete-continue-1').click();
    await expect(page.getByTestId('delete-step-2')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('delete-cancel-2').click();

    // 7. Import Conflict Resolution Dialog
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-export').click();
    await page.getByTestId('export-passphrase').fill('axe-test-passphrase');
    await page.getByTestId('export-passphrase-confirm').fill('axe-test-passphrase');
    await page.getByTestId('export-submit').click();
    await expect(page.getByTestId('export-success')).toBeVisible();
    const saved = await page.evaluate(() => window.__EWA_TEST__?.getLastSavedFile());
    await page.getByTestId('export-done-button').click();

    await page.evaluate(({ name, bytes }) => window.__EWA_TEST__?.setNextPickedFile(name, bytes), {
      name: saved!.filename,
      bytes: saved!.bytes,
    });
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-import').click();
    await page.getByTestId('import-pick-file').click();
    await page.getByTestId('import-passphrase').fill('axe-test-passphrase');
    await page.getByTestId('import-decrypt').click();
    await expect(page.getByTestId('conflict-dialog')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.keyboard.press('Escape');

    // 8. QR Transfer Modal (Send & Receive)
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-qr-transfer').click();
    await expect(page.getByTestId('qr-transfer-modal')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('qr-generate-button').click();
    await expect(page.getByTestId('qr-transfer-svg')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('qr-tab-receive').click();
    await expect(page.getByTestId('qr-receive-input')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.keyboard.press('Escape');

    // 9. App Lock Screen
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-security').click();
    await page.getByTestId('setup-pin-input').fill('2468');
    await page.getByTestId('setup-pin-confirm').fill('2468');
    await page.getByTestId('enable-pin-button').click();
    await page.getByTestId('security-lock-now').click();
    await expect(page.getByTestId('app-lock-screen')).toBeVisible();
    await expectZeroAxeViolations(page);

    // 10. Sync Settings, Recovery Key & Pair Device Modals (Light/Dark Axe)
    await page.goto(`/?mode=desktop&clock=1700000000000&theme=${theme}`);
    await expect(page.getByTestId('empty-state')).toBeVisible();
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await expect(page.getByTestId('sync-settings-modal')).toBeVisible();
    await expectZeroAxeViolations(page);

    // Join tab + Recovery Key tab
    await page.getByTestId('open-pair-join-button').click();
    await expect(page.getByTestId('pair-device-modal')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('pair-tab-recovery').click();
    await expect(page.getByTestId('recovery-key-input')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('pair-device-close').click();

    // Enable sync -> Recovery Key modal -> Enabled Sync Settings view
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await page.getByTestId('sync-server-url-input').fill('https://sync.example.test');
    await page.getByTestId('enable-sync-button').click();
    await expect(page.getByTestId('recovery-key-modal')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('recovery-key-confirm-checkbox').check();
    await page.getByTestId('recovery-key-done').click();
    await expect(page.getByTestId('sync-active-server')).toBeVisible();
    await expectZeroAxeViolations(page);

    // Host Pairing QR + Approval Card
    await page.getByTestId('open-pair-host-button').click();
    await expect(page.getByTestId('pairing-qr-wrapper')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.evaluate(() => window.__EWA_TEST__?.sync.simulateRemoteJoin('Axe Phone'));
    await expect(page.getByTestId('pairing-approval-card')).toBeVisible();
    await expectZeroAxeViolations(page);
    await page.getByTestId('pair-device-close').click();

    // 11. Mobile QR Scanner View
    await page.goto(`/?mode=mobile&clock=1700000000000&theme=${theme}`);
    await page.getByTestId('add-account-button').click();
    await expect(page.getByTestId('qr-scanner-view')).toBeVisible();
    await expectZeroAxeViolations(page);
  });
}
