import { readFile, writeFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';

const versionBServiceWorker = `
self.addEventListener('install', () => {});
self.addEventListener('message', (event) => {
  event.ports[0]?.postMessage('version-b');
});
self.addEventListener('fetch', (event) => event.respondWith(fetch(event.request)));
`;

const pagesWithV2Preference = new WeakSet<Page>();

const saveV2Preference = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => localStorage.setItem('tdpm-console-version', 'v2'));
  pagesWithV2Preference.add(page);
};

const waitForControlledPage = async (page: Page) => {
  if (!pagesWithV2Preference.has(page)) {
    await saveV2Preference(page);
  }
  await page.goto('./');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(
      () => page.evaluate(() => navigator.serviceWorker.controller !== null),
      { timeout: 3000 },
    )
    .toBe(true);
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
  await saveV2Preference(page);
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

test('a changed service worker is not taken over while a V2 page is open', async ({
  context,
  page,
}) => {
  await saveV2Preference(page);
  const originalServiceWorkerBytes = await readFile('dist/sw.js');
  const versionBServiceWorkerBytes = Buffer.concat([
    originalServiceWorkerBytes,
    Buffer.from(versionBServiceWorker),
  ]);
  try {
    await waitForControlledPage(page);
    expect(await pingServiceWorker(page, 'controller')).not.toBe('version-b');
    await page.evaluate(() => {
      (window as Window & { __openedMarker?: string }).__openedMarker =
        'same-document';
    });
    await writeFile('dist/sw.js', versionBServiceWorkerBytes);

    await page.evaluate(async () => {
      const currentRegistration = await navigator.serviceWorker.ready;
      await currentRegistration.update();
    });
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
    expect(await pingServiceWorker(page, 'controller')).not.toBe('version-b');
    const pageC = await context.newPage();
    await pageC.goto('./');
    await expect
      .poll(() => pingServiceWorker(pageC, 'active'), {
        timeout: 3000,
      })
      .not.toBe('version-b');
    expect(
      await page.evaluate(
        () => (window as Window & { __openedMarker?: string }).__openedMarker,
      ),
    ).toBe('same-document');
  } finally {
    await writeFile('dist/sw.js', originalServiceWorkerBytes);
  }
});

test('a changed service worker takes effect on reload of the only open V2 page', async ({
  page,
}) => {
  await saveV2Preference(page);
  const originalServiceWorkerBytes = await readFile('dist/sw.js');
  const versionBServiceWorkerBytes = Buffer.concat([
    originalServiceWorkerBytes,
    Buffer.from(versionBServiceWorker),
  ]);
  try {
    await waitForControlledPage(page);
    await writeFile('dist/sw.js', versionBServiceWorkerBytes);
    await page.evaluate(async () => {
      const currentRegistration = await navigator.serviceWorker.ready;
      await currentRegistration.update();
    });
    await page.reload();
    await expect
      .poll(() => pingServiceWorker(page, 'active'), { timeout: 3000 })
      .toBe('version-b');
  } finally {
    await writeFile('dist/sw.js', originalServiceWorkerBytes);
  }
});

test('a changed service worker that is still installing takes effect on a reload that happens during install', async ({
  page,
}) => {
  await saveV2Preference(page);
  const originalServiceWorkerBytes = await readFile('dist/sw.js');
  const versionBServiceWorkerBytes = Buffer.concat([
    originalServiceWorkerBytes,
    Buffer.from(versionBServiceWorker),
  ]);
  try {
    await waitForControlledPage(page);
    await writeFile('dist/sw.js', versionBServiceWorkerBytes);
    await page.evaluate(async () => {
      const currentRegistration = await navigator.serviceWorker.ready;
      void currentRegistration.update();
    });
    await page.reload();
    await expect
      .poll(() => pingServiceWorker(page, 'active'), { timeout: 3000 })
      .toBe('version-b');
  } finally {
    await writeFile('dist/sw.js', originalServiceWorkerBytes);
  }
});

test('a changed service worker takes effect when all V2 pages are closed and reopened', async ({
  context,
  page,
}) => {
  await saveV2Preference(page);
  const originalServiceWorkerBytes = await readFile('dist/sw.js');
  const versionBServiceWorkerBytes = Buffer.concat([
    originalServiceWorkerBytes,
    Buffer.from(versionBServiceWorker),
  ]);
  try {
    await waitForControlledPage(page);
    await writeFile('dist/sw.js', versionBServiceWorkerBytes);
    await page.evaluate(async () => {
      const currentRegistration = await navigator.serviceWorker.ready;
      await currentRegistration.update();
    });
    await page.close();
    const reopenedPage = await context.newPage();
    await reopenedPage.goto('./');
    await expect
      .poll(() => pingServiceWorker(reopenedPage, 'active'), {
        timeout: 3000,
      })
      .toBe('version-b');
  } finally {
    await writeFile('dist/sw.js', originalServiceWorkerBytes);
  }
});
