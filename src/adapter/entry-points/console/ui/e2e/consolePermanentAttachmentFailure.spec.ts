import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const PERMANENT_FILE_NAME = 'oversized-image.png';
const PERMANENT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';
const TRANSIENT_FILE_NAME = 'rate-limited-note.txt';
const TRANSIENT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const BACKOFF_STEP_MS = 60_000;
const BACKOFF_STEPS = 12;

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const uploadCountOf = (harness: ConsoleE2eHarness, fileName: string): number =>
  harness.uploadAttachmentCalls.filter((call) => call.fileName === fileName)
    .length;

const createTaskWithFiles = async (
  page: Page,
  title: string,
  fileNames: { name: string; mimeType: string }[],
): Promise<void> => {
  await page.getByRole('button', { name: 'Create new task' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create new task' });
  await dialog.getByLabel('Title').fill(title);
  await dialog.locator('input[type="file"]').setInputFiles(
    fileNames.map((file) => ({
      name: file.name,
      mimeType: file.mimeType,
      buffer: Buffer.from(`content of ${file.name}`),
    })),
  );
  await dialog.getByRole('button', { name: 'Create' }).click();
};

const advancePastAutoRetryBackoff = async (page: Page): Promise<void> => {
  for (let step = 0; step < BACKOFF_STEPS; step += 1) {
    await page.clock.runFor(BACKOFF_STEP_MS);
  }
};

test('tells the owner to attach a permanently failed file again and never uploads it a second time', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    uploadAttachmentFailures: [
      {
        fileName: PERMANENT_FILE_NAME,
        error: PERMANENT_REASON,
        permanent: true,
      },
    ],
  });

  try {
    await page.clock.install();
    await page.goto(harness.appRootUrl);
    await createTaskWithFiles(page, 'Task with an oversized image', [
      { name: PERMANENT_FILE_NAME, mimeType: 'image/png' },
    ]);

    const notice = page.getByText(
      new RegExp(
        `could not be attached and will not be retried; attach them again to the task: ${escapeRegExp(PERMANENT_FILE_NAME)} \\(${escapeRegExp(PERMANENT_REASON)}\\)`,
      ),
    );
    await expect(notice.first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/retried automatically/)).toHaveCount(0);

    await advancePastAutoRetryBackoff(page);

    await expect(notice.first()).toBeVisible();
    await expect(page.getByText(/retried automatically/)).toHaveCount(0);
    expect(uploadCountOf(harness, PERMANENT_FILE_NAME)).toBe(1);
    expect(
      harness.createIssueCalls.filter(
        (call) => call.title === 'Task with an oversized image',
      ),
    ).toHaveLength(1);
  } finally {
    await harness.stop();
  }
});

test('states only the permanent failure of a task with a permanent and a transient failure and retries only the transient file', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    uploadAttachmentFailures: [
      {
        fileName: PERMANENT_FILE_NAME,
        error: PERMANENT_REASON,
        permanent: true,
      },
      {
        fileName: TRANSIENT_FILE_NAME,
        error: TRANSIENT_REASON,
        permanent: false,
      },
    ],
  });

  try {
    await page.clock.install();
    await page.goto(harness.appRootUrl);
    await createTaskWithFiles(page, 'Task with two failing files', [
      { name: PERMANENT_FILE_NAME, mimeType: 'image/png' },
      { name: TRANSIENT_FILE_NAME, mimeType: 'text/plain' },
    ]);

    await expect(
      page
        .getByText(
          new RegExp(
            `could not be attached and will not be retried; attach them again to the task: ${escapeRegExp(PERMANENT_FILE_NAME)} \\(${escapeRegExp(PERMANENT_REASON)}\\)`,
          ),
        )
        .first(),
    ).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/retried automatically/)).toHaveCount(0);
    await expect(
      page.getByText(new RegExp(escapeRegExp(TRANSIENT_FILE_NAME))),
    ).toHaveCount(0);

    await expect
      .poll(
        async () => {
          await page.clock.runFor(BACKOFF_STEP_MS);
          return uploadCountOf(harness, TRANSIENT_FILE_NAME);
        },
        { timeout: 30_000, intervals: [500] },
      )
      .toBeGreaterThanOrEqual(2);

    await expect(page.getByText(/retried automatically/)).toHaveCount(0);
    expect(uploadCountOf(harness, PERMANENT_FILE_NAME)).toBe(1);
    expect(
      harness.createIssueCalls.filter(
        (call) => call.title === 'Task with two failing files',
      ),
    ).toHaveLength(1);
  } finally {
    await harness.stop();
  }
});
