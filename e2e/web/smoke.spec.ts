import { expect, test } from '@playwright/test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:4173';

test('renders cleanly with zero console/page errors and zero external network requests', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith('data:')) {
      return;
    }
    try {
      if (new URL(url).origin !== ALLOWED_ORIGIN) {
        externalRequests.push(url);
      }
    } catch {
      externalRequests.push(url);
    }
  });

  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Everywhere Auth' })).toBeVisible();
  const mainBg = await page
    .getByRole('main')
    .evaluate((el) => window.getComputedStyle(el).backgroundColor);
  expect(mainBg).not.toBe('rgba(0, 0, 0, 0)');
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(externalRequests).toEqual([]);
});
