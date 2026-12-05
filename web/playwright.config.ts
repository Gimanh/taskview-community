import { defineConfig, devices } from '@playwright/test'
import { E2E_IS_DEV, E2E_WEB_URL } from './e2e/e2e-env'

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: E2E_WEB_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: !E2E_IS_DEV
    ? undefined
    : {
      command: 'pnpm dev --port 5173 --strictPort',
      url: E2E_WEB_URL,
      reuseExistingServer: true,
      timeout: 120_000,
    },
  timeout: 15_000,
  expect: { timeout: 5_000 },
})
