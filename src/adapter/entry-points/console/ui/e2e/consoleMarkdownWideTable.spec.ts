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

    const numericCells = cells.filter((cell) =>
      /^[\d,.]+%?$/.test(cell.text),
    );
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
      const tableLeft = element.getBoundingClientRect().left;
      const tableRight = element.getBoundingClientRect().right;
      const leftOf = (selector: string) => {
        const cell = element.querySelector(selector);
        if (cell === null) {
          throw new Error(`cell not found: ${selector}`);
        }
        return cell.getBoundingClientRect().left;
      };
      return {
        tableLeft,
        tableRight,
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

test('the wide table is the first ancestor of its body cell that the console swipe hook skips (computed overflow-x auto and scrollWidth above clientWidth), and a touch swipe inside it leaves the detail on the same item', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openFixtureItemDetail(page, harness);

    const firstSkippingAncestor = await wideNumericTable(page)
      .locator('tbody td')
      .first()
      .evaluate((cell) => {
        let node: Element | null = cell;
        while (node !== null && node !== document.body) {
          const overflowX = getComputedStyle(node).overflowX;
          if (
            (overflowX === 'auto' || overflowX === 'scroll') &&
            node.scrollWidth > node.clientWidth
          ) {
            return node.tagName;
          }
          node = node.parentElement;
        }
        return null;
      });
    expect(firstSkippingAncestor).toBe('TABLE');

    const detailText = () =>
      page.locator('.console-detail-screen').first().innerText();
    const detailBefore = await detailText();

    await wideNumericTable(page).evaluate((element) => {
      element.scrollLeft = 40;
      const touchAt = (clientX: number) =>
        new Touch({
          identifier: 1,
          target: element,
          clientX,
          clientY: 200,
        });
      const start = touchAt(300);
      const end = touchAt(100);
      element.dispatchEvent(
        new TouchEvent('touchstart', {
          touches: [start],
          targetTouches: [start],
          changedTouches: [start],
          bubbles: true,
        }),
      );
      element.dispatchEvent(
        new TouchEvent('touchmove', {
          touches: [end],
          targetTouches: [end],
          changedTouches: [end],
          bubbles: true,
        }),
      );
      element.dispatchEvent(
        new TouchEvent('touchend', {
          touches: [],
          targetTouches: [],
          changedTouches: [end],
          bubbles: true,
        }),
      );
    });

    await expect.poll(detailText).toBe(detailBefore);
  } finally {
    await harness.stop();
  }
});

test('header and first-column cells of a 412px wide table keep their minimum widths, the Japanese header wraps to at most 3 lines, and each br-separated segment of a first-column label stays on one line', async ({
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
      const header = table.querySelector('thead th:nth-child(2)');
      const label = table.querySelector('tbody tr:first-child td:first-child');
      if (header === null || label === null) {
        throw new Error('the wide table must have a second header and a first-column label');
      }
      return {
        headerText: (header.textContent ?? '').trim(),
        headerLines: lineCountOf(header),
        headerWidth: header.getBoundingClientRect().width,
        headerMinWidth: parseFloat(getComputedStyle(header).minWidth),
        labelWidth: label.getBoundingClientRect().width,
        labelMinWidth: parseFloat(getComputedStyle(label).minWidth),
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
    expect(measured.headerLines).toBeLessThanOrEqual(3);
    expect(measured.headerWidth).toBeGreaterThanOrEqual(
      measured.headerMinWidth,
    );
    expect(measured.labelWidth).toBeGreaterThanOrEqual(
      measured.labelMinWidth,
    );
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
      const header = element.querySelector('th');
      const cell = element.querySelector('td');
      if (header === null || cell === null) {
        throw new Error('narrow table must have a header and a body cell');
      }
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
