import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const BADGE_TEXT_PAIRS = [
  {
    statusText: 'Awaiting Workspace',
    agentText: 'dem-wbs-task',
    letterSpacing: '0px',
    minAgentVisibleRatio: 1,
  },
  {
    statusText: 'Awaiting Workspace',
    agentText: 'zxcrs-spreadsheet-slack-task',
    letterSpacing: '0px',
    minAgentVisibleRatio: 1,
  },
  {
    statusText: 'Awaiting Workspace',
    agentText: 'zxcrs-spreadsheet-slack-task',
    letterSpacing: '0.15px',
    minAgentVisibleRatio: 1,
  },
  {
    statusText: 'Awaiting Workspace',
    agentText: 'zxcrs-spreadsheet-slack-task-ext',
    letterSpacing: '0px',
    minAgentVisibleRatio: 0.85,
  },
  {
    statusText: 'In Tmux by human',
    agentText: 'systems-analyst',
    letterSpacing: '0px',
    minAgentVisibleRatio: 1,
  },
];
const VIEWPORTS = [
  { width: 412, height: 900 },
  { width: 1280, height: 900 },
];

for (const viewport of VIEWPORTS) {
  for (const {
    statusText,
    agentText,
    letterSpacing,
    minAgentVisibleRatio,
  } of BADGE_TEXT_PAIRS) {
    test(`a queued row with ${statusText} and ${agentText} badges with letter spacing ${letterSpacing} stays on one line at ${viewport.width}px`, async ({
      page,
    }) => {
      const harness = await startConsoleE2eHarness();
      try {
        await page.setViewportSize(viewport);
        await page.goto(harness.appUrl.replace('/prs?', '/queued?'));
        const badgedRow = page
          .locator('.console-queued-item-row')
          .filter({ has: page.locator('.console-queued-item-badge') })
          .first();
        await expect(badgedRow).toBeVisible({ timeout: 5000 });

        const layout = await badgedRow.evaluate(
          (row, { texts, spacing }) => {
            const badgeContainer = row.querySelector<HTMLElement>(
              '.console-queued-item-badges',
            );
            const existingBadges = Array.from(
              row.querySelectorAll<HTMLElement>('.console-queued-item-badge'),
            );
            if (badgeContainer && existingBadges.length === 1) {
              badgeContainer.appendChild(existingBadges[0].cloneNode(true));
            }
            const badges = Array.from(
              row.querySelectorAll<HTMLElement>('.console-queued-item-badge'),
            );
            badges.forEach((badge, index) => {
              badge.textContent = texts[index] ?? '';
              badge.style.letterSpacing = spacing;
            });
            const title = row.querySelector<HTMLElement>(
              '.console-queued-item-title',
            );
            const rowRect = row.getBoundingClientRect();
            const badgeRects = badges.map((badge) =>
              badge.getBoundingClientRect(),
            );
            return {
              badgeCount: badges.length,
              rowHeight: rowRect.height,
              titleHeight: title ? title.getBoundingClientRect().height : 0,
              rowRight: rowRect.right,
              badgeTops: badgeRects.map((rect) => rect.top),
              badgeHeights: badgeRects.map((rect) => rect.height),
              badgeRights: badgeRects.map((rect) => rect.right),
              badgeVisibleRatios: badges.map(
                (badge) => badge.clientWidth / badge.scrollWidth,
              ),
              badgeClipped: badges.map(
                (badge) => badge.scrollWidth > badge.clientWidth,
              ),
              titleTextOverflow: title
                ? getComputedStyle(title).textOverflow
                : null,
              titleWidth: title ? title.getBoundingClientRect().width : 0,
              titleTruncated: title
                ? title.scrollWidth > title.clientWidth
                : false,
            };
          },
          { texts: [statusText, agentText], spacing: letterSpacing },
        );

        expect(layout.badgeCount).toBe(2);
        expect(layout.badgeTops[1]).toBe(layout.badgeTops[0]);
        expect(layout.rowHeight).toBeLessThan(layout.titleHeight * 2);
        expect(layout.titleTextOverflow).toBe('ellipsis');
        expect(layout.badgeClipped[0]).toBe(false);
        expect(layout.badgeRights[0]).toBeLessThanOrEqual(layout.rowRight);
        expect(layout.badgeRights[1]).toBeLessThanOrEqual(layout.rowRight);
        if (viewport.width === 412) {
          expect(layout.titleWidth).toBeGreaterThanOrEqual(28);
          expect(layout.titleTruncated).toBe(true);
        }
        expect(layout.badgeVisibleRatios[0]).toBe(1);
        expect(layout.badgeVisibleRatios[1]).toBeGreaterThanOrEqual(
          minAgentVisibleRatio,
        );
      } finally {
        await harness.stop();
      }
    });
  }
}
