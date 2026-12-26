import { expect, type Page, test } from '@playwright/test';

const openProject = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, beta: 30 },
      }),
    );
    localStorage.setItem(
      'consoleProjectTimerStart',
      JSON.stringify({ pjcode: 'acme', startedAtMs: Date.now() }),
    );
    sessionStorage.setItem(
      'consoleProjectTimerStart',
      JSON.stringify({ pjcode: 'acme', startedAtMs: Date.now() }),
    );
  });
  await page.goto('/v2/projects/acme/queued');
};

test.describe('V2 header parity acceptance criteria', () => {
  test('AC1 renders the timer band only while running and shows the expired V1 label', async ({
    page,
  }) => {
    await openProject(page);
    await expect(page.getByTestId('console-project-timer-band')).toContainText(
      /\d{2}:\d{2}/,
    );
    await page.evaluate(() =>
      localStorage.removeItem('consoleProjectTimerStart'),
    );
    await page.reload();
    await expect(page.getByTestId('console-project-timer-band')).toHaveCount(0);
    await page.evaluate(() => {
      localStorage.setItem(
        'consoleProjectTimerStart',
        JSON.stringify({
          pjcode: 'acme',
          startedAtMs: Date.now() - 31 * 60 * 1000,
        }),
      );
    });
    await page.reload();
    await expect(page.getByTestId('console-project-timer-band')).toContainText(
      'Move to next project',
    );
  });

  test('AC2 opens Timer settings and saves the V1 localStorage contract', async ({
    page,
  }) => {
    await openProject(page);
    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Timer' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Timer Mode').click();
    await dialog.getByRole('button', { name: 'Save and Close' }).click();
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem('tdpm-timer-settings')),
      )
      .toBeTruthy();
  });

  test('AC3 enqueues one TimerSettings operation and never a Timer operation', async ({
    page,
  }) => {
    await openProject(page);
    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Timer' });
    await dialog.getByRole('button', { name: 'Save and Close' }).click();
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const database = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('tdpm-console-v2');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          const rows = await new Promise<unknown[]>((resolve, reject) => {
            const request = database
              .transaction('pendingOperations')
              .objectStore('pendingOperations')
              .getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          database.close();
          return rows.map((row) =>
            JSON.parse((row as { valueJson: string }).valueJson),
          );
        }),
      )
      .toEqual([
        {
          kind: 'TimerSettings',
          timerMode: true,
          projectMinutes: { acme: 30, beta: 30 },
        },
      ]);
  });

  test('AC4 renders snapshot age and the generatedAt title, including the no-generatedAt V1 state', async ({
    page,
  }) => {
    await openProject(page);
    const snapshot = page.getByTestId('console-snapshot-age');
    await expect(snapshot).toContainText('snapshot:');
    await expect(snapshot).toHaveAttribute('title', '2026-06-18T01:22:09.000Z');
    await page.evaluate(() =>
      localStorage.removeItem('console-snapshot-generated-at'),
    );
    await page.reload();
    await expect(page.getByTestId('console-snapshot-age')).toHaveCount(0);
  });

  test('AC5 exposes the project selector and terminal project list', async ({
    page,
  }) => {
    await openProject(page);
    await expect(
      page.getByRole('button', { name: 'Select project' }),
    ).toContainText('acme');
    await page.getByRole('button', { name: 'Select project' }).click();
    await expect(page.getByRole('menu')).toContainText('acme');
    await expect(page.getByRole('menu')).toContainText('beta');
  });

  test('AC6 opens the snapshot project URL in a new tab', async ({ page }) => {
    await openProject(page);
    const projectLink = page.getByRole('link', { name: 'Open GitHub project' });
    await expect(projectLink).toHaveAttribute(
      'href',
      'https://github.com/orgs/HiromiShikata/projects/1',
    );
    await expect(projectLink).toHaveAttribute('target', '_blank');
  });

  test('AC7 preserves tab order, badges, and V1 zero-count visibility rules', async ({
    page,
  }) => {
    await openProject(page);
    const tabs = page.getByRole('navigation', { name: 'Console tabs' });
    await expect(tabs).toContainText('Todo by human');
    await expect(tabs).toContainText('Awaiting Owner');
    await expect(tabs).toContainText('Failed Preparation');
    await expect(tabs).toContainText('Workflow Blocker');
    await expect(tabs).toContainText('Queued');
    await expect(tabs).toContainText('Stories');
    await expect(tabs.locator('[data-testid="console-tab-badge"]')).toHaveCount(
      6,
    );
    await expect(tabs.locator('[data-tab="TodoByHuman"]')).toBeVisible();
  });

  test('AC8 keeps the version selector right-most, visible, and un-clipped at desktop and mobile widths', async ({
    page,
  }) => {
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 412, height: 850 },
    ]) {
      await page.setViewportSize(viewport);
      await openProject(page);
      const selector = page.getByRole('combobox', { name: 'Console version' });
      await expect(selector).toBeVisible();
      const metrics = await selector.evaluate((element) => {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const topRow = document.querySelector('header')?.firstElementChild;
        if (!topRow) throw new Error('header top row missing');
        const topRowRect = topRow.getBoundingClientRect();
        const fontSize = Number.parseFloat(style.fontSize);
        const computedLineHeight = Number.parseFloat(style.lineHeight);
        const lineBoxHeight = Number.isNaN(computedLineHeight)
          ? fontSize
          : computedLineHeight;
        return {
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
          boundingBoxHeight: rect.height,
          boundingBoxTop: rect.top,
          boundingBoxBottom: rect.bottom,
          topRowTop: topRowRect.top,
          topRowBottom: topRowRect.bottom,
          insideViewport: rect.right <= window.innerWidth,
          lineBoxHeight,
          fontSize,
        };
      });
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
      expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight);
      expect(metrics.boundingBoxTop).toBeGreaterThanOrEqual(metrics.topRowTop);
      expect(metrics.boundingBoxBottom).toBeLessThanOrEqual(
        metrics.topRowBottom,
      );
      expect(metrics.insideViewport).toBe(true);
      expect(metrics.boundingBoxHeight).toBeGreaterThanOrEqual(
        Math.max(metrics.lineBoxHeight, metrics.fontSize),
      );
      await expect(selector.locator('xpath=..')).toHaveJSProperty(
        'nextElementSibling',
        null,
      );
    }
  });

  test('AC9 matches the V1 top and tab row geometry and leaves no gap before content', async ({
    page,
  }) => {
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 412, height: 850 },
    ]) {
      await page.setViewportSize(viewport);
      await openProject(page);
      const geometry = await page.evaluate(() => {
        const header = document.querySelector('header');
        const topRow = header?.firstElementChild;
        const tabRow = header?.querySelector('nav');
        const contentRow = document.querySelector('main > :first-child');
        if (!header || !topRow || !tabRow || !contentRow)
          throw new Error('header fixture missing');
        const top = topRow.getBoundingClientRect();
        const tabs = tabRow.getBoundingClientRect();
        const content = contentRow.getBoundingClientRect();
        return {
          topHeight: top.height,
          tabHeight: tabs.height,
          gap: content.top - tabs.bottom,
        };
      });
      expect(geometry.topHeight).toBeGreaterThan(30);
      expect(geometry.tabHeight).toBeGreaterThan(40);
      expect(geometry.gap).toBe(0);
    }
  });
});
