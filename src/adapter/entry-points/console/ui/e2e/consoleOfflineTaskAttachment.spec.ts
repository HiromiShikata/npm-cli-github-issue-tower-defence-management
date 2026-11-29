import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const TASK_TITLE = 'Offline task with an attachment';
const FILE_NAME = 'offline-attachment.txt';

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

test('a task created offline with an attachment is created with it exactly once after a reload and reconnect', async ({
  page,
  context,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await waitForServiceWorkerControl(page);
    await page.getByRole('button', { name: 'Create new task' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create new task' });
    await dialog.getByLabel('Title').fill(TASK_TITLE);
    await dialog.locator('input[type="file"]').setInputFiles({
      name: FILE_NAME,
      mimeType: 'text/plain',
      buffer: Buffer.from('offline attachment content'),
    });

    await context.setOffline(true);
    await dialog.getByRole('button', { name: 'Create' }).click();

    const bar = page.locator('.console-offline-bar');
    await expect(bar).toContainText('1 queued', { timeout: 15000 });

    await page.reload();
    await expect(page.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );

    await context.setOffline(false);

    await expect
      .poll(
        () =>
          harness.createIssueCalls.filter((call) => call.title === TASK_TITLE)
            .length,
        { timeout: 20000 },
      )
      .toBe(1);
    await expect
      .poll(
        () =>
          harness.uploadAttachmentCalls.filter(
            (call) => call.fileName === FILE_NAME,
          ).length,
        { timeout: 20000 },
      )
      .toBe(1);
    await expect(page.locator('.console-offline-bar')).toHaveCount(0, {
      timeout: 20000,
    });
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});
