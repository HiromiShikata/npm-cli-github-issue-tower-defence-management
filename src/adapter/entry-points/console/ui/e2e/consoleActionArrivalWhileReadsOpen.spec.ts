import { createHash, X509Certificate } from 'node:crypto';
import { chromium, expect, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  CONSOLE_E2E_TOKEN,
  startConsoleE2eHarness,
} from './consoleTestHarness';

// The service worker keeps at most CONSOLE_MEDIA_FETCH_LIMIT (5) image reads on the wire.
// The sixth read is the list stream, which the service worker does not limit and which
// stays open until it is aborted, so the six reads fill six HTTP/1.1 connections.
const HELD_IMAGE_READ_COUNT = 5;

type HeldRead = { done: boolean };
type HeldReadWindow = Window & { __heldReads?: HeldRead[] };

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
    const countOpenHeldReads = (): Promise<number> =>
      page.evaluate(
        () =>
          ((window as HeldReadWindow).__heldReads ?? []).filter(
            (held) => !held.done,
          ).length,
      );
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
      ({ token, pjcode, imageReadCount }) => {
        const heldReads: { done: boolean }[] = [];
        (window as Window & { __heldReads?: { done: boolean }[] }).__heldReads =
          heldReads;
        const itemUrl = encodeURIComponent(
          'https://github.com/example-owner/example-repo/issues/1',
        );
        const urls: string[] = [];
        for (let index = 0; index < imageReadCount; index += 1) {
          const readUrl = encodeURIComponent(
            `https://github.com/user-attachments/assets/slow-image-${index}`,
          );
          urls.push(`/api/img?url=${readUrl}&itemUrl=${itemUrl}`);
        }
        urls.push(`/projects/${pjcode}/lists/stream`);
        for (const url of urls) {
          const held = { done: false };
          heldReads.push(held);
          void fetch(url, { headers: { 'x-pv-token': token } })
            .then(async (response) => {
              const reader = response.body?.getReader();
              if (reader === undefined) return;
              for (;;) {
                const { done } = await reader.read();
                if (done) break;
              }
            })
            .catch(() => undefined)
            .finally(() => {
              held.done = true;
            });
        }
      },
      {
        token: CONSOLE_E2E_TOKEN,
        pjcode: CONSOLE_E2E_PJCODE,
        imageReadCount: HELD_IMAGE_READ_COUNT,
      },
    );
    await expect
      .poll(countOpenHeldReads, { timeout: 3000 })
      .toBeGreaterThanOrEqual(6);
    const action = page.getByRole('button', {
      name: 'Awaiting Workspace',
      exact: true,
    });
    await action.click();
    const sentRequest = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/triage',
      { timeout: 8000 },
    );
    await sentRequest;
    expect(await countOpenHeldReads()).toBeGreaterThanOrEqual(6);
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
    harness.releaseImageReads();
    expect(latencyMs).not.toBeNull();
    expect(latencyMs ?? Infinity).toBeLessThanOrEqual(200);
  } finally {
    harness.releaseImageReads();
    await browser.close();
    await harness.stop();
  }
});
