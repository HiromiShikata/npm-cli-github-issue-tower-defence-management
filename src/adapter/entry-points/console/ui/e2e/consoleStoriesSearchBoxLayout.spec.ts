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
      const filterBar = wrapper.closest<HTMLElement>(
        '.console-story-filter-bar',
      );
      if (!filterBar) {
        throw new Error('Stories search wrapper is not inside the filter bar');
      }
      const fieldToggle = filterBar.querySelector<HTMLElement>(
        '.console-story-row-field-toggles',
      );
      if (!fieldToggle) {
        throw new Error(
          'Stories field toggles are missing from the filter bar',
        );
      }
      const wrapperRect = wrapper.getBoundingClientRect();
      const fieldToggleRect = fieldToggle.getBoundingClientRect();

      return {
        wrapperWidth: wrapperRect.width,
        wrapperTop: wrapperRect.top,
        wrapperBottom: wrapperRect.bottom,
        fieldToggleTop: fieldToggleRect.top,
        fieldToggleBottom: fieldToggleRect.bottom,
      };
    });

    await expect(fieldToggles).toBeVisible();
    expect(Math.abs(layout.wrapperWidth - 410)).toBeLessThanOrEqual(1);
    expect(layout.wrapperTop).toBeLessThan(layout.fieldToggleBottom);
    expect(layout.fieldToggleTop).toBeLessThan(layout.wrapperBottom);

    const assertSearchCancelControlHidden = async () => {
      const cancelControlDisplay = await page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>(
          '[data-testid="console-story-search-input"]',
        );
        if (!input) {
          throw new Error('Stories search input is missing');
        }
        return window.getComputedStyle(input, '::-webkit-search-cancel-button')
          .display;
      });
      if (cancelControlDisplay === 'none') {
        return;
      }
      const stylesheetHidesCancelControl = await page.evaluate(() => {
        const cancelControlRules = Array.from(document.styleSheets)
          .flatMap((stylesheet) => Array.from(stylesheet.cssRules))
          .filter(
            (rule): rule is CSSStyleRule =>
              rule instanceof CSSStyleRule &&
              rule.selectorText.includes('::-webkit-search-cancel-button'),
          );
        return cancelControlRules.some((rule) => rule.style.display === 'none');
      });
      expect(stylesheetHidesCancelControl).toBe(true);
    };

    await expect(searchWrapper.locator('button')).toHaveCount(0);
    await assertSearchCancelControlHidden();
    await searchInput.fill('console');
    await expect(searchWrapper.locator('button')).toHaveCount(1);
    await assertSearchCancelControlHidden();
  } finally {
    await harness.stop();
  }
});
