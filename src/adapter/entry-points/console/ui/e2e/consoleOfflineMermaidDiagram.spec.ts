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
    await expandDescriptionOnceSettled(page);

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

const TWO_DIAGRAMS_BODY = [
  '```mermaid',
  'graph TD;',
  '  A-->B;',
  '```',
  '',
  'Second diagram',
  '',
  '```mermaid',
  'graph LR;',
  '  C-->D;',
  '```',
].join('\n');

const expectBothDiagramsRendered = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  const frames = page.locator('iframe[title="Mermaid diagram"]');
  await expect(frames).toHaveCount(2);
  for (const index of [0, 1]) {
    await expect(
      page
        .frameLocator('iframe[title="Mermaid diagram"]')
        .nth(index)
        .locator('svg'),
    ).toBeVisible();
  }
};

const disableHttpCache = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  const session = await page.context().newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
};

const expandDescriptionOnceSettled = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await expect(
    page.getByRole('button', { name: /^▸ Description$/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Description' }).click();
};

const openDetailWithDiagrams = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await page.getByRole('button', { name: 'Description' }).click();
};

test('renders every diagram of an item detail after an offline reload', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({ itemBody: TWO_DIAGRAMS_BODY });
  try {
    await page.goto(harness.appRootUrl);
    await openDetailWithDiagrams(page);
    await expectBothDiagramsRendered(page);

    await context.setOffline(true);
    await page.reload();
    await expandDescriptionOnceSettled(page);

    await expectBothDiagramsRendered(page);
    await expect(
      page.getByText('Rendering diagram...', { exact: false }),
    ).toHaveCount(0);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('renders every diagram after leaving the item detail and coming back offline without a reload', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({ itemBody: TWO_DIAGRAMS_BODY });
  try {
    await page.goto(harness.appRootUrl);
    await openDetailWithDiagrams(page);
    await expectBothDiagramsRendered(page);

    await context.setOffline(true);
    await page.locator('.console-tab', { hasText: 'Todo by human' }).click();
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
    const description = page.getByRole('button', { name: 'Description' });
    if ((await description.getAttribute('aria-expanded')) !== 'true') {
      await description.click();
    }

    await expectBothDiagramsRendered(page);
    await expect(
      page.getByText('Rendering diagram...', { exact: false }),
    ).toHaveCount(0);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('renders every diagram of an item detail after an offline reload when the browser keeps no HTTP cache', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({ itemBody: TWO_DIAGRAMS_BODY });
  try {
    await disableHttpCache(page);
    await page.goto(harness.appRootUrl);
    await openDetailWithDiagrams(page);
    await expectBothDiagramsRendered(page);

    await context.setOffline(true);
    await page.reload();
    await expandDescriptionOnceSettled(page);

    await expectBothDiagramsRendered(page);
    await expect(
      page.getByText('Rendering diagram...', { exact: false }),
    ).toHaveCount(0);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('renders every diagram after leaving the item detail and coming back offline without a reload when the browser keeps no HTTP cache', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({ itemBody: TWO_DIAGRAMS_BODY });
  try {
    await disableHttpCache(page);
    await page.goto(harness.appRootUrl);
    await openDetailWithDiagrams(page);
    await expectBothDiagramsRendered(page);

    await context.setOffline(true);
    await page.locator('.console-tab', { hasText: 'Todo by human' }).click();
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
    const description = page.getByRole('button', { name: 'Description' });
    if ((await description.getAttribute('aria-expanded')) !== 'true') {
      await description.click();
    }

    await expectBothDiagramsRendered(page);
    await expect(
      page.getByText('Rendering diagram...', { exact: false }),
    ).toHaveCount(0);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

for (const offline of [false, true]) {
  test(`opens the enlarged Mermaid diagram of a comment with an SVG ${offline ? 'offline' : 'online'}`, async ({
    page,
    context,
  }) => {
    const harness = await startConsoleE2eHarness({ commentBody: MERMAID_BODY });
    try {
      await page.goto(harness.appRootUrl);
      await page
        .locator('.console-tab', { hasText: 'Workflow Blocker' })
        .click();
      await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
      await expect(
        page
          .frameLocator('iframe[title="Mermaid diagram"]')
          .first()
          .locator('svg'),
      ).toBeVisible();

      if (offline) {
        await context.setOffline(true);
        await page.reload();
      }
      await page.getByRole('button', { name: 'Enlarge diagram' }).click();

      const dialog = page.getByRole('dialog', { name: 'Enlarged diagram' });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.frameLocator('iframe[title="Mermaid diagram"]').locator('svg'),
      ).toBeVisible();
      await expect(dialog.locator('iframe')).toHaveAttribute(
        'sandbox',
        'allow-scripts',
      );
    } finally {
      await context.setOffline(false);
      await harness.stop();
    }
  });

  test(`shows the whole enlarged Mermaid diagram without clipping ${offline ? 'offline' : 'online'}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const harness = await startConsoleE2eHarness({ commentBody: MERMAID_BODY });
    try {
      await page.goto(harness.appRootUrl);
      await page
        .locator('.console-tab', { hasText: 'Workflow Blocker' })
        .click();
      await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
      await expect(
        page
          .frameLocator('iframe[title="Mermaid diagram"]')
          .first()
          .locator('svg'),
      ).toBeVisible();

      if (offline) {
        await context.setOffline(true);
        await page.reload();
      }
      await page.getByRole('button', { name: 'Enlarge diagram' }).click();

      const dialog = page.getByRole('dialog', { name: 'Enlarged diagram' });
      const dialogSvg = dialog
        .frameLocator('iframe[title="Mermaid diagram"]')
        .locator('svg');
      await expect(dialogSvg).toBeVisible();
      const svgBox = await dialogSvg.boundingBox();
      const iframeBox = await dialog.locator('iframe').boundingBox();
      expect(svgBox).not.toBeNull();
      expect(iframeBox).not.toBeNull();
      expect(Number(svgBox?.y) + Number(svgBox?.height)).toBeLessThanOrEqual(
        Number(iframeBox?.y) + Number(iframeBox?.height),
      );
    } finally {
      await context.setOffline(false);
      await harness.stop();
    }
  });

  test(`keeps the enlarged Mermaid diagram visible under CPU throttling ${offline ? 'offline' : 'online'}`, async ({
    page,
    context,
  }) => {
    const harness = await startConsoleE2eHarness({ commentBody: MERMAID_BODY });
    const session = await context.newCDPSession(page);
    try {
      await disableHttpCache(page);
      await page.goto(harness.appRootUrl);
      await page
        .locator('.console-tab', { hasText: 'Workflow Blocker' })
        .click();
      await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
      await expect(
        page
          .frameLocator('iframe[title="Mermaid diagram"]')
          .first()
          .locator('svg'),
      ).toBeVisible();

      if (offline) {
        await context.setOffline(true);
        await page.reload();
        await expect(
          page
            .frameLocator('iframe[title="Mermaid diagram"]')
            .first()
            .locator('svg'),
        ).toBeVisible();
      }
      await expect(
        page.getByRole('button', { name: 'Enlarge diagram' }),
      ).toBeVisible();
      await session.send('Emulation.setCPUThrottlingRate', { rate: 8 });
      await page
        .getByRole('button', { name: 'Enlarge diagram' })
        .dispatchEvent('click');

      const dialog = page.getByRole('dialog', { name: 'Enlarged diagram' });
      await expect(
        dialog.frameLocator('iframe[title="Mermaid diagram"]').locator('svg'),
      ).toBeVisible();
    } finally {
      await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await context.setOffline(false);
      await harness.stop();
    }
  });
}
