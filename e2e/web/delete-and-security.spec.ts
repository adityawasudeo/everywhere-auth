import { expect, test } from '@playwright/test';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('double-confirm delete via menu, PIN App Lock + backoff, and Light/Dark theme switching', async ({
  page,
}) => {
  await page.goto('/?mode=desktop&clock=1700000000000&theme=light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // Add 2 accounts
  await page.getByTestId('add-account-button').click();
  await page.getByTestId('input-display-name').fill('KeepMe');
  await page.getByTestId('input-secret').fill(RFC_SECRET);
  await page.getByTestId('submit-add-account').click();

  await page.getByTestId('add-account-button').click();
  await page.getByTestId('input-display-name').fill('RemoveMe');
  await page.getByTestId('input-secret').fill(RFC_SECRET);
  await page.getByTestId('submit-add-account').click();

  await expect(page.getByTestId('account-tile')).toHaveCount(2);

  // Cancel delete step 1
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-delete').click();
  await page
    .getByRole('listitem')
    .filter({ hasText: 'RemoveMe' })
    .getByRole('button', { name: 'Delete' })
    .click();
  await page.getByTestId('delete-cancel-1').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(2);

  // Cancel delete step 2
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-delete').click();
  await page
    .getByRole('listitem')
    .filter({ hasText: 'RemoveMe' })
    .getByRole('button', { name: 'Delete' })
    .click();
  await page.getByTestId('delete-continue-1').click();
  await page.getByTestId('delete-cancel-2').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(2);

  // Confirm delete step 2
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-delete').click();
  await page
    .getByRole('listitem')
    .filter({ hasText: 'RemoveMe' })
    .getByRole('button', { name: 'Delete' })
    .click();
  await page.getByTestId('delete-continue-1').click();
  await page.getByTestId('delete-confirm-checkbox').check();
  await page.getByTestId('delete-confirm-final').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(1);

  // Theme toggle Light -> Dark via menu
  const lightBg = await page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.getByTestId('menu-button').click();
  await page.getByTestId('theme-option-dark').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const darkBg = await page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(darkBg).not.toBe(lightBg);

  // Enable PIN & Lock Now
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-security').click();
  await page.getByTestId('setup-pin-input').fill('1357');
  await page.getByTestId('setup-pin-confirm').fill('1357');
  await page.getByTestId('enable-pin-button').click();
  await page.getByTestId('security-lock-now').click();

  await expect(page.getByTestId('app-lock-screen')).toBeVisible();
  await expect(page.getByText('KeepMe')).toHaveCount(0);

  // 3 wrong PINs trigger 2s backoff
  for (let i = 0; i < 3; i++) {
    await page.getByTestId('unlock-pin-input').fill('0000');
    await page.getByTestId('unlock-pin-submit').click();
    await expect(page.getByTestId('unlock-error')).toBeVisible();
  }
  await expect(page.getByTestId('unlock-error')).toContainText('Try again in 2s');

  // Advance clock past cooldown -> correct PIN unlocks
  await page.evaluate(() => window.__EWA_TEST__?.advanceClock(2_500));
  await expect(page.getByTestId('unlock-error')).toHaveCount(0);

  await page.getByTestId('unlock-pin-input').fill('1357');
  await page.getByTestId('unlock-pin-submit').click();
  await expect(page.getByText('KeepMe')).toBeVisible();
});
