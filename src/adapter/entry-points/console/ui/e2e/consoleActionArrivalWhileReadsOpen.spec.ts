import { createHash, X509Certificate } from 'node:crypto';
import { chromium, expect, type Request, test } from '@playwright/test';
import {
  CONSOLE_E2E_TOKEN,
  startConsoleE2eHarness,
} from './consoleTestHarness';

test('sends a pressed action from a real browser while six reads are open', async () => {
  const harness = await startConsoleE2eHarness({
    https: true,
    openedItemPriorityLoad: {
      itemCount: 0,
      commentDelayMs: 0,
      bodyDelayMs: 0,
      imagesPerItem: 8,
      imageDelayMs: 30000,
      compactBody: true,
    },
  });
  const certificate = new X509Certificate(harness.certificatePem ?? '');
  const publicKey = certificate.publicKey.export({
    type: 'spki',
    format: 'der',
  });
  const spkiSha256Base64 = createHash('sha256')
    .update(publicKey)
    .digest('base64');
  const browser = await chromium.launch({
    args: [`--ignore-certificate-errors-spki-list=${spkiSha256Base64}`],
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const openReads = new Set<Request>();
    page.on('request', (request) => {
      if (request.url().includes('/api/img?')) openReads.add(request);
    });
    page.on('requestfinished', (request) => openReads.delete(request));
    page.on('requestfailed', (request) => openReads.delete(request));
    await page.addInitScript(() => {
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = new URL(
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
          window.location.href,
        );
        if (url.pathname === '/api/triage') {
          (window as Window & { __actionSentAt?: number }).__actionSentAt =
            Date.now();
        }
        return nativeFetch(input, init);
      };
    });
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page
      .locator('.console-item-row', {
        hasText:
          'Resolve the shared GitHub token rate-limit exhaustion blocker',
      })
      .click();
    await expect(
      page.locator('.console-comment-list .console-comment'),
    ).toHaveCount(1);
    await page
      .locator('.console-detail .console-panel-toggle', {
        hasText: 'Description',
      })
      .click();
    await page.getByTitle('Change agent or story').click();
    await page.evaluate(
      ({ token }) => {
        for (let index = 0; index < 6; index += 1) {
          const readUrl = encodeURIComponent(
            `https://github.com/user-attachments/assets/slow-image-${index}`,
          );
          const itemUrl = encodeURIComponent(
            'https://github.com/example-owner/example-repo/issues/1',
          );
          void fetch(`/api/img?url=${readUrl}&itemUrl=${itemUrl}`, {
            headers: { 'x-pv-token': token },
          }).catch(() => undefined);
        }
      },
      { token: CONSOLE_E2E_TOKEN },
    );
    const action = page.getByRole('button', {
      name: 'Awaiting Workspace',
      exact: true,
    });
    await expect
      .poll(() => openReads.size, { timeout: 3000 })
      .toBeGreaterThanOrEqual(6);
    const sentRequest = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/triage',
      { timeout: 8000 },
    );
    await action.click();
    await sentRequest;
    const browserSentAt = Number(
      await page.evaluate(
        () => (window as Window & { __actionSentAt?: number }).__actionSentAt,
      ),
    );
    await expect
      .poll(() => harness.actionArrivalAt(), { timeout: 3000 })
      .not.toBeNull();
    const serverArrivalAt = harness.actionArrivalAt();
    const latencyMs =
      serverArrivalAt === null ? null : serverArrivalAt - browserSentAt;
    console.info(`pressed action arrival latency ms: ${latencyMs}`);
    expect(latencyMs).not.toBeNull();
    expect(latencyMs ?? Infinity).toBeLessThanOrEqual(200);
  } finally {
    harness.releaseImageReads();
    await browser.close();
    await harness.stop();
  }
});
