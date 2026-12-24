import { expect, type Page, test } from '@playwright/test';

const versionBServiceWorker = `
self.addEventListener('install', () => {});
self.addEventListener('message', (event) => {
  event.ports[0]?.postMessage('version-b');
});
self.addEventListener('fetch', (event) => event.respondWith(fetch(event.request)));
`;

const waitForControlledPage = async (page: Page) => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    await new Promise<void>((resolve) => {
      if (navigator.serviceWorker.controller) {
        resolve();
        return;
      }
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => resolve(),
        {
          once: true,
        },
      );
    });
  });
};

const pingServiceWorker = async (
  page: Page,
  workerType: 'controller' | 'active' | 'waiting-or-installing',
) =>
  page.evaluate(async (requestedWorkerType) => {
    const registration = await navigator.serviceWorker.ready;
    const worker =
      requestedWorkerType === 'controller'
        ? navigator.serviceWorker.controller
        : requestedWorkerType === 'active'
          ? registration.active
          : (registration.waiting ?? registration.installing);
    if (!worker) {
      return null;
    }
    return new Promise<unknown>((resolve) => {
      const channel = new MessageChannel();
      const timeoutId = window.setTimeout(() => resolve(null), 1000);
      channel.port1.addEventListener(
        'message',
        (event) => {
          window.clearTimeout(timeoutId);
          resolve(event.data);
        },
        { once: true },
      );
      channel.port1.start();
      worker.postMessage('version-check', [channel.port2]);
    });
  }, workerType);

test('loads the V2 shell offline after its first online visit', async ({
  context,
  page,
}) => {
  await page.goto('./');
  await waitForControlledPage(page);
  const serviceWorkerPaths = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return {
      scopePathname: new URL(registration.scope).pathname,
      controllerScriptPathname: navigator.serviceWorker.controller
        ? new URL(navigator.serviceWorker.controller.scriptURL).pathname
        : null,
    };
  });
  expect(serviceWorkerPaths.scopePathname).toBe('/v2/');
  expect(serviceWorkerPaths.controllerScriptPathname).toBe('/v2/sw.js');

  await context.setOffline(true);
  await page.reload();

  await expect(
    page.getByRole('heading', { name: 'TDPM Console V2' }),
  ).toBeVisible();
});

test('waits for a changed service worker until the page reloads', async ({
  context,
  page,
}) => {
  await page.goto('./');
  await waitForControlledPage(page);
  expect(await pingServiceWorker(page, 'controller')).not.toBe('version-b');
  await page.evaluate(() => {
    (window as Window & { __openedMarker?: string }).__openedMarker =
      'same-document';
  });
  let versionBRouteHit = false;
  let versionBAlternativeHit = false;
  await context.route('**/v2/sw.js', async (route) => {
    versionBRouteHit = true;
    await route.fulfill({
      body: versionBServiceWorker,
      contentType: 'application/javascript',
    });
  });

  await page.evaluate(async () => {
    const currentRegistration = await navigator.serviceWorker.ready;
    await currentRegistration.update();
  });
  await page.waitForTimeout(1000);
  if (!versionBRouteHit) {
    await context.unroute('**/v2/sw.js');
    const cdpSession = await context.newCDPSession(page);
    await cdpSession.send('Fetch.enable', {
      patterns: [
        {
          requestStage: 'Response',
          urlPattern: '*://*/v2/sw.js',
        },
      ],
    });
    cdpSession.on('Fetch.requestPaused', async (event) => {
      if (event.request.url.endsWith('/v2/sw.js')) {
        versionBAlternativeHit = true;
        await cdpSession.send('Fetch.fulfillRequest', {
          body: Buffer.from(versionBServiceWorker).toString('base64'),
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'application/javascript' },
          ],
          requestId: event.requestId,
        });
        return;
      }
      await cdpSession.send('Fetch.continueRequest', {
        requestId: event.requestId,
      });
    });
    await page.evaluate(async () => {
      const currentRegistration = await navigator.serviceWorker.ready;
      await currentRegistration.update();
    });
  }
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Boolean(navigator.serviceWorker.controller?.scriptURL),
        ),
      { timeout: 3000 },
    )
    .toBe(true);
  expect(versionBRouteHit || versionBAlternativeHit).toBe(true);
  await expect
    .poll(() => pingServiceWorker(page, 'waiting-or-installing'), {
      timeout: 3000,
    })
    .toBe('version-b');
  expect(
    await page.evaluate(
      () => (window as Window & { __openedMarker?: string }).__openedMarker,
    ),
  ).toBe('same-document');
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const currentRegistration = await navigator.serviceWorker.ready;
          return Boolean(
            currentRegistration.waiting ?? currentRegistration.installing,
          );
        }),
      { timeout: 3000 },
    )
    .toBe(true);

  await page.reload();
  await expect
    .poll(() => pingServiceWorker(page, 'active'), {
      timeout: 3000,
    })
    .toBe('version-b');
});
