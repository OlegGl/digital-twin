import { defineConfig } from '@playwright/test';

/**
 * End-to-end acceptance tests for monitoring & remediation
 * (docs/MONITORING_SCENARIOS.md §6 UI contract and §7 acceptance).
 *
 *   npx playwright test                      # against http://localhost:3111
 *   E2E_BASE_URL=https://… npx playwright test
 *   E2E_PORT=3121 npx playwright test        # another local port (parallel worktrees, docs/PARALLEL_DEV.md)
 */
const PORT = process.env.E2E_PORT || '3111';
const DEFAULT_BASE_URL = `http://localhost:${PORT}`;
const baseURL = process.env.E2E_BASE_URL ?? DEFAULT_BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  // Signs in once as the demo Admin; every spec starts with that session (see e2e/global-setup.ts).
  globalSetup: './e2e/global-setup.ts',
  outputDir: 'e2e/.results',
  fullyParallel: true,
  workers: 3,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [['list'], ['html', { outputFolder: 'e2e/playwright-report', open: 'never' }]],
  use: {
    baseURL,
    storageState: 'e2e/.auth/admin.json',
    viewport: { width: 1400, height: 900 },
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chrome',
      use: {
        channel: 'chrome',
        // WebGL has to render in headless Chrome (the 3D view is part of the flow).
        launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] },
      },
    },
  ],
  // Only manage a server for the local default; an explicit E2E_BASE_URL is used as-is.
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `npx next dev -p ${PORT}`,
        url: DEFAULT_BASE_URL,
        reuseExistingServer: true,
        timeout: 180_000,
      },
});
