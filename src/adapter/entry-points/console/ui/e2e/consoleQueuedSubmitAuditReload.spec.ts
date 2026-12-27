import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  type ConsoleE2eProductionScaleTaskDetailOptions,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';

const readPersistedSubmits = (page: Page): Promise<Array<{ id: string }>> =>
  page.evaluate(
    () =>
      new Promise<Array<{ id: string }>>((resolve, reject) => {
        const open = indexedDB.open('console-submit-queue', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db
            .transaction('submits', 'readonly')
            .objectStore('submits')
            .getAll();
          request.onsuccess = () => {
            db.close();
            resolve(request.result as Array<{ id: string }>);
          };
          request.onerror = () => reject(request.error);
        };
      }),
  );

const openFixtureItem = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

const PRODUCTION_SCALE_TASK_DETAIL: ConsoleE2eProductionScaleTaskDetailOptions =
  {
    openItemCount: 405,
    iceboxItemCount: 484,
    doneItemCount: 387,
    storyCount: 48,
    imagesPerItem: 3,
    bodyDelayMs: 25,
    commentDelayMs: 21,
    imageDelayMs: 21,
    imageBytes: 2048,
  };

const diagnosticEvent = (id: string) => ({
  id,
  type: 'connectivity_changed',
  at: '2026-12-27T04:00:00.000Z',
  pageLoadId: 'earlier-page',
  bundleVersion: 'fixture',
  online: false,
});

test('offline queued console actions survive reload and produce received, outcome and audit records', async ({
  page,
}) => {
  const originalLog = console.log;
  const serverLogLines: string[] = [];
  console.log = (...arguments_: unknown[]): void => {
    const line = arguments_.map((argument) => String(argument)).join(' ');
    if (
      line.startsWith('[console-action-receipt] ') ||
      line.startsWith('[console-client-diagnostic] ')
    ) {
      serverLogLines.push(line);
    }
    originalLog(...arguments_);
  };
  let harness: ConsoleE2eHarness | null = null;
  try {
    harness = await startConsoleE2eHarness({
      productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
    });
    const context = page.context();
    await openFixtureItem(page, harness);
    await page.evaluate(
      (events) => {
        localStorage.setItem(
          'console-client-diagnostics',
          JSON.stringify(events),
        );
        localStorage.setItem(
          'console-client-diagnostics:earlier-page',
          JSON.stringify(events),
        );
      },
      Array.from({ length: 201 }, (_, index) =>
        diagnosticEvent(`backlog-${index}`),
      ),
    );
    await context.setOffline(true);
    await page
      .locator('.console-composer-input')
      .fill('offline status handoff');
    await page
      .getByRole('button', {
        name: 'Comment & Awaiting Workspace',
        exact: true,
      })
      .click();

    await page
      .getByRole('button', { name: 'Close as not planned', exact: true })
      .click();
    await page.getByRole('button', { name: /^Awaiting Workspace$/ }).click();
    await page.getByRole('button', { name: /^Awaiting Workspace$/ }).click();

    await page.goto(harness.appRootUrl);
    await page.locator('.console-task-create-button').click();
    await page
      .getByRole('textbox', { name: /title/i })
      .fill('offline incident fixture task');
    await page.getByRole('button', { name: /^create$/i }).click();

    const queuedActions = await readPersistedSubmits(page);
    expect(queuedActions).toHaveLength(5);
    const actionIds = queuedActions.map((action) => action.id);

    await page.reload();
    await expect(page.locator('.console-offline-bar')).toContainText(
      '5 queued',
    );
    await context.setOffline(false);
    await expect
      .poll(() => {
        const receiptCount = serverLogLines.filter((line) =>
          line.startsWith('[console-action-receipt] '),
        ).length;
        const auditCount = serverLogLines.filter((line) => {
          if (!line.startsWith('[console-client-diagnostic] ')) return false;
          const event = JSON.parse(
            line.slice('[console-client-diagnostic] '.length),
          ) as { type?: string };
          return event.type === 'submit_removal_audit';
        }).length;
        const backlogCount = serverLogLines.filter((line) => {
          if (!line.startsWith('[console-client-diagnostic] ')) return false;
          const event = JSON.parse(
            line.slice('[console-client-diagnostic] '.length),
          ) as { id?: string };
          return event.id?.startsWith('backlog-') === true;
        }).length;
        return receiptCount === 10 && auditCount === 5 && backlogCount >= 201;
      })
      .toBe(true);

    const receiptLines = serverLogLines.filter((line) =>
      line.startsWith('[console-action-receipt] '),
    );
    const auditLines = serverLogLines.filter((line) => {
      if (!line.startsWith('[console-client-diagnostic] ')) return false;
      const event = JSON.parse(
        line.slice('[console-client-diagnostic] '.length),
      ) as { type?: string };
      return event.type === 'submit_removal_audit';
    });
    for (const actionId of actionIds) {
      const matchingReceiptLines = receiptLines.filter((line) => {
        const receipt = JSON.parse(
          line.slice('[console-action-receipt] '.length),
        ) as { actionId?: string };
        return receipt.actionId === actionId;
      });
      const matchingAuditLines = auditLines.filter((line) => {
        const audit = JSON.parse(
          line.slice('[console-client-diagnostic] '.length),
        ) as { actionId?: string };
        return audit.actionId === actionId;
      });
      expect(matchingReceiptLines).toHaveLength(2);
      expect(matchingAuditLines).toHaveLength(1);
      expect(
        JSON.parse(
          matchingReceiptLines[0].slice('[console-action-receipt] '.length),
        ),
      ).toMatchObject({ outcome: 'received', statusCode: null });
      expect(
        JSON.parse(
          matchingReceiptLines[1].slice('[console-action-receipt] '.length),
        ),
      ).toMatchObject({ outcome: 'responded' });
      originalLog(matchingReceiptLines[0]);
      originalLog(matchingReceiptLines[1]);
      originalLog(matchingAuditLines[0]);
    }
  } finally {
    console.log = originalLog;
    await harness?.stop();
  }
});
