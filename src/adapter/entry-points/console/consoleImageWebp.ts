import { createHash } from 'crypto';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'fs/promises';
import * as path from 'path';
import sharp from 'sharp';
import type { ProxiedImageSuccess } from './consoleImageProxy';

export const WEBP_CONVERSION_QUALITY = 80;

export type ImageConversionOutcome =
  { kind: 'webp'; body: Buffer } | { kind: 'original'; reason: string };

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const isAnimatedPng = (body: Buffer): boolean => {
  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= body.length) {
    const length = body.readUInt32BE(offset);
    const type = body.toString('latin1', offset + 4, offset + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    offset += 12 + length;
  }
  return false;
};

export const conversionSkipReason = (
  body: Buffer,
  contentType: string,
): string | null => {
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'image/png' && mediaType !== 'image/jpeg') {
    return 'not convertible content type';
  }
  if (
    (mediaType === 'image/png' &&
      !body.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) ||
    (mediaType === 'image/jpeg' &&
      !body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])))
  ) {
    return 'content signature does not match content type';
  }
  if (mediaType === 'image/png' && isAnimatedPng(body)) {
    return 'animated png';
  }
  return null;
};

const displayedSize = (
  width: number,
  height: number,
  orientation: number | undefined,
): { width: number; height: number } =>
  orientation !== undefined && orientation >= 5
    ? { width: height, height: width }
    : { width, height };

export const convertImageToWebp = async (
  body: Buffer,
  contentType: string,
): Promise<ImageConversionOutcome> => {
  const skipReason = conversionSkipReason(body, contentType);
  if (skipReason !== null) return { kind: 'original', reason: skipReason };
  const metadata = await sharp(body).metadata();
  if (metadata.width === undefined || metadata.height === undefined) {
    throw new Error('image dimensions are unreadable');
  }
  const expected = displayedSize(
    metadata.width,
    metadata.height,
    metadata.orientation,
  );
  const { data, info } = await sharp(body)
    .rotate()
    .webp({ quality: WEBP_CONVERSION_QUALITY })
    .toBuffer({ resolveWithObject: true });
  if (info.width !== expected.width || info.height !== expected.height) {
    return { kind: 'original', reason: 'dimension mismatch after conversion' };
  }
  if (data.length >= body.length) {
    return { kind: 'original', reason: 'webp is not smaller' };
  }
  return { kind: 'webp', body: data };
};

export type ImageWebpCache = {
  serve(
    original: ProxiedImageSuccess,
    sourceUrl: string,
    requestKind: ImageRequestKind,
  ): Promise<ProxiedImageSuccess>;
};

export type ImageRequestKind = 'opened-screen' | 'background-prefetch';

export const createImageWebpCache = (options: {
  cacheDir: string | null;
  maxConcurrentConversions: number;
  maxCacheBytes: number;
  timeoutMs: number;
  prefetchTimeoutMs: number;
  convert?: (
    body: Buffer,
    contentType: string,
  ) => Promise<ImageConversionOutcome>;
  log?: (message: string) => void;
}): ImageWebpCache => {
  const convert = options.convert ?? convertImageToWebp;
  const log = options.log ?? ((message: string) => console.warn(message));
  const pending = new Map<string, Promise<ImageConversionOutcome>>();
  const originalOutcomes = new Map<string, string>();
  const originalOutcomeKeys: string[] = [];
  const cacheReadFailures = new Set<string>();
  const isMissingFileError = (error: unknown): boolean =>
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT';
  const rememberOriginalOutcome = (key: string, reason: string): void => {
    if (originalOutcomes.has(key)) return;
    originalOutcomes.set(key, reason);
    originalOutcomeKeys.push(key);
    if (originalOutcomeKeys.length > 4096) {
      const oldestKey = originalOutcomeKeys.shift();
      if (oldestKey !== undefined) originalOutcomes.delete(oldestKey);
    }
  };
  const waiting: Array<() => void> = [];
  let running = 0;

  const acquire = (): Promise<void> => {
    if (running < options.maxConcurrentConversions) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => waiting.push(resolve));
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next !== undefined) {
      next();
    } else {
      running -= 1;
    }
  };

  const cachePathOf = (key: string): string | null =>
    options.cacheDir === null
      ? null
      : path.join(options.cacheDir, `${key}.webp`);

  const readStored = async (
    key: string,
    sourceUrl: string,
  ): Promise<Buffer | null> => {
    const filePath = cachePathOf(key);
    if (filePath === null) return null;
    try {
      return await readFile(filePath);
    } catch (error: unknown) {
      if (isMissingFileError(error)) return null;
      cacheReadFailures.add(key);
      log(`image webp cache read failed: ${sourceUrl}: ${String(error)}`);
      return null;
    }
  };

  const evictOverLimit = async (dir: string): Promise<void> => {
    const names = (await readdir(dir)).filter((name) => name.endsWith('.webp'));
    const entries = (
      await Promise.all(
        names.map(async (name) => {
          try {
            const info = await stat(path.join(dir, name));
            return { name, size: info.size, mtimeMs: info.mtimeMs };
          } catch (error: unknown) {
            if (isMissingFileError(error)) return null;
            throw error;
          }
        }),
      )
    ).filter((entry) => entry !== null);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (total <= options.maxCacheBytes) break;
      try {
        await unlink(path.join(dir, entry.name));
      } catch (error: unknown) {
        if (!isMissingFileError(error)) throw error;
      }
      total -= entry.size;
    }
  };

  const store = async (key: string, body: Buffer): Promise<void> => {
    if (options.cacheDir === null) return;
    await mkdir(options.cacheDir, { recursive: true });
    const finalPath = path.join(options.cacheDir, `${key}.webp`);
    const tempPath = `${finalPath}.${process.pid}.tmp`;
    await writeFile(tempPath, body);
    await rename(tempPath, finalPath);
    await evictOverLimit(options.cacheDir);
  };

  const startConversion = (
    key: string,
    original: ProxiedImageSuccess,
    sourceUrl: string,
  ): Promise<ImageConversionOutcome> => {
    const existing = pending.get(key);
    if (existing !== undefined) return existing;
    const conversion = (async (): Promise<ImageConversionOutcome> => {
      await acquire();
      try {
        const outcome = await convert(original.body, original.contentType);
        if (outcome.kind === 'webp') {
          try {
            await store(key, outcome.body);
          } catch (error: unknown) {
            if (!cacheReadFailures.has(key)) {
              log(
                `image webp cache write failed: ${sourceUrl}: ${String(error)}`,
              );
            }
          }
        } else {
          rememberOriginalOutcome(key, outcome.reason);
        }
        return outcome;
      } catch (error: unknown) {
        const reason = `conversion failed: ${String(error)}`;
        rememberOriginalOutcome(key, reason);
        log(
          `image webp conversion failed, serving original: ${sourceUrl}: ${String(error)}`,
        );
        return { kind: 'original', reason };
      } finally {
        release();
        pending.delete(key);
      }
    })();
    pending.set(key, conversion);
    return conversion;
  };

  return {
    serve: async (original, sourceUrl, requestKind) => {
      const skipReason = conversionSkipReason(
        original.body,
        original.contentType,
      );
      if (skipReason !== null) return original;
      const key = createHash('sha256').update(original.body).digest('hex');
      const stored = await readStored(key, sourceUrl);
      if (stored !== null) {
        return { ok: true, contentType: 'image/webp', body: stored };
      }
      const knownReason = originalOutcomes.get(key);
      if (knownReason !== undefined) return original;
      const conversion = startConversion(key, original, sourceUrl).then(
        (outcome): ImageConversionOutcome => {
          if (
            outcome.kind === 'original' &&
            outcome.reason.startsWith('dimension')
          ) {
            log(
              `image webp conversion declined (${outcome.reason}), serving original: ${sourceUrl}`,
            );
          }
          return outcome;
        },
      );
      const timedOut = Symbol('timed out');
      let timer: NodeJS.Timeout | undefined;
      const timeoutMs =
        requestKind === 'background-prefetch'
          ? options.prefetchTimeoutMs
          : options.timeoutMs;
      const outcome = await Promise.race([
        conversion,
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), timeoutMs);
        }),
      ]).finally(() => clearTimeout(timer));
      if (outcome === timedOut) {
        log(
          `image webp conversion exceeded ${timeoutMs} ms, serving original: ${sourceUrl}`,
        );
        return original;
      }
      if (outcome.kind === 'webp') {
        return { ok: true, contentType: 'image/webp', body: outcome.body };
      }
      return original;
    },
  };
};
