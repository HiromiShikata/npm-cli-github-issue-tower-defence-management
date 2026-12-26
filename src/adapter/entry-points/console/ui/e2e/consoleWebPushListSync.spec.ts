import * as fs from 'node:fs';
import * as path from 'node:path';
import { devices, expect, test } from '@playwright/test';
import * as webPush from 'web-push';
import {
  CONSOLE_E2E_PJCODE,
  startConsoleE2eHarness,
} from './consoleTestHarness';

test.use({ ...devices['Pixel 5'], hasTouch: true, isMobile: true });

const addListItem = (dataDirectory: string): void => {
  const listPath = path.join(
    dataDirectory,
    CONSOLE_E2E_PJCODE,
    'todo-by-human',
    'list.json',
  );
  const list = JSON.parse(fs.readFileSync(listPath, 'utf8')) as {
    items: Record<string, unknown>[];
  };
  list.items.push({
    ...list.items[0],
    number: 9999,
    title: 'Push-delivered list item',
    projectItemId: 'PUSH009999',
    itemId: 'PUSH009999',
    url: 'https://github.com/example/push-delivered-list-item',
  });
  fs.writeFileSync(listPath, JSON.stringify(list));
};

const deliverPush = async (
  page: import('@playwright/test').Page,
  client: import('playwright-core').CDPSession,
): Promise<void> => {
  await client.send('ServiceWorker.deliverPushMessage', {
    origin: new URL(page.url()).origin,
    registrationId: '0',
    data: '9999',
  });
};

test('flag on stores a push-delivered list change before reopening', async ({
  page,
  context,
}) => {
  const vapid = webPush.generateVAPIDKeys();
  const harness = await startConsoleE2eHarness({
    consoleWebPush: {
      vapidPublicKey: vapid.publicKey,
      vapidPrivateKey: vapid.privateKey,
      vapidSubject: 'mailto:test@example.com',
    },
  });
  try {
    await context.grantPermissions(['notifications'], {
      origin: new URL(harness.baseUrl).origin,
    });
    const client = await context.newCDPSession(page);
    await client.send('ServiceWorker.enable');
    const projectsResponse = page.waitForResponse('**/api/projects**');
    await page.goto(harness.appRootUrl);
    expect(await (await projectsResponse).json()).toHaveProperty(
      'webPushVapidPublicKey',
      vapid.publicKey,
    );
    await expect(
      page.getByText(
        'Auto-advance to the next non-empty console tab when one empties',
      ),
    ).toBeVisible();
    await page.goto('about:blank');
    addListItem(harness.consoleDataOutputDir);
    await page.route('**/projects/**/lists**', async () => {
      await new Promise(() => undefined);
    });
    await page.goto(harness.appRootUrl, { waitUntil: 'commit' });
    await deliverPush(page, client);
    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByText('Push-delivered list item')).toBeVisible();
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});

test('flag off opens the list without requesting permission or registering a subscription', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await context.grantPermissions(['notifications'], {
      origin: new URL(harness.baseUrl).origin,
    });
    const subscriptionRequests: string[] = [];
    await page.addInitScript(() => {
      const state = window as unknown as { permissionRequests: number };
      state.permissionRequests = 0;
      const notification = window.Notification;
      if (notification !== undefined) {
        Object.defineProperty(notification, 'requestPermission', {
          value: async () => {
            state.permissionRequests += 1;
            return 'granted';
          },
        });
      }
    });
    page.on('request', (request) => {
      if (request.url().includes('/api/web-push-subscriptions')) {
        subscriptionRequests.push(request.method());
      }
    });
    const projectsResponse = page.waitForResponse('**/api/projects**');
    await page.goto(harness.appRootUrl);
    expect(await (await projectsResponse).json()).not.toHaveProperty(
      'webPushVapidPublicKey',
    );
    await expect(
      page.getByText(
        'Auto-advance to the next non-empty console tab when one empties',
      ),
    ).toBeVisible();
    expect(subscriptionRequests).toEqual([]);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { permissionRequests: number })
            .permissionRequests,
      ),
    ).toBe(0);
  } finally {
    await harness.stop();
  }
});
