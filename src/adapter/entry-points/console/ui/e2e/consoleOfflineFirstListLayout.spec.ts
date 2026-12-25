import { expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const assertRowsRenderVerticallyAndHydrateOnScroll = async (
  page: Page,
  listUrl: string,
  firstTitle: string,
  secondTitle: string,
) => {
  await page.setViewportSize({ width: 412, height: 180 });
  await page.goto(listUrl);

  const rows = page.locator('.console-list-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(firstTitle);
  await expect(rows.nth(1)).toContainText(secondTitle);

  const layout = await rows.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left };
    }),
  );
  expect(layout[1].top).toBeGreaterThanOrEqual(layout[0].bottom);
  expect(layout[1].left).toBe(layout[0].left);

  await expect
    .poll(() =>
      rows.nth(1).evaluate((element) =>
        element.checkVisibility({ contentVisibilityAuto: true }),
      ),
    )
    .toBe(false);
  await rows.nth(1).scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      rows.nth(1).evaluate((element) =>
        element.checkVisibility({ contentVisibilityAuto: true }),
      ),
    )
    .toBe(true);
  await expect(rows.nth(1)).toContainText(secondTitle);
};

test('tab list skips offscreen rows and renders their full text after scrolling', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await assertRowsRenderVerticallyAndHydrateOnScroll(
      page,
      harness.appUrl,
      'Serve the committed console UI bundle from serveConsole',
      'Clean up stale console UI test fixtures',
    );
  } finally {
    await harness.stop();
  }
});

test('queued list skips offscreen rows and renders their full text after scrolling', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await assertRowsRenderVerticallyAndHydrateOnScroll(
      page,
      harness.appUrl.replace('/prs?', '/queued?'),
      'Add telemetry to the TDPM cost dashboard',
      'Migrate the rate-limit store to a shared Redis backend',
    );
  } finally {
    await harness.stop();
  }
});
