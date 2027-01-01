import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/extension',
  timeout: 90_000,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    viewport: { width: 400, height: 720 },
    trace: 'on-first-retry',
  },
});
