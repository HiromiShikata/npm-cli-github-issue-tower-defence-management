import * as net from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Auto-advance to the next non-empty console tab when one empties';

const setVisibility = async (
  page: Page,
  state: 'hidden' | 'visible',
): Promise<void> => {
  await page.evaluate((nextState) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => nextState,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
};

const startSilentPostProxy = async (targetPort: number) => {
  let discard = false;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, '127.0.0.1');
    sockets.add(client).add(upstream);
    client.on('data', (data) => {
      if (!discard) upstream.write(data);
    });
    upstream.on('data', (data) => {
      if (!discard) client.write(data);
    });
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  return {
    port: (server.address() as net.AddressInfo).port,
    discard: () => {
      discard = true;
    },
    restore: () => {
      discard = false;
    },
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
};

const openItem = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-composer-input')).toBeVisible();
};

test.describe('console sends direct operations after a connection returns', () => {
  let harness: ConsoleE2eHarness;
  let proxy: Awaited<ReturnType<typeof startSilentPostProxy>>;

  test.beforeEach(async () => {
    harness = await startConsoleE2eHarness({
      openedItemPriorityLoad: {
        itemCount: 1,
        commentDelayMs: 0,
        bodyDelayMs: 0,
        imagesPerItem: 1,
        imageDelayMs: 0,
        imageBytes: 1024,
      },
    });
    const appUrl = new URL(harness.appUrl);
    proxy = await startSilentPostProxy(Number(appUrl.port));
    const rootUrl = new URL(harness.appRootUrl);
    rootUrl.port = String(proxy.port);
    harness.appRootUrl = rootUrl.toString();
  });

  test.afterEach(async () => {
    proxy.close();
    await harness.stop();
  });

  test('delivers a send within five seconds after hidden sending resumes', async ({
    page,
  }) => {
    await openItem(page, harness);
    proxy.discard();
    await page.getByRole('button', { name: 'Awaiting Workspace', exact: true }).click();
    await setVisibility(page, 'hidden');
    await page.waitForTimeout(1000);
    proxy.restore();
    await setVisibility(page, 'visible');
    await expect.poll(() => harness.closeIssueCalls.length, { timeout: 5_000 }).toBe(1);
  });

  test('delivers an unsent operation within five seconds when the page returns to the foreground', async ({
    page,
  }) => {
    await openItem(page, harness);
    proxy.discard();
    await page.getByRole('button', { name: 'Awaiting Workspace', exact: true }).click();
    await setVisibility(page, 'hidden');
    await page.waitForTimeout(1000);
    proxy.restore();
    await setVisibility(page, 'visible');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => harness.closeIssueCalls.length, { timeout: 5_000 }).toBe(1);
  });
});
