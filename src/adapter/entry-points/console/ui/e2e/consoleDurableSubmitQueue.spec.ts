import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium, devices, expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const SUBMIT_BODY = 'durable offline submit survives a browser SIGKILL';
const SESSION_COOKIE_PERSIST_WAIT_MS = 35_000;

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(
    async () => {
      const registration = await navigator.serviceWorker.ready;
      return (
        registration.active !== null &&
        navigator.serviceWorker.controller !== null
      );
    },
    { timeout: 10_000 },
  );

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

const launchProfile = (userDataDir: string) =>
  chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: devices['Desktop Chrome'].viewport,
  });

const findBrowserPid = (userDataDir: string): number | undefined => {
  const lines = execFileSync('ps', ['-eo', 'pid=,args='], {
    encoding: 'utf8',
  }).split('\n');
  const matches = lines
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.includes(`--user-data-dir=${userDataDir}`) &&
        !line.includes('--type='),
    );
  return matches.length === 0 ? undefined : Number(matches[0].split(' ')[0]);
};

const isBrowserRunning = (userDataDir: string): boolean =>
  findBrowserPid(userDataDir) !== undefined;

test('a submit pressed offline is still queued after the browser process is SIGKILLed and relaunched offline, and is sent exactly once when back online', async () => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-durable-submit-'),
  );
  try {
    const firstLaunch = await launchProfile(userDataDir);
    const firstPage = firstLaunch.pages()[0] ?? (await firstLaunch.newPage());
    await firstPage.goto(harness.appRootUrl);
    await waitForServiceWorkerControl(firstPage);
    await openFixtureItem(firstPage, harness);
    await expect(firstPage.locator('.console-composer-input')).toBeVisible();
    await new Promise((resolve) =>
      setTimeout(resolve, SESSION_COOKIE_PERSIST_WAIT_MS),
    );

    await firstLaunch.setOffline(true);
    await firstPage.locator('.console-composer-input').fill(SUBMIT_BODY);
    await firstPage
      .getByRole('button', { name: 'Comment', exact: true })
      .click();
    await expect(firstPage.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );

    const browserPid = findBrowserPid(userDataDir);
    expect(browserPid).toBeDefined();
    process.kill(browserPid as number, 'SIGKILL');
    await expect
      .poll(() => isBrowserRunning(userDataDir))
      .toBe(false);

    const secondLaunch = await launchProfile(userDataDir);
    await secondLaunch.setOffline(true);
    const secondPage = secondLaunch.pages()[0] ?? (await secondLaunch.newPage());
    await openFixtureItem(secondPage, harness);

    await expect(secondPage.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );

    await secondLaunch.setOffline(false);

    await expect
      .poll(
        () =>
          harness.commentCalls.filter((call) =>
            call.body.includes(SUBMIT_BODY),
          ).length,
      )
      .toBe(1);
    await expect(secondPage.locator('.console-offline-bar')).toHaveCount(0);
    expect(
      harness.commentCalls.filter((call) => call.body.includes(SUBMIT_BODY))
        .length,
    ).toBe(1);

    await secondLaunch.close();
  } finally {
    await harness.stop();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
