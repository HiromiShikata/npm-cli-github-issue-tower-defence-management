import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';

const versionBServiceWorker = `
self.addEventListener('install', () => {});
self.addEventListener('fetch', (event) => event.respondWith(fetch(event.request)));
`;
const serviceWorkerPath = fileURLToPath(
  new URL('../dist/sw.js', import.meta.url),
);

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

test('loads the V2 shell offline after its first online visit', async ({
  context,
  page,
}) => {
  await page.goto('./');
  await waitForControlledPage(page);

  await context.setOffline(true);
  await page.reload();

  await expect(
    page.getByRole('heading', { name: 'TDPM Console V2' }),
  ).toBeVisible();
});

test('waits for a changed service worker until the page reloads', async ({
  page,
}) => {
  await page.goto('./');
  await waitForControlledPage(page);
  const versionAController = await page.evaluate(
    () => navigator.serviceWorker.controller?.scriptURL,
  );
  await page.evaluate(() => {
    (window as Window & { __openedMarker?: string }).__openedMarker =
      'same-document';
  });
  const versionABytes = readFileSync(serviceWorkerPath, 'utf8');
  expect(versionABytes).not.toBe(versionBServiceWorker);
  writeFileSync(serviceWorkerPath, versionBServiceWorker);

  await page.evaluate(async () => {
    const currentRegistration = await navigator.serviceWorker.ready;
    await currentRegistration.update();
  });
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Boolean(
            navigator.serviceWorker.controller &&
              navigator.serviceWorker.controller.scriptURL,
          ),
        ),
      { timeout: 3000 },
    )
    .toBe(true);
  expect(
    await page.evaluate(
      () => (window as Window & { __openedMarker?: string }).__openedMarker,
    ),
  ).toBe('same-document');
  expect(
    await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL),
  ).toBe(versionAController);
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
    .poll(
      () =>
        page.evaluate(async () => {
          const currentRegistration = await navigator.serviceWorker.ready;
          return (
            currentRegistration.active?.scriptURL ??
            navigator.serviceWorker.controller?.scriptURL
          );
        }),
      { timeout: 3000 },
    )
    .toContain('/v2/sw.js');
});
