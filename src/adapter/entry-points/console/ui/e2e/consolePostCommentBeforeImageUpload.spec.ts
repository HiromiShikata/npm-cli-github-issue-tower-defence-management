import { expect, test, type Page } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const COMMENT_TEXT = 'Please check the image';
const FILE_NAME = 'comment-image.png';
const RATE_LIMIT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const openItem = async (page: Page, appRootUrl: string): Promise<void> => {
  await page.goto(appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

for (const viewport of [
  { width: 412, height: 915 },
  { width: 1280, height: 800 },
]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('posts one pending comment during a rate-limited image upload', async ({
      browser,
    }) => {
      const retryNotBeforeEpochMs = Date.now() + 60_000;
      let visibleComments: Array<{
        id: number;
        author: string;
        body: string;
        createdAt: Date;
      }> = [];
      const harness = await startConsoleE2eHarness({
        mediaResponse: { body: IMAGE, contentType: 'image/png' },
        uploadAttachmentFailures: [
          {
            fileName: FILE_NAME,
            error: RATE_LIMIT_REASON,
            permanent: false,
            rateLimited: true,
            retryNotBeforeEpochMs,
          },
        ],
        getIssueOrPullRequestComments: async () => visibleComments,
      });
      const context = await browser.newContext({ viewport });
      try {
        const page = await context.newPage();
        await page.clock.install();
        await openItem(page, harness.appRootUrl);
        const composer = page.locator('.console-composer-input');
        await composer.fill(COMMENT_TEXT);
        await page.getByLabel('Attach files').setInputFiles({
          name: FILE_NAME,
          mimeType: 'image/png',
          buffer: IMAGE,
        });
        await expect
          .poll(() => harness.uploadAttachmentCalls.length)
          .toBe(1);
        await page
          .getByRole('button', {
            name: 'Comment & Awaiting Workspace',
            exact: true,
          })
          .click();
        await page.clock.runFor(5_000);
        await expect.poll(() => harness.commentCalls.length).toBe(1);
        await expect
          .poll(() =>
            harness.githubWriteOrder.some((write) => write.method === 'updateStatus'),
          )
          .toBe(true);
        expect(harness.commentCalls[0]?.body).toContain(COMMENT_TEXT);
        expect(harness.commentCalls[0]?.body).toMatch(
          new RegExp(
            `\\(attachment upload pending: ${FILE_NAME}; image will be attached later; server-attachment:[0-9a-f-]+\\)`,
          ),
        );
        expect(harness.commentCalls).toHaveLength(1);
        await expect(page.locator('.console-error-toast')).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);

        const pendingBody = harness.commentCalls[0]!.body;
        visibleComments = [
          {
            id: 1,
            author: 'HiromiShikata',
            body: pendingBody,
            createdAt: new Date(0),
          },
        ];
        await page.close();
        await context.close();

        await harness.runAttachmentRetryPass(0);
        expect(harness.uploadAttachmentCalls).toHaveLength(1);
        const offsetUntilRetry = retryNotBeforeEpochMs - Date.now() - 1_000;
        await harness.runAttachmentRetryPass(offsetUntilRetry);
        expect(harness.uploadAttachmentCalls).toHaveLength(1);
        await harness.runAttachmentRetryPass(1_001);
        await expect.poll(() => harness.uploadAttachmentCalls.length).toBe(2);
        await expect
          .poll(() => harness.updateIssueCommentBodyCalls.length)
          .toBe(1);
        const attachedBody = harness.updateIssueCommentBodyCalls[0]!.newBody;
        visibleComments = [
          { ...visibleComments[0]!, body: attachedBody },
        ];
        expect(attachedBody).toContain(
          `![${FILE_NAME}](https://example.com/${FILE_NAME})`,
        );
        expect(attachedBody).not.toContain('attachment upload pending');
        expect(harness.commentCalls).toHaveLength(1);

        const reopenedContext = await browser.newContext({ viewport });
        try {
          const reopenedPage = await reopenedContext.newPage();
          await openItem(reopenedPage, harness.appRootUrl);
          const reopenedComposer = reopenedPage.locator(
            '.console-composer-input',
          );
          await reopenedComposer.fill(`${COMMENT_TEXT}\n\n${pendingBody}`);
          await reopenedPage
            .getByRole('button', { name: 'Comment', exact: true })
            .click();
          await expect.poll(() => harness.commentCalls.length).toBe(2);
          await expect(reopenedPage.locator('.console-error-toast')).toHaveCount(
            0,
          );
          await expect(reopenedPage.getByRole('alert')).toHaveCount(0);
        } finally {
          await reopenedContext.close();
        }
      } finally {
        await context.close();
        await harness.stop();
      }
    });
  });
}
