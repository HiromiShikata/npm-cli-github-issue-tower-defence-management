import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test('lays out several action toasts without overlap and preserves outside clicks', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(3);

    for (let index = 0; index < 5; index += 1) {
      await page
        .locator('.console-story-list-row')
        .first()
        .getByRole('button', { name: 'Move down' })
        .click();
    }

    const stack = page.locator('.console-action-toast-stack');
    await expect(stack).toBeVisible();
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      4,
    );

    const layout = await page
      .locator('.console-action-toast-stack-entry')
      .evaluateAll((entries) =>
        entries.map((entry) => {
          const box = entry.firstElementChild?.getBoundingClientRect();
          return {
            left: box?.x ?? 0,
            bottom:
              box === undefined ? 0 : window.innerHeight - box.y - box.height,
            top: box?.y ?? 0,
            height: box?.height ?? 0,
          };
        }),
      );
    expect(layout.every((entry) => entry.left === 12)).toBe(true);
    expect(layout.every((entry) => entry.bottom >= 12)).toBe(true);
    expect(
      layout
        .slice(1)
        .every(
          (entry, index) =>
            entry.top >= layout[index].top + layout[index].height,
        ),
    ).toBe(true);

    const toggle = page.locator('.console-action-toast-stack-toggle');
    await expect(toggle).toBeVisible();
    const toggleBox = await toggle.boundingBox();
    const lowestToast = layout.reduce((lowest, entry) =>
      entry.top > lowest.top ? entry : lowest,
    );
    expect(toggleBox).not.toBeNull();
    expect(toggleBox?.x).toBe(12);
    expect(
      toggleBox === null ? 0 : toggleBox.y + toggleBox.height,
    ).toBeLessThanOrEqual(lowestToast.top);

    await page.evaluate(() => {
      (window as unknown as { outsideClicks: number }).outsideClicks = 0;
      document.addEventListener('click', () => {
        const state = window as unknown as { outsideClicks: number };
        state.outsideClicks += 1;
      });
    });
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { outsideClicks: number }).outsideClicks,
        ),
      )
      .toBe(1);
  } finally {
    await harness.stop();
  }
});
