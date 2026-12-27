import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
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

const queueComment = async (page: Page, body: string): Promise<void> => {
  await page.locator('.console-composer-input').fill(body);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
};

test('offline queued console actions survive reload and produce one receipt and audit per action', async ({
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
    harness = await startConsoleE2eHarness();
    const context = page.context();
    await openFixtureItem(page, harness);
    await expect(page.locator('.console-composer-input')).toBeVisible();
    await context.setOffline(true);

    await queueComment(page, 'offline durable comment');
    await queueComment(page, 'offline durable second comment');
    await queueComment(page, 'offline durable third comment');

    const queuedActions = await readPersistedSubmits(page);
    expect(queuedActions).toHaveLength(3);
    const actionIds = queuedActions.map((action) => action.id);

    await page.reload();
    await expect(page.locator('.console-offline-bar')).toContainText(
      '3 queued',
    );

    await context.setOffline(false);
    await expect
      .poll(
        () => {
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
          return receiptCount === 3 && auditCount === 3;
        },
      )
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
      expect(matchingReceiptLines).toHaveLength(1);
      expect(matchingAuditLines).toHaveLength(1);
      originalLog(matchingReceiptLines[0]);
      originalLog(matchingAuditLines[0]);
    }
  } finally {
    console.log = originalLog;
    await harness?.stop();
  }
});
