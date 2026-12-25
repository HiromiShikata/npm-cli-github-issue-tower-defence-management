import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_OFFLINE_FIRST_LAST_TAB_SUMMARY,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const assertRowsRenderVerticallyAndHydrateOnScroll = async (
  page: Page,
  listUrl: string,
  firstTitle: string,
  secondTitle: string,
  assertLastRowText: (row: Locator) => Promise<void>,
) => {
  await page.setViewportSize({ width: 412, height: 180 });
  await page.goto(listUrl);

  const rows = page.locator('.console-list-row');
  await expect(rows).toHaveCount(8);
  await expect(rows.first()).toContainText(firstTitle);
  await expect(rows.last()).toContainText(secondTitle);

  const layout = await rows.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left };
    }),
  );
  expect(layout[1].top).toBeGreaterThanOrEqual(layout[0].bottom);
  expect(layout[1].left).toBe(layout[0].left);

  const lastRowContent = rows.last().locator(':scope > *').first();
  await expect
    .poll(() =>
      lastRowContent.evaluate((element) =>
        element.checkVisibility({ contentVisibilityAuto: true }),
      ),
    )
    .toBe(false);
  await rows.last().scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      lastRowContent.evaluate((element) =>
        element.checkVisibility({ contentVisibilityAuto: true }),
      ),
    )
    .toBe(true);
  await expect(rows.last()).toContainText(secondTitle);
  await assertLastRowText(rows.last());
};

test('tab list skips offscreen rows and renders their full text after scrolling', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    offlineFirstListLayout: true,
  });
  try {
    await assertRowsRenderVerticallyAndHydrateOnScroll(
      page,
      harness.appUrl,
      'Serve the committed console UI bundle from serveConsole',
      'Clean up stale console UI test fixtures',
      (lastRow) =>
        expect(lastRow).toContainText(
          CONSOLE_E2E_OFFLINE_FIRST_LAST_TAB_SUMMARY,
        ),
    );
  } finally {
    await harness.stop();
  }
});

test('queued list skips offscreen rows and renders their full text after scrolling', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    offlineFirstListLayout: true,
  });
  try {
    await assertRowsRenderVerticallyAndHydrateOnScroll(
      page,
      harness.appUrl.replace('/prs?', '/queued?'),
      'Add telemetry to the TDPM cost dashboard',
      'Migrate the rate-limit store to a shared Redis backend',
      (lastRow) => expect(lastRow).toContainText('Preparationdeveloper'),
    );
  } finally {
    await harness.stop();
  }
});
