import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test('keeps the Stories search box and field toggles aligned at 1280px', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Stories' }).click();

    await expect(page.locator('.console-story-list-row').first()).toBeVisible();

    const searchInput = page.locator(
      '[data-testid="console-story-search-input"]',
    );
    const searchWrapper = page.locator('.console-story-search-input');
    const fieldToggles = page.locator('.console-story-row-field-toggles');

    await expect(searchInput).toBeVisible();
    const layout = await searchWrapper.evaluate((wrapper) => {
      const fieldToggle = wrapper
        .closest('.console-story-filter-bar')
        ?.querySelector<HTMLElement>('.console-story-row-field-toggles');
      const wrapperRect = wrapper.getBoundingClientRect();
      const fieldToggleRect = fieldToggle?.getBoundingClientRect();
      const labelTops = fieldToggle
        ? Array.from(fieldToggle.querySelectorAll('label')).map(
            (label) => label.getBoundingClientRect().top,
          )
        : [];

      return {
        wrapperWidth: wrapperRect.width,
        wrapperTop: wrapperRect.top,
        wrapperBottom: wrapperRect.bottom,
        fieldToggleTop: fieldToggleRect?.top,
        fieldToggleBottom: fieldToggleRect?.bottom,
        labelTops,
      };
    });

    await expect(fieldToggles).toBeVisible();
    expect(Math.abs(layout.wrapperWidth - 410)).toBeLessThanOrEqual(1);
    expect(layout.fieldToggleTop).toBeDefined();
    expect(layout.fieldToggleBottom).toBeDefined();
    expect(layout.wrapperTop).toBeLessThan(layout.fieldToggleBottom as number);
    expect(layout.fieldToggleTop as number).toBeLessThan(layout.wrapperBottom);
    expect(layout.labelTops.length).toBeGreaterThan(0);
    for (const labelTop of layout.labelTops) {
      expect(Math.abs(labelTop - layout.labelTops[0])).toBeLessThanOrEqual(1);
    }

    await expect(searchWrapper.locator('button')).toHaveCount(0);
    await searchInput.fill('console');
    await expect(searchWrapper.locator('button')).toHaveCount(1);
  } finally {
    await harness.stop();
  }
});
