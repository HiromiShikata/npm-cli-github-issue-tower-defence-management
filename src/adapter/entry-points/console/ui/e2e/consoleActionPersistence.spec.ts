import { expect, type Page, test } from '@playwright/test';
import { writeConsoleTimerSettings } from '../../consoleProjectTimerStore';
import {
  CONSOLE_E2E_SECOND_PJCODE,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';

const readPersistedSubmits = (page: Page): Promise<unknown[]> =>
  page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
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
            resolve(request.result);
          };
          request.onerror = () => reject(request.error);
        };
      }),
  );

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(page, ITEM_TITLE).click();
};

const openFixtureItemAfterTimerLanding = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await expect(page.locator('.console-composer-input')).toBeVisible();
  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(page, ITEM_TITLE).click();
};

const openFixtureItemWithClock = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await page.clock.install({ time: Date.now() });
  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(page, ITEM_TITLE).click();
};

const pressComment = async (page: Page, body: string): Promise<void> => {
  await page.locator('.console-composer-input').fill(body);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
};

const pressCommentAndAwaitingWorkspace = async (page: Page): Promise<void> => {
  await page.locator('.console-composer-input').fill('persistent handoff');
  await page
    .getByRole('button', {
      name: 'Comment & Awaiting Workspace',
      exact: true,
    })
    .click();
};

test.describe('console action persistence acceptance scenarios', () => {
  let harness: ConsoleE2eHarness;

  test.beforeEach(async () => {
    harness = await startConsoleE2eHarness();
  });

  test.afterEach(async () => {
    await harness.stop();
  });

  test('timer mode persists Comment & Awaiting Workspace before reload and posts exactly once', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'tdpm-timer-settings',
        JSON.stringify({
          timerMode: true,
          projectMinutes: { acme: 30, beta: 30 },
        }),
      );
    });
    await openFixtureItemAfterTimerLanding(page, harness);
    await pressCommentAndAwaitingWorkspace(page);

    await expect.poll(() => readPersistedSubmits(page)).toHaveLength(1);
    const persisted = await readPersistedSubmits(page);
    expect(persisted).not.toBeNull();
    expect(persisted).toEqual([
      expect.objectContaining({ id: expect.any(String) }),
    ]);

    await page.reload();
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(1);
  });

  test('page hidden during the grace sends the action once', async ({
    page,
  }) => {
    await openFixtureItem(page, harness);
    await pressCommentAndAwaitingWorkspace(page);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(1);
  });

  test('project switch during the grace does not duplicate the action', async ({
    page,
  }) => {
    await openFixtureItemWithClock(page, harness);
    await pressCommentAndAwaitingWorkspace(page);
    await page.locator('.console-tab-pjname button').click();
    await page
      .locator('.console-tab-pjname-option', { hasText: 'beta' })
      .click();

    await page.clock.fastForward(5100);
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(1);
  });

  test('manual project switch keeps the undo toast and Undo cancels without a write', async ({
    page,
  }) => {
    await openFixtureItem(page, harness);
    await pressCommentAndAwaitingWorkspace(page);
    await page.locator('.console-tab-pjname button').click();
    await page
      .locator('.console-tab-pjname-option', {
        hasText: CONSOLE_E2E_SECOND_PJCODE,
      })
      .click();

    await expect(
      page.locator('.console-action-toast-stack-entry'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(0);
    await expect.poll(() => readPersistedSubmits(page)).toEqual([]);
    await expect(page.url()).toContain('/projects/beta');
  });

  test('undo toast stays visible with its countdown, and Undo cancels with no write, after a timer-mode automatic project switch', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'tdpm-timer-settings',
        JSON.stringify({
          timerMode: true,
          projectMinutes: { acme: 1, beta: 30 },
        }),
      );
    });
    await page.addInitScript(() => {
      sessionStorage.setItem(
        'consoleProjectTimerStart',
        JSON.stringify({
          pjcode: 'acme',
          startedAtMs: Date.now() - 61 * 60 * 1000,
        }),
      );
    });
    writeConsoleTimerSettings(harness.consoleDataOutputDir, {
      timerMode: true,
      projectMinutes: { acme: 1, beta: 30 },
    });
    await openFixtureItemWithClock(page, harness);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await pressCommentAndAwaitingWorkspace(page);

    await expect(page).toHaveURL(/\/projects\/beta(?:\/|$)/);
    const toast = page.locator('.console-action-toast-stack-entry');
    const countdown = page.locator('.console-undo-toast-countdown');
    await expect(toast).toBeVisible();
    await page.clock.runFor(100);
    await expect(countdown).toHaveText('5s');
    await page.clock.fastForward(2500);
    await expect(toast).toBeVisible();
    await expect(countdown).toHaveText('3s');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(0);
    await expect.poll(() => readPersistedSubmits(page)).toEqual([]);
  });

  test('action delivered exactly once only after the grace elapses, not at the moment of a timer-mode automatic project switch', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'tdpm-timer-settings',
        JSON.stringify({
          timerMode: true,
          projectMinutes: { acme: 1, beta: 30 },
        }),
      );
    });
    await page.addInitScript(() => {
      sessionStorage.setItem(
        'consoleProjectTimerStart',
        JSON.stringify({
          pjcode: 'acme',
          startedAtMs: Date.now() - 61 * 60 * 1000,
        }),
      );
    });
    writeConsoleTimerSettings(harness.consoleDataOutputDir, {
      timerMode: true,
      projectMinutes: { acme: 1, beta: 30 },
    });
    await openFixtureItemWithClock(page, harness);
    await pressCommentAndAwaitingWorkspace(page);

    await expect(page).toHaveURL(/\/projects\/beta(?:\/|$)/);
    await page.clock.fastForward(2500);
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(0);
    await page.clock.fastForward(2600);
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(1);
  });

  test('manual project switch delivers exactly once only after the grace elapses', async ({
    page,
  }) => {
    await openFixtureItemWithClock(page, harness);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await pressCommentAndAwaitingWorkspace(page);
    await page.locator('.console-tab-pjname button').click();
    await page
      .locator('.console-tab-pjname-option', {
        hasText: CONSOLE_E2E_SECOND_PJCODE,
      })
      .click();

    await expect(page).toHaveURL(/\/projects\/beta(?:\/|$)/);
    const toast = page.locator('.console-action-toast-stack-entry');
    const countdown = page.locator('.console-undo-toast-countdown');
    await expect(toast).toBeVisible();
    await page.clock.runFor(100);
    await expect(countdown).toHaveText('5s');
    await page.clock.fastForward(2500);
    await expect(toast).toBeVisible();
    await expect(countdown).toHaveText('3s');
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(0);
    await page.clock.fastForward(2600);
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(1);
  });

  test('Undo removes the persisted action and posts nothing', async ({
    page,
  }) => {
    await openFixtureItem(page, harness);
    await pressCommentAndAwaitingWorkspace(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();

    await expect
      .poll(
        () =>
          harness.commentCalls.filter((c) =>
            c.body.startsWith('persistent handoff'),
          ).length,
      )
      .toBe(0);
    await expect.poll(() => readPersistedSubmits(page)).toEqual([]);
  });
  test('two actions pressed offline are kept in the bar across a reload and sent once each in press order when back online', async ({
    page,
    context,
  }) => {
    await openFixtureItem(page, harness);
    await context.setOffline(true);

    await pressComment(page, 'first handoff');
    await pressComment(page, 'second handoff');

    const bar = page.locator('.console-offline-bar[data-state="offline"]');
    await expect(bar).toContainText('2 queued');

    await page.reload();
    await expect(
      page.locator('.console-offline-bar[data-state="offline"]'),
    ).toContainText('2 queued');
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      0,
    );
    await expect(
      page.getByRole('button', { name: 'Retry', exact: true }),
    ).toHaveCount(0);

    await context.setOffline(false);
    await expect
      .poll(
        () =>
          harness.commentCalls
            .map((c) => c.body)
            .filter(
              (body) =>
                body.startsWith('first handoff') ||
                body.startsWith('second handoff'),
            )
            .map((body) =>
              body.startsWith('first handoff')
                ? 'first handoff'
                : 'second handoff',
            ),
        { timeout: 15000 },
      )
      .toEqual(['first handoff', 'second handoff']);
    await expect(page.locator('.console-offline-bar')).toHaveCount(0);
  });
});
