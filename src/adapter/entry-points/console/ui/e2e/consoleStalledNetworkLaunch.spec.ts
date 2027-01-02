import {
  type AddressInfo,
  connect,
  createServer,
  type Server,
  type Socket,
} from 'node:net';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const LAUNCH_BUDGET_MS = 3000;

type RelayMode = 'forward' | 'disconnect' | 'stall';
type LaunchCondition = 'normal' | 'disconnect' | 'no-response';
type LaunchMeasurements = Record<LaunchCondition, number | null>;
type LaunchConfiguration = {
  name: string;
  options: Parameters<typeof startConsoleE2eHarness>[0];
  cachedFirstNavigation: boolean;
};

const conditionModes: Record<LaunchCondition, RelayMode> = {
  normal: 'forward',
  disconnect: 'disconnect',
  'no-response': 'stall',
};

const launchConfigurations: LaunchConfiguration[] = [
  {
    name: 'enabled',
    options: { consoleCachedFirstNavigationEnabled: true },
    cachedFirstNavigation: true,
  },
  {
    name: 'absent',
    options: {},
    cachedFirstNavigation: false,
  },
];

type RelayConnection = { client: Socket; upstream: Socket | null };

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
    'Console E2E fixture comment.',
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

const measureLaunchConditions = async ({
  context,
  pagePath,
  relay,
  cachedFirstNavigation,
}: {
  context: BrowserContext;
  pagePath: string;
  relay: Awaited<ReturnType<typeof startStallableRelay>>;
  cachedFirstNavigation: boolean;
}): Promise<LaunchMeasurements> => {
  const measurements: LaunchMeasurements = {
    normal: null,
    disconnect: null,
    'no-response': null,
  };
  for (const condition of Object.keys(conditionModes) as LaunchCondition[]) {
    relay.setMode(conditionModes[condition]);
    const launchPage = await context.newPage();
    const launchUrl = new URL(pagePath, `http://127.0.0.1:${relay.port}`);
    const startedAt = Date.now();
    const launchPromise = launchPage.goto(launchUrl.href, {
      waitUntil: 'commit',
      timeout: LAUNCH_BUDGET_MS,
    });
    await launchPromise.catch(() => undefined);
    const screenShown = await launchPage
      .locator('.console-item-row')
      .first()
      .isVisible({ timeout: LAUNCH_BUDGET_MS })
      .catch(() => false);
    const launchMs = Date.now() - startedAt;
    measurements[condition] = screenShown ? launchMs : null;
    if (screenShown && cachedFirstNavigation) {
      expect(launchMs).toBeLessThanOrEqual(LAUNCH_BUDGET_MS);
    }
    await launchPage.close();
  }
  return measurements;
};

test.describe('opening the saved list when the server connection stalls', () => {
  for (const configuration of launchConfigurations) {
    for (const pagePath of ['/', `/projects/${CONSOLE_E2E_PJCODE}`]) {
      test(`${pagePath} opens with cached-first navigation ${configuration.name}`, async ({
        page,
        context,
      }, testInfo) => {
        const harness = await startConsoleE2eHarness(configuration.options);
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
          const measurements = await measureLaunchConditions({
            context,
            pagePath,
            relay,
            cachedFirstNavigation: configuration.cachedFirstNavigation,
          });
          testInfo.annotations.push({
            type: 'launch-ms',
            description: `${pagePath}: ${JSON.stringify(measurements)}`,
          });
          console.log(
            'CONSOLE_STALL_MEASURE',
            JSON.stringify({
              pagePath,
              consoleCachedFirstNavigation: configuration.cachedFirstNavigation,
              measurements,
            }),
          );
        } finally {
          await relay.stop();
          await harness.stop();
        }
      });
    }
  }
});

for (const configuration of launchConfigurations) {
  test(`the golden path works with cached-first navigation ${configuration.name}`, async ({
    browser,
  }) => {
    const harness = await startConsoleE2eHarness(configuration.options);
    const context = await browser.newContext();
    try {
      await assertGoldenPath(await context.newPage(), harness.appRootUrl);
    } finally {
      await context.close();
      await harness.stop();
    }
  });
}
