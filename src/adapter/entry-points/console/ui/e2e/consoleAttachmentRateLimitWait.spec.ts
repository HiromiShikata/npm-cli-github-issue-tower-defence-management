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

test('accepts a rate-limited attachment and retries it only after the reported wait', async ({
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
    await page.clock.runFor(10_000);
    await expect(page.locator('.console-error-toast')).toHaveCount(0);
    await expect(
      page.getByRole('alert').filter({ hasText: RATE_LIMIT_REASON }),
    ).toHaveCount(0);

    expect(uploadCountOf(harness)).toBe(1);
    await expect(page.locator('.console-error-toast')).toHaveCount(0);

    await harness.runAttachmentRetryPass(0);
    expect(uploadCountOf(harness)).toBe(1);
    const offsetUntilRetry = retryNotBeforeEpochMs - Date.now() - 1_000;
    await harness.runAttachmentRetryPass(offsetUntilRetry);
    expect(uploadCountOf(harness)).toBe(1);
    await harness.runAttachmentRetryPass(1_001);
    expect(uploadCountOf(harness)).toBe(2);

    await expect(page.locator('.console-error-toast')).toHaveCount(0);
    expect(
      harness.createIssueCalls.filter((call) => call.title === TASK_TITLE),
    ).toHaveLength(1);
    expect(JSON.stringify(harness.attachmentRetryWriteBodies)).toContain(
      `[${FILE_NAME}](https://example.com/${FILE_NAME})`,
    );
  } finally {
    await harness.stop();
  }
});
