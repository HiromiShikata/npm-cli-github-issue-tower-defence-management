import { mkdtemp, rm } from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import sharp from 'sharp';
import {
  createImageWebpCache,
  type ImageWebpCache,
} from '../../consoleImageWebp';
import { startConsoleE2eHarness } from './consoleTestHarness';

const ITEM_COUNT = 5;
const IMAGES_PER_ITEM = 4;
const IMAGE_SIZE_MIN = 150 * 1024;
const IMAGE_SIZE_MAX = 400 * 1024;

const createSlowProxy = async (
  target: URL,
): Promise<{ origin: string; close: () => Promise<void> }> => {
  const sockets = new Set<net.Socket>();
  const delayedSlices = new Map<net.Socket, Buffer[]>();
  const activeSliceSockets: net.Socket[] = [];
  let sliceTimer: NodeJS.Timeout | undefined;
  let transmitting = false;
  const sliceDurationMs = (1500 / 187500) * 1000;
  const enqueueSlices = (socket: net.Socket, body: Buffer) => {
    const slices = delayedSlices.get(socket) ?? [];
    for (let offset = 0; offset < body.length; offset += 1500)
      slices.push(body.subarray(offset, offset + 1500));
    delayedSlices.set(socket, slices);
    if (!activeSliceSockets.includes(socket)) activeSliceSockets.push(socket);
    transmitNextSlice();
  };
  const removeSocket = (socket: net.Socket) => {
    delayedSlices.delete(socket);
    const index = activeSliceSockets.indexOf(socket);
    if (index >= 0) activeSliceSockets.splice(index, 1);
  };
  const transmitNextSlice = () => {
    if (transmitting || activeSliceSockets.length === 0) return;
    const socket = activeSliceSockets.shift();
    if (socket === undefined) return;
    const slices = delayedSlices.get(socket);
    const slice = slices?.shift();
    if (slice === undefined) {
      if (slices !== undefined && slices.length === 0)
        delayedSlices.delete(socket);
      transmitNextSlice();
      return;
    }
    if (slices !== undefined && slices.length > 0)
      activeSliceSockets.push(socket);
    else delayedSlices.delete(socket);
    transmitting = true;
    socket.write(slice, () => {
      sliceTimer = setTimeout(() => {
        transmitting = false;
        transmitNextSlice();
      }, sliceDurationMs);
    });
  };
  const delayClientChunk = (
    client: net.Socket,
    upstream: net.Socket,
    chunk: Buffer,
  ) => {
    client.pause();
    const timer = setTimeout(() => {
      upstream.write(chunk, () => client.resume());
    }, 130);
    client.once('close', () => clearTimeout(timer));
  };
  const server = net.createServer((client) => {
    sockets.add(client);
    let request = Buffer.alloc(0);
    let upstream: net.Socket | undefined;
    client.on('data', (chunk) => {
      const body = Buffer.from(chunk);
      if (upstream !== undefined) {
        delayClientChunk(client, upstream, body);
        return;
      }
      request = Buffer.concat([request, body]);
      if (request.indexOf('\r\n\r\n') < 0) return;
      client.pause();
      upstream = net.connect(Number(target.port), target.hostname);
      sockets.add(upstream);
      upstream.once('connect', () => {
        delayClientChunk(client, upstream!, request);
      });
      upstream.on('data', (responseChunk) => {
        upstream?.pause();
        const timer = setTimeout(() => {
          enqueueSlices(client, Buffer.from(responseChunk));
          upstream?.resume();
        }, 130);
        upstream?.once('close', () => clearTimeout(timer));
      });
      upstream.on('close', () => {
        sockets.delete(upstream!);
        removeSocket(client);
      });
    });
    client.on('close', () => {
      sockets.delete(client);
      removeSocket(client);
      upstream?.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as net.AddressInfo;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: async () => {
      if (sliceTimer !== undefined) clearTimeout(sliceTimer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

const makeImages = async (): Promise<Map<string, Buffer>> => {
  const images = new Map<string, Buffer>();
  for (let index = 0; index < ITEM_COUNT * IMAGES_PER_ITEM; index += 1) {
    const width = 640;
    const height = 480;
    const pixels = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 3;
        const panel = Math.floor(x / 160) % 2;
        pixels[offset] = 24 + panel * 18;
        pixels[offset + 1] = 48 + Math.floor(y / 48) * 5;
        pixels[offset + 2] = 96 + (index % 5) * 12;
        if (y % 32 < 4 || (x > 40 && x < 600 && y > 70 && y < 78)) {
          pixels[offset] = 220;
          pixels[offset + 1] = 230;
          pixels[offset + 2] = 235;
        }
        if (x >= 320 && y >= 210 && x < 620 && y < 460) {
          let noise = (x * 374761393 + y * 668265263 + index * 69069) | 0;
          noise = (noise ^ (noise >>> 13)) * 1274126177;
          noise = (noise ^ (noise >>> 16)) >>> 0;
          noise &= 255;
          pixels[offset] = noise;
          pixels[offset + 1] = (noise * 3 + 41) & 255;
          pixels[offset + 2] = (noise * 7 + 83) & 255;
        }
      }
    }
    const body = await sharp(pixels, {
      raw: { width, height, channels: 3 },
    })
      .png()
      .toBuffer();
    expect(body.length).toBeGreaterThanOrEqual(IMAGE_SIZE_MIN);
    expect(body.length).toBeLessThanOrEqual(IMAGE_SIZE_MAX);
    images.set(
      `https://github.com/user-attachments/assets/priority-${4000 + Math.floor(index / IMAGES_PER_ITEM)}-${index % IMAGES_PER_ITEM}`,
      body,
    );
  }
  return images;
};

const runVariant = async (variant: 'before' | 'after', page: Page) => {
  const images = await makeImages();
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'console-webp-e2e-'));
  let backgroundPrefetches = 0;
  const realCache = createImageWebpCache({
    cacheDir,
    maxConcurrentConversions: 2,
    maxCacheBytes: 512 * 1024 * 1024,
    timeoutMs: 300,
    prefetchTimeoutMs: 10_000,
  });
  const cache: ImageWebpCache =
    variant === 'before'
      ? {
          serve: async (
            image: Parameters<ImageWebpCache['serve']>[0],
            _url: string,
            _kind: 'opened-screen' | 'background-prefetch',
          ) => image,
        }
      : {
          serve: async (
            image: Parameters<ImageWebpCache['serve']>[0],
            url: string,
            kind: 'opened-screen' | 'background-prefetch',
          ) => {
            if (kind === 'background-prefetch') backgroundPrefetches += 1;
            return realCache.serve(image, url, kind);
          },
        };
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: ITEM_COUNT,
      bodyDelayMs: 0,
      commentDelayMs: 0,
      imagesPerItem: 0,
      commentsPerItem: 1,
    },
    getIssueOrPullRequestComments: async (url) => {
      const itemNumber = Number(url?.match(/\/(\d+)(?:$|[?#])/u)?.[1]);
      return [
        {
          id: 1,
          author: 'fixture',
          body: [
            `Console E2E fixture comment ${itemNumber}.`,
            ...Array.from(
              { length: IMAGES_PER_ITEM },
              (_, index) =>
                `![fixture-${index}](<https://github.com/user-attachments/assets/priority-${itemNumber}-${index}>)`,
            ),
          ].join('\n'),
          createdAt: new Date('2026-06-18T00:00:00.000Z'),
        },
      ];
    },
    imageFetcher: async (url) => ({
      status: 200,
      contentType: 'image/png',
      body: images.get(url) ?? Buffer.alloc(0),
    }),
    imageWebpCache: cache,
  });
  const proxy = await createSlowProxy(new URL(harness.baseUrl));
  try {
    const prefetchRequests = new Set<string>();
    const prefetchResponses = new Set<string>();
    const openedItemPrefetchResponses = new Set<string>();
    const webpPrefetchResponses = new Set<string>();
    page.on('request', (request) => {
      if (
        request.url().includes('/api/img') &&
        request.headers()['x-console-prefetch-id'] !== undefined
      )
        prefetchRequests.add(request.url());
    });
    page.on('response', (response) => {
      if (
        response.url().includes('/api/img') &&
        response.request().headers()['x-console-prefetch-id'] !== undefined
      ) {
        prefetchResponses.add(response.url());
        if (response.url().includes('priority-4004-'))
          openedItemPrefetchResponses.add(response.url());
        if (response.headers()['content-type'] === 'image/webp')
          webpPrefetchResponses.add(response.url());
      }
    });
    const app = new URL(harness.appUrl);
    const proxyOrigin = new URL(proxy.origin);
    expect(app.protocol).toBe('http:');
    app.protocol = proxyOrigin.protocol;
    app.host = proxyOrigin.host;
    await page.goto(app.href);
    const rows = page.locator('.console-item-row');
    await expect(rows).toHaveCount(ITEM_COUNT);
    for (let index = 0; index < ITEM_COUNT; index += 1) {
      await expect(rows.nth(index)).toContainText(
        `Priority issue ${index + 1}`,
      );
      await expect(rows.nth(index)).toContainText(`#${4000 + index}`);
    }
    await expect
      .poll(() => prefetchRequests.size, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);
    expect(
      [...prefetchRequests].some((url) => url.includes('priority-4004-')),
    ).toBe(false);
    expect(prefetchResponses.size).toBeLessThan(ITEM_COUNT * IMAGES_PER_ITEM);
    expect(openedItemPrefetchResponses.size).toBe(0);
    const target = page.locator('.console-item-row', {
      hasText: 'Priority issue 5',
    });
    const clickedAt = Date.now();
    await target.click();
    await expect(
      page.getByText('Console E2E fixture comment 4004.'),
    ).toBeVisible({ timeout: 55_000 });
    await expect(page.locator('.console-comment img')).toHaveCount(
      IMAGES_PER_ITEM,
    );
    const commentSeconds = (Date.now() - clickedAt) / 1000;
    const image = page.locator('.console-comment img').first();
    await expect
      .poll(
        () =>
          image.evaluate((element: HTMLImageElement) => element.naturalWidth),
        { timeout: 55_000 },
      )
      .toBeGreaterThan(0);
    const imageSeconds = (Date.now() - clickedAt) / 1000;
    if (variant === 'after') {
      expect(backgroundPrefetches).toBeGreaterThan(0);
      await expect
        .poll(() => webpPrefetchResponses.size, { timeout: 55_000 })
        .toBeGreaterThan(0);
    }
    console.log(
      `slow-link-open ${JSON.stringify({ variant, commentSeconds, imageSeconds })}`,
    );
  } finally {
    await proxy.close();
    await harness.stop();
    await rm(cacheDir, { recursive: true, force: true });
  }
};

test('opens a comment image over the slow link before conversion', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await runVariant('before', page);
});

test('opens a comment image over the slow link after background conversion', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await runVariant('after', page);
});
