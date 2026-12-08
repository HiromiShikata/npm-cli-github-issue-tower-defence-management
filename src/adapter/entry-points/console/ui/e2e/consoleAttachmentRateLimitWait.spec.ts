import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const FILE_NAME = 'rate-limited-note.txt';
const RATE_LIMIT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const TASK_TITLE = 'Task whose attachment is rate limited';
const ONE_MINUTE_MS = 60_000;
const RETRY_WAIT_MS = 10 * ONE_MINUTE_MS;

const uploadCountOf = (harness: ConsoleE2eHarness): number =>
  harness.uploadAttachmentCalls.filter((call) => call.fileName === FILE_NAME)
    .length;

const createTaskWithFile = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Create new task' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create new task' });
  await dialog.getByLabel('Title').fill(TASK_TITLE);
  await dialog.locator('input[type="file"]').setInputFiles([
    {
      name: FILE_NAME,
      mimeType: 'text/plain',
      buffer: Buffer.from(`content of ${FILE_NAME}`),
    },
  ]);
  await dialog.getByRole('button', { name: 'Create' }).click();
};

const simulateReturningToThePage = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
  });
};

test('lists a rate-limited attachment as not sent without an error toast and sends it again only after the reported wait', async ({
  page,
}) => {
  const retryNotBeforeEpochMs = Date.now() + RETRY_WAIT_MS;
  const harness = await startConsoleE2eHarness({
    uploadAttachmentFailures: [
      {
        fileName: FILE_NAME,
        error: RATE_LIMIT_REASON,
        permanent: false,
        rateLimited: true,
        retryNotBeforeEpochMs,
      },
    ],
  });

  try {
    await page.clock.install();
    await page.goto(harness.appRootUrl);
    await createTaskWithFile(page);

    await expect
      .poll(() => uploadCountOf(harness), { timeout: 20_000 })
      .toBe(1);
    const notSentBar = page.locator(
      '.console-offline-bar[data-state="failed"]',
    );
    await expect(notSentBar).toContainText('1 not sent', { timeout: 20_000 });

    await page.clock.runFor(10_000);
    await expect(page.locator('.console-error-toast')).toHaveCount(0);
    await expect(
      page.getByRole('alert').filter({ hasText: RATE_LIMIT_REASON }),
    ).toHaveCount(0);

    await simulateReturningToThePage(page);
    await page.clock.runFor(4 * ONE_MINUTE_MS);
    await simulateReturningToThePage(page);
    await page.clock.runFor(4 * ONE_MINUTE_MS);
    await simulateReturningToThePage(page);

    expect(uploadCountOf(harness)).toBe(1);
    await expect(notSentBar).toContainText('1 not sent');
    await expect(page.locator('.console-error-toast')).toHaveCount(0);

    await expect
      .poll(
        async () => {
          await page.clock.runFor(ONE_MINUTE_MS);
          return uploadCountOf(harness);
        },
        { timeout: 30_000, intervals: [500] },
      )
      .toBeGreaterThanOrEqual(2);

    await expect(page.locator('.console-error-toast')).toHaveCount(0);
    expect(
      harness.createIssueCalls.filter((call) => call.title === TASK_TITLE),
    ).toHaveLength(1);
  } finally {
    await harness.stop();
  }
});
