import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  // The agent suites drive the four seeded demo users (alice/bob/charlie/diana).
  // Every browser context is a separate *installation* and therefore a separate
  // Signal device: the server allocates a device id per install id, and the
  // key material (signed prekey, one-time prekey pool, published identity) is
  // scoped to that device. Two installations of the same user can now coexist
  // and both stay addressable. Serialize anyway so one session per user runs
  // at a time and the assertions stay deterministic.
  fullyParallel: false,
  // Manual debugging scripts (`debug_*.spec.ts`, `test_ws.spec.ts`) hardcode
  // their own URLs and log the console instead of asserting; they are not part
  // of the suite. The files stay on disk — run one explicitly once its URL
  // points at a live server.
  testIgnore: ['**/debug_*.spec.ts', '**/test_ws.spec.ts'],
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 1,
  // Cap local parallelism: five browser projects with unbounded workers melt the
  // machine down (140 concurrent-ish sessions produced 68 test timeouts in one run).
  // One worker also keeps one session per user at a time.
  workers: 1,
  reporter: [
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
    ['line']
  ],
  use: {
    baseURL: process.env.PW_BASE_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'mobile-chrome',
      use: { ...devices['Pixel 5'] },
    },
    {
      name: 'mobile-safari',
      use: { ...devices['iPhone 12'] },
    },
  ],
  webServer: process.env.PW_BASE_URL ? undefined : {
    command: 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
  expect: {
    timeout: 15000,
  },
  timeout: 90000,
});