import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startConsoleDevEnvironment } from '../../devEnvironment/serveConsoleDevEnvironment';

const dataDirectory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'console-dev-e2e-'),
);
const uiDistDirectory = path.resolve(__dirname, '..', '..', 'ui-dist');
let environment: Awaited<ReturnType<typeof startConsoleDevEnvironment>>;

test.beforeAll(async () => {
  environment = await startConsoleDevEnvironment({
    port: 0,
    uiDistDir: uiDistDirectory,
    dataDir: dataDirectory,
    accessToken: 'console-dev-token',
  });
});

test.afterAll(async () => {
  await environment.stop();
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

test('creates and displays a task on the console development board', async ({
  page,
}) => {
  const title = `dev-environment check ${new Date().toISOString()}`;

  await page.goto(environment.url);
  await page.getByRole('button', { name: 'Create new task' }).click();
  const dialog = page.locator('.console-task-create-dialog');
  await dialog.locator('.console-task-create-dialog-input').fill(title);
  await dialog.getByRole('button', { name: 'Create' }).click();
  await page.locator('.console-tab', { hasText: 'Awaiting Workspace' }).click();
  await expect(page.locator('.console-item-row')).toContainText(title);
});
