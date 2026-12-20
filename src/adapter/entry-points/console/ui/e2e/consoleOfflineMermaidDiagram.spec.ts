import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const MERMAID_BODY = ['```mermaid', 'graph TD;', '  A-->B;', '```'].join('\n');

test('renders a Mermaid diagram after reopening an item detail offline', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({ itemBody: MERMAID_BODY });
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
    await page.getByRole('button', { name: 'Description' }).click();

    const diagram = page.frameLocator('iframe[title="Mermaid diagram"]');
    await expect(diagram.locator('svg')).toBeVisible();

    await context.setOffline(true);
    await page.reload();
    await page.getByRole('button', { name: 'Description' }).click();

    await expect(diagram.locator('svg')).toBeVisible();
    const diagramBox = await diagram.locator('svg').boundingBox();
    expect(diagramBox?.width ?? Number.POSITIVE_INFINITY).toBeLessThan(400);
    await expect(
      page.getByText('Mermaid render error', { exact: false }),
    ).toHaveCount(0);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});
