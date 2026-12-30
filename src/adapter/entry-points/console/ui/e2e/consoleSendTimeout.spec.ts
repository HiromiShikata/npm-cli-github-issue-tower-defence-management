import * as net from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE = 'Priority issue 1';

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

const openItem = async (page: Page, appUrl: string): Promise<void> => {
  await page.goto(appUrl);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-composer-input')).toBeVisible();
};

test.describe('console sends direct operations after a connection returns', () => {
  let harness: ConsoleE2eHarness;
  let proxy: Awaited<ReturnType<typeof startSilentPostProxy>>;
  let proxiedAppUrl: string;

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
    const targetUrl = new URL(harness.appUrl);
    proxy = await startSilentPostProxy(Number(targetUrl.port));
    const appUrl = new URL(harness.appUrl);
    appUrl.port = String(proxy.port);
    proxiedAppUrl = appUrl.toString();
  });

  test.afterEach(async () => {
    if (proxy !== undefined) proxy.close();
    if (harness !== undefined) await harness.stop();
  });

  const expectSingleDelivery = async (): Promise<void> => {
    await expect
      .poll(
        () =>
          harness.githubWriteOrder.filter(
            (write) => write.method === 'updateStatus',
          ).length,
        { timeout: 5_000 },
      )
      .toBe(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 3_000));
    expect(
      harness.githubWriteOrder.filter(
        (write) => write.method === 'updateStatus',
      ),
    ).toHaveLength(1);
  };

  test('delivers a send within five seconds after hidden sending resumes', async ({
    page,
  }) => {
    await openItem(page, proxiedAppUrl);
    proxy.discard();
    const directSend = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/triage',
      { timeout: 10_000 },
    );
    await page
      .getByRole('button', { name: 'Awaiting Workspace', exact: true })
      .click();
    await directSend;
    await setVisibility(page, 'hidden');
    proxy.restore();
    await page.waitForTimeout(1_000);
    await setVisibility(page, 'visible');
    await expectSingleDelivery();
  });

  test('delivers an unsent operation within five seconds when the page returns to the foreground', async ({
    page,
  }) => {
    await openItem(page, proxiedAppUrl);
    proxy.discard();
    const directSend = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/triage',
      { timeout: 10_000 },
    );
    await page
      .getByRole('button', { name: 'Awaiting Workspace', exact: true })
      .click();
    await directSend;
    await setVisibility(page, 'hidden');
    await page.waitForTimeout(5_000);
    proxy.restore();
    await setVisibility(page, 'visible');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expectSingleDelivery();
  });

  test.describe('held direct sends', () => {
    test('resends a held direct send within five seconds after its undo window', async ({
      page,
    }) => {
      const requests: Array<{ actionId: string; receivedAt: number }> = [];
      await page.route('**/api/triage*', async (route) => {
        const body = route.request().postDataJSON() as { actionId: string };
        const requestNumber = requests.length;
        requests.push({ actionId: body.actionId, receivedAt: Date.now() });
        await (requestNumber === 0
          ? new Promise<void>(() => {})
          : route.continue());
      });
      await openItem(page, harness.appUrl);
      const pressedAt = Date.now();
      await page
        .getByRole('button', { name: 'Awaiting Workspace', exact: true })
        .click();
      await page.waitForTimeout(5_000);
      await expect.poll(() => requests.length, { timeout: 5_000 }).toBe(1);
      const actionId = requests[0].actionId;
      const firstSentAt = requests[0].receivedAt;
      const secondResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/triage' &&
          (response.request().postDataJSON() as { actionId: string })
            .actionId === actionId,
        { timeout: 5_000 },
      );
      await expect
        .poll(() => requests.length, { timeout: 5_000 })
        .toBeGreaterThanOrEqual(2);
      expect(requests[1].actionId).toBe(actionId);
      expect(firstSentAt - pressedAt).toBeGreaterThanOrEqual(5_000);
      expect(requests[1].receivedAt - firstSentAt).toBeLessThan(5_000);
      const response = await secondResponse;
      expect(response.ok()).toBe(true);
      await expectSingleDelivery();
    });

    test('resends a held direct send within five seconds after its undo window while eight slow images load', async ({
      page,
    }) => {
      const UNDO_WINDOW_SECONDS = 5;
      await harness.stop();
      harness = await startConsoleE2eHarness({
        openedItemPriorityLoad: {
          itemCount: 1,
          commentDelayMs: 100,
          bodyDelayMs: 100,
          imagesPerItem: 8,
          videosPerItem: 0,
          imageDelayMs: 9_000,
          imageBytes: 200 * 1024,
        },
      });
      await page.route('**/api/attachment-kind**', async (route) => {
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ kind: 'image' }),
        });
      });
      const requests: Array<{ actionId: string; receivedAt: number }> = [];
      await page.route('**/api/triage*', async (route) => {
        const body = route.request().postDataJSON() as { actionId: string };
        const requestNumber = requests.length;
        requests.push({ actionId: body.actionId, receivedAt: Date.now() });
        await (requestNumber === 0
          ? new Promise<void>(() => {})
          : route.continue());
      });
      await openItem(page, harness.appUrl);
      const toggle = page.locator('.console-detail .console-panel-toggle', {
        hasText: 'Description',
      });
      await expect(toggle).toBeVisible({ timeout: 3_000 });
      const isCollapsed =
        (await toggle.getAttribute('aria-expanded')) !== 'true';
      await (isCollapsed ? toggle.click() : Promise.resolve());
      await expect(page.locator('.console-detail img')).toHaveCount(8, {
        timeout: 3_000,
      });
      await expect
        .poll(() => harness.loadStats().githubPeakInFlightImageFetches, {
          timeout: 3_000,
        })
        .toBeGreaterThan(0);
      const pressedAt = Date.now();
      await page
        .getByRole('button', { name: 'Awaiting Workspace', exact: true })
        .click();
      await page.waitForTimeout(UNDO_WINDOW_SECONDS * 1_000);
      await expect.poll(() => requests.length, { timeout: 5_000 }).toBe(1);
      const actionId = requests[0].actionId;
      const firstSentAt = requests[0].receivedAt;
      const secondResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/triage' &&
          (response.request().postDataJSON() as { actionId: string })
            .actionId === actionId,
        { timeout: 5_000 },
      );
      await expect
        .poll(() => requests.length, { timeout: 5_000 })
        .toBeGreaterThanOrEqual(2);
      const receiptSeconds =
        (requests[1].receivedAt - pressedAt) / 1_000 - UNDO_WINDOW_SECONDS;
      const firstToSecondSeconds =
        (requests[1].receivedAt - firstSentAt) / 1_000;
      console.log(`SEND_TO_RECEIPT_SECONDS=${receiptSeconds.toFixed(3)}`);
      console.log(`FIRST_TO_SECOND_SECONDS=${firstToSecondSeconds.toFixed(3)}`);
      expect(requests[1].actionId).toBe(actionId);
      expect(firstSentAt - pressedAt).toBeGreaterThanOrEqual(
        UNDO_WINDOW_SECONDS * 1_000,
      );
      expect(firstToSecondSeconds).toBeLessThan(5);
      expect(receiptSeconds).toBeLessThan(5);
      const response = await secondResponse;
      expect(response.ok()).toBe(true);
      await expectSingleDelivery();
    });

    test('resends a held direct send within five seconds when the page returns to the foreground', async ({
      page,
    }) => {
      const requests: Array<{ actionId: string; receivedAt: number }> = [];
      await page.route('**/api/triage*', async (route) => {
        const body = route.request().postDataJSON() as { actionId: string };
        const requestNumber = requests.length;
        requests.push({ actionId: body.actionId, receivedAt: Date.now() });
        await (requestNumber === 0
          ? new Promise<void>(() => {})
          : route.continue());
      });
      await openItem(page, harness.appUrl);
      await page
        .getByRole('button', { name: 'Awaiting Workspace', exact: true })
        .click();
      await page.waitForTimeout(5_000);
      await expect.poll(() => requests.length, { timeout: 5_000 }).toBe(1);
      const actionId = requests[0].actionId;
      await setVisibility(page, 'hidden');
      await page.waitForTimeout(1_000);
      expect(requests).toHaveLength(1);
      const secondResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/triage' &&
          (response.request().postDataJSON() as { actionId: string })
            .actionId === actionId,
        { timeout: 5_000 },
      );
      const returnedAt = Date.now();
      await setVisibility(page, 'visible');
      await expect.poll(() => requests.length, { timeout: 5_000 }).toBe(2);
      expect(requests[1].actionId).toBe(actionId);
      expect(requests[1].receivedAt - returnedAt).toBeGreaterThanOrEqual(0);
      expect(requests[1].receivedAt - returnedAt).toBeLessThan(5_000);
      const response = await secondResponse;
      expect(response.ok()).toBe(true);
      await expectSingleDelivery();
    });
  });
});
