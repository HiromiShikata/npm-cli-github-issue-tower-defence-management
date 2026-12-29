import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const videoUrl = 'https://github.com/user-attachments/assets/body-video';
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');
let harness: ConsoleE2eHarness;

test.beforeAll(async () => {
  harness = await startConsoleE2eHarness({ itemBody: videoUrl });
});

test.afterAll(async () => {
  await harness?.stop();
});

test('renders a bare video attachment from the item body through the media proxy', async ({
  page,
}) => {
  await page.route('**/api/attachment-kind**', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ kind: 'video' }),
    });
  });
  await page.route('**/api/media**', (route) =>
    route.fulfill({ path: fixture, contentType: 'video/webm' }),
  );
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page
    .locator('.console-item-row', {
      hasText: 'Resolve the shared GitHub token rate-limit exhaustion blocker',
    })
    .click();
  await expect(
    page.getByRole('button', { name: /^▸ Description$/ }),
  ).toBeVisible();
  await page.locator('.console-panel', { hasText: 'Description' }).click();
  const body = page.locator('.console-detail-body');
  const video = body.locator('video');
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute('src', /^\/api\/media\?/);
});
