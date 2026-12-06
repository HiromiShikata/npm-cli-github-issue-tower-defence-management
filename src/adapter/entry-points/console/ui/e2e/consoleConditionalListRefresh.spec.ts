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

test('a 60 second refresh of an unchanged list revalidates with 304 and transfers no body', async ({
  page,
}) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const listUrlByRequestId = new Map<string, string>();
  const wireStatuses: number[] = [];
  cdp.on('Network.requestWillBeSent', (event) => {
    if (/\/projects\/dev\/todo-by-human\/list\.json/.test(event.request.url)) {
      listUrlByRequestId.set(event.requestId, event.request.url);
    }
  });
  cdp.on('Network.responseReceivedExtraInfo', (event) => {
    if (listUrlByRequestId.has(event.requestId)) {
      wireStatuses.push(event.statusCode);
    }
  });

  await page.clock.install();
  await page.goto(environment.url);
  await expect.poll(() => wireStatuses.length).toBeGreaterThan(0);
  expect(wireStatuses[0]).toBe(200);
  const firstLoadCount = wireStatuses.length;

  await expect
    .poll(
      async () => {
        await page.clock.runFor(REFRESH_INTERVAL_MS + 1_000);
        return wireStatuses.length;
      },
      { timeout: 30_000, intervals: [500] },
    )
    .toBeGreaterThan(firstLoadCount);

  const refreshStatuses = wireStatuses.slice(firstLoadCount);
  expect(refreshStatuses.every((status) => status === 304)).toBe(true);
});
