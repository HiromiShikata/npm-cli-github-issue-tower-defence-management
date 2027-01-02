import { expect, type Page, test } from '@playwright/test';
import { writeConsoleTimerSettings } from '../../consoleProjectTimerStore';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ACME_ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const BETA_AWAITING_OWNER_ITEM_TITLE = 'Review the release notes generator';

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

test.describe('console timer-mode landing tab', () => {
  let harness: ConsoleE2eHarness;
  let holdLateListRequest: Promise<void>;
  let releaseHeldListRequest: () => void;
  let lateListRequestArrived: Promise<void>;
  let signalLateListRequestArrived: () => void;
  let lateListPoll: Promise<number> = Promise.resolve(200);

  test.beforeEach(async () => {
    harness = await startConsoleE2eHarness({
      secondProjectAwaitingOwnerItemTitle: BETA_AWAITING_OWNER_ITEM_TITLE,
    });
    holdLateListRequest = new Promise<void>((resolve) => {
      releaseHeldListRequest = resolve;
    });
    lateListRequestArrived = new Promise<void>((resolve) => {
      signalLateListRequestArrived = resolve;
    });
    lateListPoll = Promise.resolve(200);
  });

  test.afterEach(async ({ page }) => {
    releaseHeldListRequest();
    await page.unrouteAll({ behavior: 'wait' });
    await harness.stop();
    expect(await lateListPoll).toBe(200);
  });

  test('a timer-mode automatic switch to a project with only Awaiting Owner items opens its Awaiting Owner tab and the first item detail even while its Todo by human list cannot be fetched', async ({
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
    await page.route('**/projects/beta/lists*', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        tabs?: Record<string, unknown>;
      };
      Reflect.deleteProperty(Object(body.tabs), 'todo-by-human');
      await route.fulfill({ response, json: body });
    });
    await page.goto(harness.appRootUrl);
    await page.clock.install({ time: Date.now() });
    await tabByLabel(page, 'Workflow Blocker').click();
    await itemRowByText(page, ACME_ITEM_TITLE).click();
    await page.locator('.console-composer-input').fill('timer landing');
    await page
      .getByRole('button', {
        name: 'Comment & Awaiting Workspace',
        exact: true,
      })
      .click();

    await expect(page).toHaveURL(/\/projects\/beta\/prs(?:#|$)/);
    await expect(tabByLabel(page, 'Awaiting Owner')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page).toHaveURL(/#item\/PVTI_lADOABCD1234zgSECOND0001$/);
    await expect(page.locator('.console-detail-title')).toContainText(
      BETA_AWAITING_OWNER_ITEM_TITLE,
    );
    await page.route('**/projects/beta/lists?since=0', async (route) => {
      signalLateListRequestArrived();
      await holdLateListRequest;
      const response = await route.fetch();
      await route.fulfill({ response });
    });
    lateListPoll = page.evaluate(() =>
      fetch('/projects/beta/lists?since=0').then((response) => response.status),
    );
    await lateListRequestArrived;
  });
});
