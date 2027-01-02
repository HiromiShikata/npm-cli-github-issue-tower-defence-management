import { expect, type Page, test } from '@playwright/test';
import { writeConsoleTimerSettings } from '../../consoleProjectTimerStore';
import {
  CONSOLE_E2E_PJCODE,
  CONSOLE_E2E_SECOND_PJCODE,
  CONSOLE_E2E_TOKEN,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const minutesWithDisplayedProjectAtZero = {
  [CONSOLE_E2E_PJCODE]: 0,
  [CONSOLE_E2E_SECOND_PJCODE]: 30,
};

const routeActionableCountsToTheSecondProject = async (page: Page) => {
  await page.route('**/api/projects', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json',
      body: JSON.stringify({
        ...(await response.json()),
        actionableCounts: {
          todoByHumanCounts: {
            [CONSOLE_E2E_PJCODE]: 0,
            [CONSOLE_E2E_SECOND_PJCODE]: 1,
          },
          awaitingOwnerCounts: {
            [CONSOLE_E2E_PJCODE]: 0,
            [CONSOLE_E2E_SECOND_PJCODE]: 0,
          },
        },
      }),
    });
  });
};

test.describe('console timer mode turn-on', () => {
  let harness: ConsoleE2eHarness;

  test.beforeEach(async () => {
    harness = await startConsoleE2eHarness();
  });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
    await harness.stop();
  });

  test('turning timer mode on in the settings dialog keeps the displayed project even when its minutes are 0', async ({
    page,
  }) => {
    await routeActionableCountsToTheSecondProject(page);
    await page.goto(
      `${harness.baseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs?k=${CONSOLE_E2E_TOKEN}`,
    );
    await expect(page.locator('.console-tab-pjname-button')).toContainText(
      CONSOLE_E2E_PJCODE,
    );

    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Timer' });
    await dialog.locator(`#timer-minutes-${CONSOLE_E2E_PJCODE}`).fill('0');
    await dialog.getByLabel('Timer Mode').click();
    await dialog.getByRole('button', { name: 'Save and Close' }).click();

    await page.waitForTimeout(2_500);
    await expect(page.locator('.console-tab-pjname-button')).toContainText(
      CONSOLE_E2E_PJCODE,
    );
    expect(page.url()).toContain(`/projects/${CONSOLE_E2E_PJCODE}/prs`);
  });

  test('timer mode turned on by the server-side time-tracking sync keeps the displayed project even when its minutes become 0', async ({
    page,
  }) => {
    writeConsoleTimerSettings(harness.consoleDataOutputDir, {
      timerMode: false,
      projectMinutes: {
        [CONSOLE_E2E_PJCODE]: 30,
        [CONSOLE_E2E_SECOND_PJCODE]: 30,
      },
    });
    await page.clock.install({ time: Date.now() });
    await routeActionableCountsToTheSecondProject(page);
    await page.goto(
      `${harness.baseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs?k=${CONSOLE_E2E_TOKEN}`,
    );
    await expect(page.locator('.console-tab-pjname-button')).toContainText(
      CONSOLE_E2E_PJCODE,
    );

    writeConsoleTimerSettings(harness.consoleDataOutputDir, {
      timerMode: true,
      projectMinutes: minutesWithDisplayedProjectAtZero,
    });
    await page.clock.runFor(16_000);
    await expect(
      page.locator('.console-timer-settings-button--active'),
    ).toBeVisible();

    await page.waitForTimeout(1_500);
    await expect(page.locator('.console-tab-pjname-button')).toContainText(
      CONSOLE_E2E_PJCODE,
    );
    expect(page.url()).toContain(`/projects/${CONSOLE_E2E_PJCODE}/prs`);
  });
});
