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
  await expect(
    page.getByRole('button', { name: 'Close as not planned', exact: true }),
  ).toBeVisible();
};

const openTodoFixtureItem = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Todo by human' }).click();
  await page
    .locator('.console-item-row', {
      hasText:
        'Auto-advance to the next non-empty console tab when one empties',
    })
    .click();
  await expect(
    page.getByRole('button', { name: 'Close as not planned', exact: true }),
  ).toBeVisible();
};

const countGithubCall = (harness: ConsoleE2eHarness, method: string): number =>
  harness.loadStats().githubRepositoryCallsByMethod[method] ?? 0;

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
  const auxiliaryPages: Page[] = [];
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
    const todoPage = await context.newPage();
    auxiliaryPages.push(todoPage);
    await openTodoFixtureItem(todoPage, harness);
    const statusPageOne = await context.newPage();
    auxiliaryPages.push(statusPageOne);
    await openFixtureItem(statusPageOne, harness);
    const statusPageTwo = await context.newPage();
    auxiliaryPages.push(statusPageTwo);
    await openFixtureItem(statusPageTwo, harness);
    await context.setOffline(true);
    await page.reload();
    await expect(
      page.getByRole('button', { name: 'Close as not planned', exact: true }),
    ).toBeVisible();
    const initialCloseCount = harness.closeIssueCalls.length;
    const initialCreateCount = harness.createIssueCalls.length;
    const initialStatusCount = countGithubCall(harness, 'updateStatus');

    await page
      .locator('.console-composer-input')
      .fill('offline status handoff');
    await page
      .getByRole('button', {
        name: 'Comment & Awaiting Workspace',
        exact: true,
      })
      .click();
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBe(1);

    await todoPage
      .getByRole('button', { name: 'Close as not planned', exact: true })
      .click();
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBe(2);

    await statusPageOne
      .getByRole('button', { name: /^Awaiting Workspace$/ })
      .click();
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBe(3);
    await statusPageTwo
      .getByRole('button', { name: /^Awaiting Workspace$/ })
      .click();
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBe(4);

    await page.goto(harness.appRootUrl);
    await page.locator('.console-task-create-button').click();
    await page
      .getByRole('textbox', { name: /title/i })
      .fill('offline incident fixture task');
    await page.getByRole('button', { name: /^create$/i }).click();
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBe(5);

    expect(harness.closeIssueCalls).toHaveLength(initialCloseCount);
    expect(harness.createIssueCalls).toHaveLength(initialCreateCount);
    expect(countGithubCall(harness, 'updateStatus')).toBe(initialStatusCount);

    const queuedActions = await readPersistedSubmits(page);
    expect(queuedActions).toHaveLength(5);
    const actionIds = queuedActions.map((action) => action.id);
    const hasQueuedActionId = (line: string): boolean => {
      const prefix = line.startsWith('[console-action-receipt] ')
        ? '[console-action-receipt] '
        : line.startsWith('[console-client-diagnostic] ')
          ? '[console-client-diagnostic] '
          : null;
      if (prefix === null) return false;
      const event = JSON.parse(line.slice(prefix.length)) as {
        actionId?: string;
      };
      return event.actionId !== undefined && actionIds.includes(event.actionId);
    };

    for (const auxiliaryPage of auxiliaryPages.splice(0)) {
      await auxiliaryPage.close();
    }
    await page.reload();
    await expect(page.locator('.console-offline-bar')).toContainText(
      '5 queued',
    );
    await context.setOffline(false);
    await expect
      .poll(
        () => {
          const receiptCount = serverLogLines.filter(
            (line) =>
              line.startsWith('[console-action-receipt] ') &&
              hasQueuedActionId(line),
          ).length;
          const auditCount = serverLogLines.filter((line) => {
            if (
              !line.startsWith('[console-client-diagnostic] ') ||
              !hasQueuedActionId(line)
            )
              return false;
            const event = JSON.parse(
              line.slice('[console-client-diagnostic] '.length),
            ) as { type?: string };
            return event.type === 'submit_removal_audit';
          }).length;
          return receiptCount >= 10 && auditCount >= 5;
        },
        { timeout: 30000 },
      )
      .toBe(true);

    const backlogCount = serverLogLines.filter((line) => {
      if (!line.startsWith('[console-client-diagnostic] ')) return false;
      const event = JSON.parse(
        line.slice('[console-client-diagnostic] '.length),
      ) as { pageLoadId?: string };
      return event.pageLoadId === 'earlier-page';
    }).length;
    expect(backlogCount).toBeGreaterThanOrEqual(201);
    expect(
      harness.commentCalls.filter((call) =>
        call.body.includes('offline status handoff'),
      ),
    ).toHaveLength(1);
    expect(harness.closeIssueCalls).toHaveLength(initialCloseCount + 1);
    expect(harness.createIssueCalls).toHaveLength(initialCreateCount + 1);
    expect(countGithubCall(harness, 'updateStatus')).toBe(
      initialStatusCount + 3,
    );
    originalLog('tasks listed: 1324');
    originalLog(`backlog size: ${backlogCount}`);

    const receiptLines = serverLogLines.filter(
      (line) =>
        line.startsWith('[console-action-receipt] ') && hasQueuedActionId(line),
    );
    const auditLines = serverLogLines.filter((line) => {
      if (
        !line.startsWith('[console-client-diagnostic] ') ||
        !hasQueuedActionId(line)
      )
        return false;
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
      expect(matchingReceiptLines.length).toBeGreaterThanOrEqual(2);
      expect(matchingAuditLines.length).toBeGreaterThanOrEqual(1);
      const receivedReceiptLine = matchingReceiptLines.find((line) =>
        line.includes('"outcome":"received"'),
      );
      const respondedReceiptLine = matchingReceiptLines.find((line) =>
        line.includes('"outcome":"responded"'),
      );
      expect(receivedReceiptLine).toBeDefined();
      expect(respondedReceiptLine).toBeDefined();
      expect(
        JSON.parse(
          receivedReceiptLine?.slice('[console-action-receipt] '.length) ?? '',
        ),
      ).toMatchObject({ outcome: 'received', statusCode: null });
      expect(
        JSON.parse(
          respondedReceiptLine?.slice('[console-action-receipt] '.length) ?? '',
        ),
      ).toMatchObject({ outcome: 'responded' });
      originalLog(receivedReceiptLine);
      originalLog(respondedReceiptLine);
      originalLog(matchingAuditLines[0]);
    }
  } finally {
    console.log = originalLog;
    for (const auxiliaryPage of auxiliaryPages) {
      await auxiliaryPage.close();
    }
    await harness?.stop();
  }
});
