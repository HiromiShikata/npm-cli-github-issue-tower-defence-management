import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.describe('operation delivery through an unresponsive connection', () => {
  for (const outage of ['existing', 'all', 'all-six-seconds'] as const) {
    test(`delivers when ${outage} connections blackhole`, async () => {
      const harness = await startConsoleE2eHarness({ https: true });
      const target = new URL(harness.appRootUrl);
      const targetPort = Number(target.port);
      const pairs: { client: Socket; upstream: Socket; blocked: boolean }[] =
        [];
      let blockNew = false;
      const relay = createServer((client) => {
        const upstream = connect(targetPort, '127.0.0.1');
        const pair = { client, upstream, blocked: blockNew };
        pairs.push(pair);
        client.on('error', () => undefined);
        upstream.on('error', () => undefined);
        client.on('data', (bytes) => {
          pair.blocked || upstream.write(bytes);
        });
        upstream.on('data', (bytes) => {
          pair.blocked || client.write(bytes);
        });
        client.on('end', () => {
          pair.blocked || upstream.end();
        });
        upstream.on('end', () => {
          pair.blocked || client.end();
        });
      });
      await new Promise<void>((resolve) =>
        relay.listen(0, '127.0.0.1', resolve),
      );
      const address = relay.address() as AddressInfo;
      const certificate = new X509Certificate(harness.certificatePem ?? '');
      const publicKey = certificate.publicKey.export({
        type: 'spki',
        format: 'der',
      });
      const hash = createHash('sha256').update(publicKey).digest('base64');
      const browser = await chromium.launch({
        args: [`--ignore-certificate-errors-spki-list=${hash}`],
      });
      try {
        const page = await browser.newPage();
        target.port = String(address.port);
        await page.goto(target.href, { waitUntil: 'domcontentloaded' });
        await page
          .locator('.console-tab', { hasText: 'Workflow Blocker' })
          .click();
        await page
          .locator('.console-item-row', {
            hasText:
              'Resolve the shared GitHub token rate-limit exhaustion blocker',
          })
          .click();
        await expect(
          page.locator('.console-comment-list .console-comment'),
        ).toHaveCount(1);
        await page.getByTitle('Change agent or story').click();
        const pressedAt = Date.now();
        await page
          .getByRole('button', { name: 'Awaiting Workspace', exact: true })
          .click();
        await page.waitForTimeout(3000);
        for (const pair of pairs) pair.blocked = true;
        blockNew = outage !== 'existing';
        await page.waitForTimeout(
          outage === 'all' ? 20000 : outage === 'all-six-seconds' ? 6000 : 1,
        );
        const restoredAt = Date.now();
        blockNew = false;
        await expect
          .poll(() => harness.actionArrivalAt(), {
            timeout: outage !== 'existing' ? 5000 : 7000,
          })
          .not.toBeNull();
        const arrived = harness.actionArrivalAt();
        expect(arrived).not.toBeNull();
        if (outage !== 'existing')
          expect((arrived ?? Infinity) - restoredAt).toBeLessThanOrEqual(5000);
        expect((arrived ?? Infinity) - pressedAt).toBeLessThanOrEqual(
          outage === 'all'
            ? 28000
            : outage === 'all-six-seconds'
              ? 14000
              : 10000,
        );
        await expect(page.locator('body')).not.toContainText(/\d+ queued/, {
          timeout: 5000,
        });
      } finally {
        await browser.close();
        for (const pair of pairs) {
          pair.client.destroy();
          pair.upstream.destroy();
        }
        await new Promise<void>((resolve) => relay.close(() => resolve()));
        await harness.stop();
      }
    });
  }
  test('delivers once through a new connection when the page is reopened while the first send is blackholed', async () => {
    const harness = await startConsoleE2eHarness({ https: true });
    const target = new URL(harness.appRootUrl);
    const targetPort = Number(target.port);
    const pairs: { client: Socket; upstream: Socket; blocked: boolean }[] = [];
    const relay = createServer((client) => {
      const upstream = connect(targetPort, '127.0.0.1');
      const pair = { client, upstream, blocked: false };
      pairs.push(pair);
      client.on('error', () => undefined);
      upstream.on('error', () => undefined);
      client.on('data', (bytes) => {
        pair.blocked || upstream.write(bytes);
      });
      upstream.on('data', (bytes) => {
        pair.blocked || client.write(bytes);
      });
      client.on('end', () => {
        pair.blocked || upstream.end();
      });
      upstream.on('end', () => {
        pair.blocked || client.end();
      });
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const address = relay.address() as AddressInfo;
    const certificate = new X509Certificate(harness.certificatePem ?? '');
    const publicKey = certificate.publicKey.export({
      type: 'spki',
      format: 'der',
    });
    const hash = createHash('sha256').update(publicKey).digest('base64');
    const browser = await chromium.launch({
      args: [`--ignore-certificate-errors-spki-list=${hash}`],
    });
    const updateStatusCount = (): number =>
      harness.githubWriteOrder.filter(
        (write) => write.method === 'updateStatus',
      ).length;
    try {
      const page = await browser.newPage();
      target.port = String(address.port);
      await page.goto(target.href, { waitUntil: 'domcontentloaded' });
      await page
        .locator('.console-tab', { hasText: 'Workflow Blocker' })
        .click();
      await page
        .locator('.console-item-row', {
          hasText:
            'Resolve the shared GitHub token rate-limit exhaustion blocker',
        })
        .click();
      await expect(
        page.locator('.console-comment-list .console-comment'),
      ).toHaveCount(1);
      await page.getByTitle('Change agent or story').click();
      const pressedAt = Date.now();
      await page
        .getByRole('button', { name: 'Awaiting Workspace', exact: true })
        .click();
      await page.waitForTimeout(3000);
      for (const pair of pairs) pair.blocked = true;
      await page.waitForTimeout(5000);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => updateStatusCount(), { timeout: 20000 }).toBe(1);
      await page.waitForTimeout(3000);
      expect(updateStatusCount()).toBe(1);
      const arrived = harness.actionArrivalAt();
      expect(arrived).not.toBeNull();
      expect((arrived ?? Infinity) - pressedAt).toBeLessThanOrEqual(28000);
    } finally {
      await browser.close();
      for (const pair of pairs) {
        pair.client.destroy();
        pair.upstream.destroy();
      }
      await new Promise<void>((resolve) => relay.close(() => resolve()));
      await harness.stop();
    }
  });

  test('delivers while slow image and video reads are active', async ({
    page,
  }) => {
    const harness = await startConsoleE2eHarness({
      commentBody:
        'https://github.com/user-attachments/assets/priority-video-0',
      mediaResponse: {
        contentType: 'video/mp4',
        body: readFileSync(
          join(__dirname, 'fixtures/production-size-cached-video.mp4'),
        ),
      },
      mediaTcpProxy: { bytesPerSecond: 30000 },
      openedItemPriorityLoad: {
        itemCount: 0,
        commentDelayMs: 0,
        bodyDelayMs: 0,
        imagesPerItem: 3,
        videosPerItem: 1,
        imageDelayMs: 15000,
        imageBytes: 1048576,
        compactBody: true,
      },
    });
    try {
      await page.route(/\/api\/(itembody|comments)\?/, async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.get('url')?.endsWith('/issues/720')) {
          await route.continue();
        } else {
          await route.fulfill({
            json: url.pathname.endsWith('/comments')
              ? { comments: [] }
              : { body: '' },
          });
        }
      });
      await page.route('**/api/attachment-kind**', async (route) => {
        const url = new URL(route.request().url());
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            kind: url.searchParams.get('url')?.includes('video-')
              ? 'video'
              : 'image',
          }),
        });
      });
      await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
      await page
        .locator('.console-tab', { hasText: 'Workflow Blocker' })
        .click();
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
      await page
        .locator('.console-comment video')
        .first()
        .scrollIntoViewIfNeeded();
      await page.getByTitle('Change agent or story').click();
      await expect
        .poll(() => harness.proxyMediaActivity().images)
        .toBeGreaterThan(0);
      await expect
        .poll(() => harness.proxyMediaActivity().videos, { timeout: 15_000 })
        .toBeGreaterThan(0);
      const pressedAt = Date.now();
      await page
        .getByRole('button', { name: 'Awaiting Workspace', exact: true })
        .click();
      await expect
        .poll(() => harness.actionArrivalAt(), { timeout: 10000 })
        .not.toBeNull();
      expect(harness.proxyMediaActivityAtAction().images).toBeGreaterThan(0);
      expect(harness.proxyMediaActivityAtAction().videos).toBeGreaterThan(0);
      expect(
        (harness.actionArrivalAt() ?? Infinity) - pressedAt,
      ).toBeLessThanOrEqual(10000);
    } finally {
      harness.releaseImageReads();
      await harness.stop();
    }
  });
});
