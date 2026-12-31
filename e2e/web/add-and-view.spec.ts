import { expect, test } from '@playwright/test';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('desktop: direct manual add with blank display name, live preview, rollover, copy, and inline rename', async ({
  page,
}) => {
  await page.goto('/?mode=desktop&clock=59000');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  await page.getByTestId('add-account-button').click();
  await expect(page.getByTestId('manual-entry-form')).toBeVisible();

  await page.getByTestId('input-issuer').fill('GitHub');
  await page.getByTestId('input-account-id').fill('alice@acme.io');
  await page.getByTestId('input-secret').fill(RFC_SECRET);

  await expect(page.getByTestId('live-code-preview')).toBeVisible();
  // RFC 6238 SHA-1 6-digit TOTP at t=59s (step 1) = 287082
  await expect(page.getByTestId('preview-otp-code')).toHaveText('287 082');

  await page.getByTestId('submit-add-account').click();

  const tile = page.getByTestId('account-tile').first();
  await expect(tile).toBeVisible();
  await expect(tile).toHaveAttribute('data-brand-slug', 'github');
  await expect(tile).toHaveCSS('background-color', 'rgb(24, 23, 23)');
  await expect(tile).toContainText('GitHub');
  await expect(tile).toContainText('alice@acme.io');

  await tile.click();
  await expect(page.getByTestId('code-detail-modal')).toBeVisible();
  await expect(page.getByTestId('otp-code')).toHaveText('287 082');

  await page.evaluate(() => window.__EWA_TEST__?.advanceClock(30_000));

  // RFC 6238 SHA-1 6-digit TOTP at t=89s (step 2) = 359152
  await expect(page.getByTestId('otp-code')).toHaveText('359 152');

  await page.getByTestId('copy-code-button').click();
  const copied = await page.evaluate(() => window.__EWA_TEST__?.getLastCopiedText());
  expect(copied).toBe('359152');

  // Inline display name rename
  await page.getByTestId('edit-display-name-button').click();
  const renameInput = page.getByTestId('edit-display-name-input');
  await expect(renameInput).toBeFocused();
  await renameInput.fill('GitHub Work');
  await renameInput.press('Enter');

  await expect(page.getByRole('heading', { name: 'GitHub Work' })).toBeVisible();
  await page.getByTestId('close-code-detail').click();
  await expect(page.getByTestId('account-tile').first()).toContainText('GitHub Work');
});

test('mobile: QR scanner opens first, supports scan and manual fallback', async ({ page }) => {
  await page.goto('/?mode=mobile&clock=59000');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  await page.getByTestId('add-account-button').click();
  await expect(page.getByTestId('qr-scanner-view')).toBeVisible();

  await page.evaluate(() => {
    window.__EWA_TEST__?.setNextQrScanResult(
      'otpauth://totp/Gmail:alice@gmail.com?secret=JBSWY3DPEHPK3PXP&issuer=Gmail'
    );
  });
  await page.getByTestId('scan-qr-button').click();

  await expect(page.getByTestId('manual-entry-form')).toBeVisible();
  await expect(page.getByTestId('input-issuer')).toHaveValue('Gmail');
  await page.getByTestId('submit-add-account').click();

  await expect(page.getByTestId('account-tile').first()).toContainText('Gmail');

  // Manual fallback path
  await page.getByTestId('add-account-button').click();
  await expect(page.getByTestId('qr-scanner-view')).toBeVisible();
  await page.getByTestId('enter-manually-button').click();
  await expect(page.getByTestId('manual-entry-form')).toBeVisible();
});
