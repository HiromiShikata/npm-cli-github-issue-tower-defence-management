import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

test.use({ viewport: { width: 412, height: 915 }, hasTouch: true });

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

const wideNumericTable = (page: Page) =>
  page.locator('.console-markdown table', { hasText: 'M12' });

const narrowTable = (page: Page) =>
  page.locator('.console-markdown table', { hasText: 'Kind' });

const openFixtureItemDetail = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();
  const descriptionToggle = page
    .locator('.console-panel button', { hasText: 'Description' })
    .first();
  await descriptionToggle.click();
  await expect(descriptionToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(wideNumericTable(page)).toBeAttached();
};

test('each numeric cell of a 12-column markdown table stays on one line at 412px (181, 2,023, 44.0%, 1,667 are never split)', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openFixtureItemDetail(page, harness);

    const cells = await wideNumericTable(page)
      .locator('td')
      .evaluateAll((elements) =>
        elements.map((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return {
            text: (element.textContent ?? '').trim(),
            lineCount: range.getClientRects().length,
          };
        }),
      );

    const numericCells = cells.filter((cell) => /^[\d,.]+%?$/.test(cell.text));
    expect(numericCells).toHaveLength(24);
    expect(numericCells.filter((cell) => cell.lineCount !== 1)).toEqual([]);
  } finally {
    await harness.stop();
  }
});

test('a wide markdown table scrolls horizontally inside its own box, the page does not overflow, and its first column stays at the left edge while scrolled', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openFixtureItemDetail(page, harness);

    const metrics = await wideNumericTable(page).evaluate((element) => ({
      overflowX: getComputedStyle(element).overflowX,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      pageScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(metrics.overflowX).toBe('auto');
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth);
    expect(metrics.pageScrollWidth).toBeLessThanOrEqual(metrics.innerWidth);

    await wideNumericTable(page).evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    expect(
      await wideNumericTable(page).evaluate((element) => element.scrollLeft),
    ).toBeGreaterThan(0);

    const positions = await wideNumericTable(page).evaluate((element) => {
      const tableRect = element.getBoundingClientRect();
      const leftOf = (selector: string): number =>
        element.querySelector(selector)?.getBoundingClientRect().left ??
        Number.NaN;
      return {
        tableLeft: tableRect.left,
        headerFirstLeft: leftOf('thead th:first-child'),
        bodyFirstLeft: leftOf('tbody tr:first-child td:first-child'),
        secondHeaderLeft: leftOf('thead th:nth-child(2)'),
      };
    });
    expect(positions.secondHeaderLeft).toBeLessThan(positions.tableLeft);
    expect(
      Math.abs(positions.headerFirstLeft - positions.tableLeft),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(positions.bodyFirstLeft - positions.tableLeft),
    ).toBeLessThanOrEqual(2);
  } finally {
    await harness.stop();
  }
});

test('the wide table is the first ancestor of its body cell that the console swipe hook skips (computed overflow-x auto or scroll and scrollWidth above clientWidth)', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openFixtureItemDetail(page, harness);

    const ancestors = await wideNumericTable(page)
      .locator('tbody td')
      .first()
      .evaluate((cell) => {
        const states: { tag: string; overflowX: string; scrolls: boolean }[] =
          [];
        let node: Element | null = cell.parentElement;
        while (node !== null && node !== document.body) {
          states.push({
            tag: node.tagName,
            overflowX: getComputedStyle(node).overflowX,
            scrolls: node.scrollWidth > node.clientWidth,
          });
          node = node.parentElement;
        }
        return states;
      });

    const firstSkipping = ancestors.find(
      (state) =>
        (state.overflowX === 'auto' || state.overflowX === 'scroll') &&
        state.scrolls,
    );
    expect(firstSkipping?.tag).toBe('TABLE');
  } finally {
    await harness.stop();
  }
});

test('header and first-column cells of a 412px wide table keep their declared minimum widths, the Japanese header wraps to 2 or 3 lines, the Latin header stays on one line, and each br-separated segment of a first-column label stays on one line', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openFixtureItemDetail(page, harness);

    const measured = await wideNumericTable(page).evaluate((table) => {
      const lineCountOf = (node: Node): number => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      };
      const emOf = (element: Element | null): number => {
        const style = getComputedStyle(element as Element);
        return parseFloat(style.minWidth) / parseFloat(style.fontSize);
      };
      const header = table.querySelector(
        'thead th:nth-child(2)',
      ) as HTMLElement;
      const projectHeader = table.querySelector(
        'thead th:first-child',
      ) as HTMLElement;
      const label = table.querySelector(
        'tbody tr:first-child td:first-child',
      ) as HTMLElement;
      const bodyCell = table.querySelector(
        'tbody tr:first-child td:nth-child(2)',
      ) as HTMLElement;
      return {
        headerText: (header.textContent ?? '').trim(),
        headerLines: lineCountOf(header),
        headerMinEm: emOf(header),
        projectHeaderLines: lineCountOf(projectHeader),
        labelMinEm: emOf(label),
        bodyCellMinEm: emOf(bodyCell),
        labelSegments: Array.from(label.childNodes)
          .filter(
            (node) =>
              node.nodeType === Node.TEXT_NODE &&
              (node.textContent ?? '').trim() !== '',
          )
          .map((node) => ({
            text: (node.textContent ?? '').trim(),
            lineCount: lineCountOf(node),
          })),
      };
    });

    expect(measured.headerText).toBe('フォーム反応率');
    expect(measured.headerMinEm).toBeCloseTo(4.5, 2);
    expect(measured.headerLines).toBeGreaterThanOrEqual(2);
    expect(measured.headerLines).toBeLessThanOrEqual(3);
    expect(measured.projectHeaderLines).toBe(1);
    expect(measured.labelMinEm).toBeCloseTo(8, 2);
    expect(measured.bodyCellMinEm).toBeCloseTo(3.5, 2);
    expect(measured.labelSegments.map((segment) => segment.text)).toEqual([
      '受託請負開発',
      '案件獲得',
    ]);
    expect(
      measured.labelSegments.filter((segment) => segment.lineCount !== 1),
    ).toEqual([]);
  } finally {
    await harness.stop();
  }
});

test('a narrow markdown table that fits keeps its look: no horizontal scroll, 4px 8px cell padding, and the header background', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openFixtureItemDetail(page, harness);

    const look = await narrowTable(page).evaluate((element) => {
      const header = element.querySelector('th') as HTMLElement;
      const cell = element.querySelector('td') as HTMLElement;
      const headerStyle = getComputedStyle(header);
      const cellStyle = getComputedStyle(cell);
      return {
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        tableWidth: element.getBoundingClientRect().width,
        paddingTop: cellStyle.paddingTop,
        paddingLeft: cellStyle.paddingLeft,
        borderTopWidth: cellStyle.borderTopWidth,
        headerBackground: headerStyle.backgroundColor,
      };
    });
    expect(look.scrollWidth).toBeLessThanOrEqual(look.clientWidth);
    expect(look.tableWidth).toBeLessThan(200);
    expect(look.paddingTop).toBe('4px');
    expect(look.paddingLeft).toBe('8px');
    expect(look.borderTopWidth).toBe('1px');
    expect(look.headerBackground).toBe('rgb(22, 27, 34)');
  } finally {
    await harness.stop();
  }
});
