import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'fs/promises';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { crc32 } from 'zlib';
import sharp from 'sharp';
import type { ProxiedImageSuccess } from './consoleImageProxy';
import {
  convertImageToWebp,
  conversionSkipReason,
  createImageWebpCache,
  type ImageConversionOutcome,
} from './consoleImageWebp';

const SOURCE_URL = 'https://github.com/user-attachments/assets/sample-image';

const signedPngFixture = (content: string): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(content),
  ]);

const solidPng = (width: number, height: number): Promise<Buffer> =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 40, b: 40 },
    },
  })
    .png()
    .toBuffer();

const solidJpeg = (width: number, height: number): Promise<Buffer> =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 30, g: 120, b: 200 },
    },
  })
    .jpeg({ quality: 95 })
    .toBuffer();

const withAnimationControl = (png: Buffer): Buffer => {
  const ihdrEnd = 8 + 12 + 13;
  const data = Buffer.alloc(8);
  data.writeUInt32BE(2, 0);
  data.writeUInt32BE(0, 4);
  const type = Buffer.from('acTL', 'latin1');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])), 0);
  return Buffer.concat([
    png.subarray(0, ihdrEnd),
    length,
    type,
    data,
    crc,
    png.subarray(ihdrEnd),
  ]);
};

const original = (body: Buffer, contentType: string): ProxiedImageSuccess => ({
  ok: true,
  contentType,
  body,
});

const waitForFile = async (filePath: string): Promise<void> => {
  while (true) {
    try {
      await access(filePath);
      return;
    } catch {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
};

describe('conversionSkipReason', () => {
  it.each([
    ['image/gif', 'not convertible content type'],
    ['image/webp', 'not convertible content type'],
    ['image/avif', 'not convertible content type'],
  ])('keeps %s unconverted', async (contentType, reason) => {
    expect(conversionSkipReason(Buffer.from('x'), contentType)).toBe(reason);
  });

  it('keeps an animated PNG unconverted', async () => {
    const animated = withAnimationControl(await solidPng(8, 8));
    expect(conversionSkipReason(animated, 'image/png')).toBe('animated png');
  });

  it('allows a still PNG and a JPEG', async () => {
    expect(conversionSkipReason(await solidPng(8, 8), 'image/png')).toBeNull();
    expect(
      conversionSkipReason(await solidJpeg(8, 8), 'image/jpeg; charset=binary'),
    ).toBeNull();
  });

  it('skips a claimed raster body without its leading signature', () => {
    expect(
      conversionSkipReason(Buffer.from('not png'), 'image/png'),
    ).not.toBeNull();
    expect(
      conversionSkipReason(Buffer.from('not jpeg'), 'image/jpeg'),
    ).not.toBeNull();
  });
});

describe('convertImageToWebp', () => {
  it.each([
    ['image/png', solidPng],
    ['image/jpeg', solidJpeg],
  ])(
    'converts %s to WebP at the same dimensions and a smaller size',
    async (contentType, make) => {
      const source = await make(320, 200);
      const outcome = await convertImageToWebp(source, contentType);
      expect(outcome.kind).toBe('webp');
      if (outcome.kind !== 'webp') return;
      const metadata = await sharp(outcome.body).metadata();
      expect(metadata.format).toBe('webp');
      expect(metadata.width).toBe(320);
      expect(metadata.height).toBe(200);
      expect(outcome.body.length).toBeLessThan(source.length);
    },
  );

  it('keeps the original when the animated PNG is given', async () => {
    const animated = withAnimationControl(await solidPng(8, 8));
    expect(await convertImageToWebp(animated, 'image/png')).toEqual({
      kind: 'original',
      reason: 'animated png',
    });
  });
});

describe('createImageWebpCache', () => {
  let cacheDir: string;

  beforeEach(async () => {
    cacheDir = await mkdtemp(path.join(os.tmpdir(), 'console-image-webp-'));
  });

  afterEach(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('serves WebP from a conversion and then from disk without converting again', async () => {
    const source = original(await solidPng(320, 200), 'image/png');
    let conversions = 0;
    const convert = async (body: Buffer, contentType: string) => {
      conversions += 1;
      return convertImageToWebp(body, contentType);
    };
    const cache = createImageWebpCache({
      cacheDir,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024 * 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      convert,
    });
    const first = await cache.serve(source, SOURCE_URL, 'opened-screen');
    expect(first.contentType).toBe('image/webp');
    const restarted = createImageWebpCache({
      cacheDir,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024 * 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      convert,
    });
    const second = await restarted.serve(source, SOURCE_URL, 'opened-screen');
    expect(second.body.equals(first.body)).toBe(true);
    expect(conversions).toBe(1);
  });

  it('returns the original for a GIF without queueing a conversion', async () => {
    let conversions = 0;
    const cache = createImageWebpCache({
      cacheDir: null,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      convert: async () => {
        conversions += 1;
        return { kind: 'original', reason: 'unexpected' };
      },
    });
    const gif = original(Buffer.from('GIF89a'), 'image/gif');
    expect(await cache.serve(gif, SOURCE_URL, 'opened-screen')).toBe(gif);
    expect(conversions).toBe(0);
  });

  it('returns the original and logs the URL and reason when conversion fails', async () => {
    const logs: string[] = [];
    const cache = createImageWebpCache({
      cacheDir: null,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      log: (message) => logs.push(message),
    });
    const broken = original(
      signedPngFixture('not an image at all'),
      'image/png',
    );
    expect(await cache.serve(broken, SOURCE_URL, 'opened-screen')).toBe(broken);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(SOURCE_URL);
    expect(logs[0]).toContain('conversion failed');
  });

  it('returns the original past the timeout, logs it, and keeps the conversion for the next request', async () => {
    const logs: string[] = [];
    const slowOutcome: ImageConversionOutcome = {
      kind: 'webp',
      body: Buffer.from('RIFFxxxxWEBP'),
    };
    let conversions = 0;
    let releaseConversion: (() => void) | undefined;
    const conversionReleased = new Promise<void>((resolve) => {
      releaseConversion = resolve;
    });
    const cache = createImageWebpCache({
      cacheDir,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024 * 1024,
      timeoutMs: 10,
      prefetchTimeoutMs: 10_000,
      log: (message) => logs.push(message),
      convert: async () => {
        conversions += 1;
        await conversionReleased;
        return slowOutcome;
      },
    });
    const source = original(
      signedPngFixture('source-bytes-for-timeout'),
      'image/png',
    );
    expect(await cache.serve(source, SOURCE_URL, 'opened-screen')).toBe(source);
    expect(logs.some((line) => line.includes('exceeded 10 ms'))).toBe(true);
    const entryName = `${createHash('sha256').update(source.body).digest('hex')}.webp`;
    releaseConversion?.();
    await waitForFile(path.join(cacheDir, entryName));
    const later = await cache.serve(source, SOURCE_URL, 'opened-screen');
    expect(later.contentType).toBe('image/webp');
    expect(later.body.equals(slowOutcome.body)).toBe(true);
    expect(conversions).toBe(1);
  });

  it('never runs more conversions at once than the configured limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const cache = createImageWebpCache({
      cacheDir: null,
      maxConcurrentConversions: 1,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      convert: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inFlight -= 1;
        return { kind: 'original', reason: 'webp is not smaller' };
      },
    });
    await Promise.all(
      [1, 2, 3].map((index) =>
        cache.serve(
          original(signedPngFixture(`image-${index}`), 'image/png'),
          SOURCE_URL,
          'opened-screen',
        ),
      ),
    );
    expect(peak).toBe(1);
  });

  it('does not reconvert an original outcome in the same cache instance', async () => {
    let conversions = 0;
    const source = original(signedPngFixture('same source bytes'), 'image/png');
    const cache = createImageWebpCache({
      cacheDir: null,
      maxConcurrentConversions: 1,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      convert: async () => {
        conversions += 1;
        return { kind: 'original', reason: 'webp is not smaller' };
      },
    });
    expect(await cache.serve(source, SOURCE_URL, 'opened-screen')).toBe(source);
    expect(await cache.serve(source, SOURCE_URL, 'opened-screen')).toBe(source);
    expect(conversions).toBe(1);
  });

  it('converts identical waiting failures only once', async () => {
    let conversions = 0;
    let releaseBlocker: (() => void) | undefined;
    const blockerFinished = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    const blocker = original(signedPngFixture('blocker'), 'image/png');
    const source = original(
      signedPngFixture('same failing bytes'),
      'image/png',
    );
    const cache = createImageWebpCache({
      cacheDir: null,
      maxConcurrentConversions: 1,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      convert: async (body) => {
        conversions += 1;
        if (body.equals(blocker.body)) {
          await blockerFinished;
          return { kind: 'webp', body: Buffer.from('blocker webp') };
        }
        throw new Error('conversion failure');
      },
    });
    const blockerRequest = cache.serve(blocker, SOURCE_URL, 'opened-screen');
    const waitingRequests = [
      cache.serve(source, SOURCE_URL, 'opened-screen'),
      cache.serve(source, SOURCE_URL, 'opened-screen'),
    ];
    await new Promise((resolve) => setImmediate(resolve));
    releaseBlocker?.();
    await Promise.all([blockerRequest, ...waitingRequests]);
    expect(conversions).toBe(2);
  });

  it('lets background prefetch wait beyond the opened-screen timeout', async () => {
    const source = original(
      signedPngFixture('prefetch source bytes'),
      'image/png',
    );
    const cache = createImageWebpCache({
      cacheDir: null,
      maxConcurrentConversions: 1,
      maxCacheBytes: 1024,
      timeoutMs: 1,
      prefetchTimeoutMs: 100,
      convert: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { kind: 'webp', body: Buffer.from('converted') };
      },
    });
    expect(await cache.serve(source, SOURCE_URL, 'opened-screen')).toBe(source);
    const result = await cache.serve(source, SOURCE_URL, 'background-prefetch');
    expect(result.contentType).toBe('image/webp');
  });

  it('evicts the oldest stored conversions once the size limit is exceeded', async () => {
    let conversions = 0;
    const cache = createImageWebpCache({
      cacheDir,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      convert: async () => {
        conversions += 1;
        return { kind: 'webp', body: Buffer.from('RIFFxxxxWEBP') };
      },
    });
    const source = original(
      signedPngFixture('source-bytes-for-eviction'),
      'image/png',
    );
    await cache.serve(source, SOURCE_URL, 'opened-screen');
    expect(await readdir(cacheDir)).toEqual([]);
    await cache.serve(source, SOURCE_URL, 'opened-screen');
    expect(conversions).toBe(2);
  });

  it('serves the converted result when the disk cache cannot be written', async () => {
    const invalidCachePath = path.join(cacheDir, 'cache-file');
    await writeFile(invalidCachePath, 'not a directory');
    const logs: string[] = [];
    const converted = Buffer.from('converted image/webp');
    const source = original(signedPngFixture('unwritable cache'), 'image/png');
    const cache = createImageWebpCache({
      cacheDir: invalidCachePath,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      log: (message) => logs.push(message),
      convert: async () => ({ kind: 'webp', body: converted }),
    });

    const result = await cache.serve(source, SOURCE_URL, 'opened-screen');

    expect(result.contentType).toBe('image/webp');
    expect(result.body).toEqual(converted);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(SOURCE_URL);
    expect(logs[0]).toContain('cache');
  });

  it('serves all concurrent conversions when cache eviction races', async () => {
    const logs: string[] = [];
    const cache = createImageWebpCache({
      cacheDir,
      maxConcurrentConversions: 8,
      maxCacheBytes: 0,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      log: (message) => logs.push(message),
      convert: async (body) => ({
        kind: 'webp',
        body: Buffer.from(`converted-${body.toString('hex')}`),
      }),
    });
    const sources = Array.from({ length: 24 }, (_, index) =>
      original(signedPngFixture(`concurrent-image-${index}`), 'image/png'),
    );

    const results = await Promise.all(
      sources.map((source) => cache.serve(source, SOURCE_URL, 'opened-screen')),
    );

    expect(results).toHaveLength(24);
    results.forEach((result, index) => {
      expect(result.contentType).toBe('image/webp');
      expect(result.body).toEqual(
        Buffer.from(`converted-${sources[index].body.toString('hex')}`),
      );
    });
    expect(logs).toHaveLength(0);
  });

  it('logs a cache read failure and serves a converted result', async () => {
    const source = original(
      signedPngFixture('directory cache entry'),
      'image/png',
    );
    const entryName = `${createHash('sha256').update(source.body).digest('hex')}.webp`;
    await mkdir(path.join(cacheDir, entryName));
    const logs: string[] = [];
    const converted = Buffer.from('converted after cache read failure');
    const cache = createImageWebpCache({
      cacheDir,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      log: (message) => logs.push(message),
      convert: async () => ({ kind: 'webp', body: converted }),
    });

    const result = await cache.serve(source, SOURCE_URL, 'opened-screen');

    expect(result.contentType).toBe('image/webp');
    expect(result.body).toEqual(converted);
    expect(
      logs.some(
        (log) => log.includes(SOURCE_URL) && log.includes('cache read failed'),
      ),
    ).toBe(true);
    logs.forEach((log) => expect(log).toContain(SOURCE_URL));
  });

  it('does not log when a cache entry is missing', async () => {
    const logs: string[] = [];
    const cache = createImageWebpCache({
      cacheDir,
      maxConcurrentConversions: 2,
      maxCacheBytes: 1024,
      timeoutMs: 10_000,
      prefetchTimeoutMs: 10_000,
      log: (message) => logs.push(message),
      convert: async () => ({
        kind: 'webp',
        body: Buffer.from('converted missing cache entry'),
      }),
    });
    const source = original(
      signedPngFixture('missing cache entry'),
      'image/png',
    );

    const result = await cache.serve(source, SOURCE_URL, 'opened-screen');

    expect(result.contentType).toBe('image/webp');
    expect(logs).toHaveLength(0);
  });
});
