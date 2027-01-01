import {
  type AddressInfo,
  connect,
  createServer,
  type Server,
  type Socket,
} from 'node:net';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const LAUNCH_BUDGET_MS = 2000;

type RelayMode = 'forward' | 'disconnect' | 'stall';
type LaunchCondition = 'normal' | 'disconnect' | 'no-response';

const conditionModes: Record<LaunchCondition, RelayMode> = {
  normal: 'forward',
  disconnect: 'disconnect',
  'no-response': 'stall',
};

type RelayConnection = { client: Socket; upstream: Socket | null };

type ConsoleFeatureFlagsGlobal = typeof globalThis & {
  __CONSOLE_FEATURE_FLAGS__?: {
    consoleCachedFirstNavigation?: boolean;
  };
};

const enableCachedFirstNavigation = async (
  context: BrowserContext,
): Promise<void> => {
  await context.addInitScript(() => {
    (globalThis as ConsoleFeatureFlagsGlobal).__CONSOLE_FEATURE_FLAGS__ = {
      consoleCachedFirstNavigation: true,
    };
  });
  await context.route('**/sw.js', async (route) => {
    const response = await route.fetch();
    const originalBody = await response.body();
    await route.fulfill({
      response,
      body: Buffer.concat([
        Buffer.from(
          'self.__CONSOLE_FEATURE_FLAGS__ = { consoleCachedFirstNavigation: true };\n',
        ),
        originalBody,
      ]),
    });
  });
};

const assertGoldenPath = async (
  page: Page,
  appRootUrl: string,
): Promise<void> => {
  await page.goto(appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-comment').first()).toBeVisible();
  await page
    .locator('.console-panel-toggle', { hasText: 'Description' })
    .click();
  await expect(page.locator('.console-detail-body')).toContainText(
    'This body is served by the isolated E2E stub.',
  );
  await expect(page.locator('.console-comment-list')).toContainText(
    'Console E2E fixture comment 720.',
  );
};

const startStallableRelay = async (
  targetPort: number,
): Promise<{
  port: number;
  setMode: (mode: RelayMode) => void;
  stop: () => Promise<void>;
}> => {
  let mode: RelayMode = 'forward';
  const connections = new Set<RelayConnection>();
  const server: Server = createServer((client) => {
    client.on('error', () => undefined);
    if (mode === 'disconnect') {
      client.destroy();
      return;
    }
    const connection: RelayConnection = { client, upstream: null };
    connections.add(connection);
    client.on('close', () => connections.delete(connection));
    if (mode === 'stall') {
      return;
    }
    const upstream = connect(targetPort, '127.0.0.1');
    upstream.on('error', () => undefined);
    connection.upstream = upstream;
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    port: address.port,
    setMode: (nextMode) => {
      mode = nextMode;
      for (const connection of connections) {
        if (nextMode === 'disconnect') {
          connection.client.destroy();
          connection.upstream?.destroy();
        } else if (nextMode === 'stall') {
          connection.client.unpipe();
          connection.upstream?.unpipe();
        }
      }
      if (nextMode === 'disconnect') {
        connections.clear();
      }
    },
    stop: () =>
      new Promise<void>((resolve) => {
        for (const connection of connections) {
          connection.client.destroy();
          connection.upstream?.destroy();
        }
        connections.clear();
        server.close(() => resolve());
      }),
  };
};

test.describe('opening the saved list when the server connection stalls', () => {
  for (const pagePath of ['/', `/projects/${CONSOLE_E2E_PJCODE}`]) {
    test(`opens ${pagePath} with the saved list within 2 seconds under normal, disconnected and unanswered connections`, async ({
      page,
      context,
    }, testInfo) => {
      await enableCachedFirstNavigation(context);
      const harness = await startConsoleE2eHarness();
      const relay = await startStallableRelay(
        Number(new URL(harness.baseUrl).port),
      );
      try {
        const warmUpUrl = new URL(harness.appRootUrl);
        warmUpUrl.port = String(relay.port);
        await page.goto(warmUpUrl.href);
        await page
          .locator('.console-tab', { hasText: 'Workflow Blocker' })
          .click();
        await expect(
          page.locator('.console-item-row', { hasText: ITEM_TITLE }),
        ).toBeVisible();
        await page.evaluate(async () => {
          await navigator.serviceWorker.ready;
        });

        const measurements = {} as Record<LaunchCondition, number>;
        for (const condition of [
          'normal',
          'disconnect',
          'no-response',
        ] as const) {
          relay.setMode(conditionModes[condition]);
          const launchPage = await context.newPage();
          const launchUrl = new URL(pagePath, `http://127.0.0.1:${relay.port}`);
          const startedAt = Date.now();
          await launchPage.goto(launchUrl.href, {
            waitUntil: 'commit',
            timeout: 10000,
          });
          await expect(
            launchPage.locator('.console-item-row').first(),
          ).toBeVisible({ timeout: LAUNCH_BUDGET_MS });
          const launchMs = Date.now() - startedAt;
          testInfo.annotations.push({
            type: 'launch-ms',
            description: `${pagePath} ${condition}: ${launchMs} ms`,
          });
          measurements[condition] = launchMs;
          expect(launchMs).toBeLessThanOrEqual(LAUNCH_BUDGET_MS);
          await launchPage.close();
        }
        console.log(
          'CONSOLE_STALL_MEASURE',
          JSON.stringify({
            pagePath,
            consoleCachedFirstNavigation: true,
            measurements,
          }),
        );
      } finally {
        await relay.stop();
        await harness.stop();
      }
    });
  }
});

test('the golden path works with cached-first navigation off', async ({
  browser,
}) => {
  const harness = await startConsoleE2eHarness();
  const context = await browser.newContext();
  try {
    await assertGoldenPath(await context.newPage(), harness.appRootUrl);
  } finally {
    await context.close();
    await harness.stop();
  }
});

test('the golden path works with cached-first navigation on', async ({
  browser,
}) => {
  const harness = await startConsoleE2eHarness();
  const context = await browser.newContext();
  try {
    await enableCachedFirstNavigation(context);
    await assertGoldenPath(await context.newPage(), harness.appRootUrl);
  } finally {
    await context.close();
    await harness.stop();
  }
});
