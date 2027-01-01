import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const FILE_NAME = 'origin-observation.png';
const BODY_TEXT = 'Body text entered by the user.';
const RATE_LIMIT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('records create issue body and later attachment comment after a rate-limited upload', async ({
  page,
}) => {
  const retryNotBeforeEpochMs = Date.now() + 60_000;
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
    await page.getByRole('button', { name: 'Create new task' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create new task' });
    await dialog.getByLabel('Title').fill('Origin observation task');
    await dialog.getByLabel('Body').fill(BODY_TEXT);
    await dialog.locator('input[type="file"]').setInputFiles({
      name: FILE_NAME,
      mimeType: 'image/png',
      buffer: IMAGE,
    });
    await dialog.getByRole('button', { name: 'Create' }).click();
    await page.clock.runFor(5_000);
    await expect.poll(() => harness.createIssueCalls.length).toBe(1);
    await expect.poll(() => harness.uploadAttachmentCalls.length).toBe(1);
    const createdBody = harness.createIssueCalls[0]!.body;
    expect(createdBody).toMatch(
      new RegExp(`^${BODY_TEXT}\\n<!-- tdpm-create-action-id: [0-9a-f-]+ -->$`),
    );
    await harness.runAttachmentRetryPass(0);
    const offsetUntilRetry = retryNotBeforeEpochMs - Date.now() - 1_000;
    await harness.runAttachmentRetryPass(offsetUntilRetry);
    expect(harness.uploadAttachmentCalls).toHaveLength(1);
    await harness.runAttachmentRetryPass(1_001);
    await expect.poll(() => harness.uploadAttachmentCalls.length).toBe(2);
    expect(harness.attachmentRetryWriteBodies).toHaveLength(1);
    expect(JSON.stringify(harness.attachmentRetryWriteBodies[0])).toContain(
      `![${FILE_NAME}](https://example.com/${FILE_NAME})`,
    );
    expect(createdBody).not.toContain('attachment upload pending');
  } finally {
    await harness.stop();
  }
});

test('records that the issue description editor sends only its edited body text', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Todo by human' }).click();
    await page
      .locator('.console-item-row', {
        hasText:
          'Auto-advance to the next non-empty console tab when one empties',
      })
      .click();
    await expect(page.locator('.console-comment')).toBeVisible();
    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    const checkbox = page.locator(
      '.console-detail-body input[type="checkbox"][data-checkbox-index="0"]',
    );
    await expect(checkbox).toBeVisible();
    await checkbox.click();
    await expect.poll(() => harness.updateIssueBodyCalls.length).toBe(1);
    expect(harness.updateIssueBodyCalls[0]!.newBody).toContain('- [x] Alpha');
    expect(harness.updateIssueBodyCalls[0]!.newBody).not.toContain(
      'attachment upload pending',
    );
    expect(harness.uploadAttachmentCalls).toHaveLength(0);
    expect(harness.commentCalls).toHaveLength(0);
  } finally {
    await harness.stop();
  }
});
