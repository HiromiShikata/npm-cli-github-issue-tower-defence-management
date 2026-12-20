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
    await expect(
      page.locator('iframe[title="Mermaid diagram"]'),
    ).toHaveAttribute('sandbox', 'allow-scripts');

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

test('keeps the Mermaid frame ready for offline use once the console was opened online', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({ itemBody: MERMAID_BODY });
  try {
    const frameScript = page.waitForResponse((response) =>
      response.url().includes('/assets/mermaid-frame.js?v='),
    );
    await page.goto(harness.appRootUrl);
    const script = await frameScript;
    expect(script.headers()['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    const frameDocumentUrl = await page.evaluate(
      () =>
        document.querySelector<HTMLIFrameElement>(
          'iframe[title="Mermaid frame preload"]',
        )?.src ?? '',
    );
    expect(frameDocumentUrl).toContain('/mermaid-frame.html?v=');

    await context.setOffline(true);
    const rendered = await page.evaluate(
      (source) =>
        new Promise<string>((resolve) => {
          const frame = document.createElement('iframe');
          frame.setAttribute('sandbox', 'allow-scripts');
          window.addEventListener('message', (event) => {
            if (event.source === frame.contentWindow) {
              resolve(String((event.data as { type?: string }).type));
            }
          });
          frame.addEventListener('load', () =>
            frame.contentWindow?.postMessage(
              {
                type: 'render',
                requestId: 1,
                code: 'graph TD; A-->B;',
                fillWidth: false,
              },
              '*',
            ),
          );
          frame.src = source;
          document.body.appendChild(frame);
        }),
      frameDocumentUrl,
    );
    expect(rendered).toBe('size');
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});
