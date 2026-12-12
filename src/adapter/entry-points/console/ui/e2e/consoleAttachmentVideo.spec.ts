import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const videoUrl = 'https://github.com/user-attachments/assets/video-attachment';
const imageUrl = 'https://github.com/user-attachments/assets/image-attachment';
const sentenceUrl =
  'https://github.com/user-attachments/assets/inline-attachment';
const itemUrl =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/911';
const commentBody = `${videoUrl}\n\n${imageUrl}\n\nSee ${sentenceUrl}`;
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');
let harness: ConsoleE2eHarness;

test.beforeAll(async () => {
  harness = await startConsoleE2eHarness({
    getIssueOrPullRequestComments: async () => [
      {
        id: 1,
        author: 'HiromiShikata',
        body: commentBody,
        createdAt: new Date('2026-09-06T12:00:00.000Z'),
      },
    ],
  });
});

test.afterAll(async () => {
  await harness?.stop();
});

const openComment = async (page: Page): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page
    .locator('.console-item-row', {
      hasText: 'Resolve the shared GitHub token rate-limit exhaustion blocker',
    })
    .click();
  await page.locator('.console-comment').click();
  await expect(page.locator('.console-comment-body-expanded')).toBeVisible();
};

test('renders bare video attachments through the media proxy without regressing links', async ({
  page,
}) => {
  await page.route('**/api/attachment-kind**', async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        kind: url.searchParams.get('url') === videoUrl ? 'video' : 'image',
      }),
    });
  });
  await page.route('**/api/media**', (route) =>
    route.fulfill({ path: fixture, contentType: 'video/webm' }),
  );
  await openComment(page);
  const body = page.locator('.console-comment-body-expanded');
  const video = body.locator('video');
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute('src', new RegExp('^/api/media\\?'));
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.readyState),
    )
    .toBeGreaterThanOrEqual(1);
  await expect(body.locator(`a[href="${imageUrl}"]`)).toHaveCount(1);
  await expect(body.locator(`a[href="${sentenceUrl}"]`)).toHaveCount(1);
});
