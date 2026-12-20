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

test('a 60 second refresh of an unchanged sync asks for the delta once and then revalidates with 304 and transfers no body', async ({
  page,
}) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const listRequestIds: string[] = [];
  const wireStatusByRequestId = new Map<string, number>();
  cdp.on('Network.requestWillBeSent', (event) => {
    if (/\/projects\/dev\/sync\.json/.test(event.request.url)) {
      listRequestIds.push(event.requestId);
    }
  });
  cdp.on('Network.responseReceivedExtraInfo', (event) => {
    wireStatusByRequestId.set(event.requestId, event.statusCode);
  });
  const readListWireStatuses = (): number[] =>
    listRequestIds.flatMap((requestId) => {
      const wireStatus = wireStatusByRequestId.get(requestId);
      return wireStatus === undefined ? [] : [wireStatus];
    });

  await page.clock.install();
  await page.goto(environment.url);
  await expect.poll(() => readListWireStatuses().length).toBeGreaterThan(0);
  const wireStatuses = readListWireStatuses();
  expect(wireStatuses[0]).toBe(200);
  const firstLoadCount = wireStatuses.length;

  await expect
    .poll(
      async () => {
        await page.clock.runFor(REFRESH_INTERVAL_MS + 1_000);
        return readListWireStatuses().length;
      },
      { timeout: 30_000, intervals: [500] },
    )
    .toBeGreaterThan(firstLoadCount + 1);

  const refreshStatuses = readListWireStatuses().slice(firstLoadCount);
  expect(refreshStatuses[0]).toBe(200);
  expect(refreshStatuses.slice(1).every((status) => status === 304)).toBe(true);
});
