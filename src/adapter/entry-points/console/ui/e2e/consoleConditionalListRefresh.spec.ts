import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startConsoleDevEnvironment } from '../../devEnvironment/serveConsoleDevEnvironment';

const dataDirectory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'console-conditional-refresh-e2e-'),
);
const uiDistDirectory = path.resolve(__dirname, '..', '..', 'ui-dist');
const REFRESH_INTERVAL_MS = 60_000;
let environment: Awaited<ReturnType<typeof startConsoleDevEnvironment>>;

test.beforeAll(async () => {
  environment = await startConsoleDevEnvironment({
    port: 0,
    uiDistDir: uiDistDirectory,
    dataDir: dataDirectory,
    accessToken: 'console-dev-token',
  });
});

test.afterAll(async () => {
  await environment.stop();
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

test('a 60 second refresh of an unchanged list asks for a delta and receives an empty one', async ({
  page,
}) => {
  const listResponses: { url: string; status: number; body: string }[] = [];
  page.on('response', async (response) => {
    if (!/\/projects\/dev\/lists(\?|$)/.test(response.url())) {
      return;
    }
    const body = await response.text().catch(() => '');
    listResponses.push({
      url: response.url(),
      status: response.status(),
      body,
    });
  });
  const readModes = (): string[] =>
    listResponses.map(
      (entry) =>
        (JSON.parse(entry.body || '{}') as { mode?: string }).mode ?? '',
    );

  await page.clock.install();
  await page.goto(environment.url);
  await expect.poll(() => listResponses.length).toBeGreaterThan(0);
  expect(listResponses[0].status).toBe(200);
  expect(readModes()[0]).toBe('full');
  const firstLoadCount = listResponses.length;

  await expect
    .poll(
      async () => {
        await page.clock.runFor(REFRESH_INTERVAL_MS + 1_000);
        return listResponses.length;
      },
      { timeout: 30_000, intervals: [500] },
    )
    .toBeGreaterThan(firstLoadCount);

  const refresh = listResponses[firstLoadCount];
  expect(refresh.url).toContain('since=');
  expect(refresh.status).toBe(200);
  expect(readModes()[firstLoadCount]).toBe('delta');
  expect(
    (JSON.parse(refresh.body) as { tabs: Record<string, unknown> }).tabs,
  ).toEqual({});
});
