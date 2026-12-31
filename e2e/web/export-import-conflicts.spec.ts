import { expect, test } from '@playwright/test';

const SECRET_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SECRET_B = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

test('encrypted export and vault have zero plaintext, wrong passphrase retry/cancel, Keep Both (2)/(3), and Overwrite', async ({
  page,
}) => {
  await page.goto('/?mode=desktop&clock=1700000000000');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  // Add GitHub & Gmail
  await page.getByTestId('add-account-button').click();
  await page.getByTestId('input-display-name').fill('GitHub');
  await page.getByTestId('input-issuer').fill('GitHub');
  await page.getByTestId('input-account-id').fill('alice@acme.io');
  await page.getByTestId('input-secret').fill(SECRET_A);
  await page.getByTestId('submit-add-account').click();

  await page.getByTestId('add-account-button').click();
  await page.getByTestId('input-display-name').fill('Gmail');
  await page.getByTestId('input-issuer').fill('Gmail');
  await page.getByTestId('input-account-id').fill('alice@gmail.com');
  await page.getByTestId('input-secret').fill(SECRET_B);
  await page.getByTestId('submit-add-account').click();

  await expect(page.getByTestId('account-tile')).toHaveCount(2);

  // Verify encrypted vault on disk contains zero plaintext secrets/names
  const vaultText = await page.evaluate(() => window.__EWA_TEST__?.getEncryptedVaultText());
  expect(vaultText).not.toBeNull();
  expect(vaultText!).not.toContain(SECRET_A);
  expect(vaultText!).not.toContain(SECRET_B);
  expect(vaultText!).not.toContain('alice@acme.io');
  expect(vaultText!).not.toContain('GitHub');

  // Export
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-export').click();
  await page.getByTestId('export-passphrase').fill('correct-horse-battery');
  await page.getByTestId('export-passphrase-confirm').fill('correct-horse-battery');
  await page.getByTestId('export-submit').click();

  await expect(page.getByTestId('export-success')).toBeVisible();
  const saved = await page.evaluate(() => window.__EWA_TEST__?.getLastSavedFile());
  expect(saved).not.toBeNull();
  const exportedText = Buffer.from(saved!.bytes).toString('utf8');
  expect(exportedText).not.toContain(SECRET_A);
  expect(exportedText).not.toContain(SECRET_B);
  expect(exportedText).not.toContain('alice@acme.io');
  expect(exportedText).not.toContain('GitHub');
  expect(exportedText).not.toContain('Gmail');
  await page.getByTestId('export-done-button').click();

  // Delete Gmail via hamburger menu
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-delete').click();
  await page.getByRole('button', { name: 'Delete Gmail' }).click();
  await page.getByTestId('delete-continue-1').click();
  await page.getByTestId('delete-confirm-checkbox').check();
  await page.getByTestId('delete-confirm-final').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(1);

  // Import with wrong passphrase -> error -> cancel
  await page.evaluate(({ name, bytes }) => window.__EWA_TEST__?.setNextPickedFile(name, bytes), {
    name: saved!.filename,
    bytes: saved!.bytes,
  });
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-import').click();
  await page.getByTestId('import-pick-file').click();
  await page.getByTestId('import-passphrase').fill('wrong-pass');
  await page.getByTestId('import-decrypt').click();
  await expect(page.getByTestId('import-error')).toBeVisible();
  await page.getByTestId('import-cancel').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(1);

  // Import with wrong passphrase -> retry IN-PLACE with right passphrase -> Keep Both (GitHub (2)) + restore Gmail
  await page.evaluate(({ name, bytes }) => window.__EWA_TEST__?.setNextPickedFile(name, bytes), {
    name: saved!.filename,
    bytes: saved!.bytes,
  });
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-import').click();
  await page.getByTestId('import-pick-file').click();
  await page.getByTestId('import-passphrase').fill('wrong-again');
  await page.getByTestId('import-decrypt').click();
  await expect(page.getByTestId('import-error')).toBeVisible();

  await page.getByTestId('import-passphrase').fill('correct-horse-battery');
  await page.getByTestId('import-decrypt').click();
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  await page.getByTestId('confirm-import').click();

  await expect(page.getByTestId('account-tile')).toHaveCount(3);
  await expect(page.getByText('GitHub (2)')).toBeVisible();

  // Re-import -> Keep Both (GitHub (3)) + Overwrite Gmail
  await page.evaluate(({ name, bytes }) => window.__EWA_TEST__?.setNextPickedFile(name, bytes), {
    name: saved!.filename,
    bytes: saved!.bytes,
  });
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-import').click();
  await page.getByTestId('import-pick-file').click();
  await page.getByTestId('import-passphrase').fill('correct-horse-battery');
  await page.getByTestId('import-decrypt').click();
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  await page.getByTestId('conflict-1-overwrite').click();
  await page.getByTestId('confirm-import').click();

  await expect(page.getByTestId('account-tile')).toHaveCount(4);
  await expect(page.getByText('GitHub (3)')).toBeVisible();
});
