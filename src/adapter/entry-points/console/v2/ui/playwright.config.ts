import { randomUUID } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

const port = process.env.CONSOLE_V2_E2E_PORT ?? '4173';
process.env.CONSOLE_V2_E2E_PORT = port;
process.env.CONSOLE_V2_E2E_ACCESS_TOKEN ??= randomUUID();

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  reporter: [['html', { outputFolder: 'playwright-report' }]],
  use: {
    baseURL: `http://localhost:${port}/v2/`,
    storageState: {
      cookies: [
        {
          name: 'pv_token',
          value: process.env.CONSOLE_V2_E2E_ACCESS_TOKEN,
          domain: 'localhost',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: 'Strict',
        },
      ],
      origins: [],
    },
  },
  webServer: {
    command: 'node e2e/startRealConsoleServer.mjs',
    url: `http://localhost:${port}/v2/`,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
