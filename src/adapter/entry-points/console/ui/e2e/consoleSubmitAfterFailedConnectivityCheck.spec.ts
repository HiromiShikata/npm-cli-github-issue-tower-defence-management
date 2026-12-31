import { chromium, devices, expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const SUBMIT_BODY = 'durable offline submit reconnects promptly';

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

test('delivers an offline submit after a failed online connectivity check', async () => {
  const harness = await startConsoleE2eHarness();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: devices['Desktop Chrome'].viewport,
  });
  const page = await context.newPage();
  try {
    await page.addInitScript(() => {
      const state = {
        armed: false,
        consumed: false,
        firstConnectivityRequestStartedAt: undefined as number | undefined,
      };
      Object.assign(window, { connectivityFailureState: state });
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...arguments_: Parameters<typeof fetch>) => {
        const [input] = arguments_;
        const requestUrl =
          typeof input === 'string'
            ? input
            : input instanceof Request
              ? input.url
              : input.url;
        if (
          state.armed &&
          navigator.onLine &&
          new URL(requestUrl, window.location.href).pathname ===
            '/api/connectivity'
        ) {
          const requestStartedAt = performance.now();
          state.firstConnectivityRequestStartedAt ??= requestStartedAt;
          if (
            requestStartedAt - state.firstConnectivityRequestStartedAt <=
            1_000
          ) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            state.consumed = true;
            throw new TypeError('Injected connectivity failure');
          }
        }
        const response = await originalFetch(...arguments_);
        if (
          state.armed &&
          navigator.onLine &&
          state.firstConnectivityRequestStartedAt !== undefined
        ) {
          const responseReadyAt = state.firstConnectivityRequestStartedAt + 100;
          const responseDelay = responseReadyAt - performance.now();
          if (responseDelay > 0) {
            await new Promise((resolve) => setTimeout(resolve, responseDelay));
          }
        }
        return response;
      };
    });
    await openFixtureItem(page, harness);
    await expect(page.locator('.console-composer-input')).toBeVisible();

    await page.context().setOffline(true);
    await page.locator('.console-composer-input').fill(SUBMIT_BODY);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(page.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );

    await page.evaluate(() => {
      const state = window as Window & {
        connectivityFailureState: { armed: boolean; consumed: boolean };
      };
      state.connectivityFailureState.armed = true;
    });
    await page.context().setOffline(false);

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as Window & {
                connectivityFailureState: {
                  consumed: boolean;
                };
              }
            ).connectivityFailureState.consumed,
        ),
      )
      .toBe(true);
    expect(
      harness.commentCalls.filter((call) => call.body.includes(SUBMIT_BODY))
        .length,
    ).toBe(0);
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((call) => call.body.includes(SUBMIT_BODY))
            .length,
        { timeout: 3_000 },
      )
      .toBe(1);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as Window & {
                connectivityFailureState: {
                  armed: boolean;
                  consumed: boolean;
                };
              }
            ).connectivityFailureState.consumed,
        ),
      )
      .toBe(true);
    expect(
      harness.commentCalls.filter((call) => call.body.includes(SUBMIT_BODY))
        .length,
    ).toBe(1);
  } finally {
    await context.close();
    await browser.close();
    await harness.stop();
  }
});
