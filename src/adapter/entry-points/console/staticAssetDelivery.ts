import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const CONTENT_HASHED_ASSET_PATH =
  /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+(?:\.[a-z0-9]+)*$/;
const COMPRESSIBLE_EXTENSIONS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.svg',
  '.map',
  '.webmanifest',
  '.txt',
  '.xml',
]);

type CachedCompressedForms = {
  digest: string;
  brotli: Buffer;
  gzip: Buffer;
};

const compressedFormsByFilePath = new Map<string, CachedCompressedForms>();

type PendingCompression = {
  digest: string;
  compressedForms: Promise<CachedCompressedForms>;
};

const pendingCompressionByFilePath = new Map<string, PendingCompression>();

const compressBothForms = async (
  digest: string,
  content: Buffer,
): Promise<CachedCompressedForms> => {
  const [brotli, gzip] = await Promise.all([
    new Promise<Buffer>((resolve, reject) => {
      zlib.brotliCompress(
        content,
        { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } },
        (error, result) => (error === null ? resolve(result) : reject(error)),
      );
    }),
    new Promise<Buffer>((resolve, reject) => {
      zlib.gzip(content, (error, result) =>
        error === null ? resolve(result) : reject(error),
      );
    }),
  ]);
  return { digest, brotli, gzip };
};

export const isContentHashedAssetPath = (requestPath: string): boolean =>
  CONTENT_HASHED_ASSET_PATH.test(requestPath);

const MERMAID_FRAME_REQUEST_PATHS = new Set([
  '/mermaid-frame.html',
  '/assets/mermaid-frame.js',
]);
const MERMAID_FRAME_VERSION = /^[A-Za-z0-9_.-]{4,64}$/;

export const isVersionedMermaidFrameRequest = (
  requestPath: string,
  searchParams: URLSearchParams,
): boolean =>
  MERMAID_FRAME_REQUEST_PATHS.has(requestPath) &&
  MERMAID_FRAME_VERSION.test(searchParams.get('v') ?? '');

export const isCompressibleStaticAssetPath = (filePath: string): boolean =>
  COMPRESSIBLE_EXTENSIONS.has(path.extname(filePath).toLowerCase());

export type StaticAssetEncoding = 'br' | 'gzip' | 'identity';

export const selectStaticAssetEncoding = (
  acceptEncoding: string | undefined,
): StaticAssetEncoding => {
  const acceptedEncodings = new Map<string, number>();
  for (const value of acceptEncoding?.split(',') ?? []) {
    const [name, ...parameters] = value.trim().toLowerCase().split(';');
    if (name === undefined || name.length === 0) {
      continue;
    }
    const qualityParameter = parameters.find((parameter) =>
      parameter.trim().startsWith('q='),
    );
    const quality =
      qualityParameter === undefined
        ? 1
        : Number(qualityParameter.trim().slice(2));
    acceptedEncodings.set(name, Number.isNaN(quality) ? 0 : quality);
  }
  if ((acceptedEncodings.get('br') ?? 0) > 0) {
    return 'br';
  }
  if ((acceptedEncodings.get('gzip') ?? 0) > 0) {
    return 'gzip';
  }
  return 'identity';
};

const compressStaticAsset = (
  filePath: string,
  content: Buffer,
): Promise<CachedCompressedForms> => {
  const digest = createHash('sha256').update(content).digest('hex');
  const cached = compressedFormsByFilePath.get(filePath);
  if (cached?.digest === digest) {
    return Promise.resolve(cached);
  }
  const pending = pendingCompressionByFilePath.get(filePath);
  if (pending?.digest === digest) {
    return pending.compressedForms;
  }
  const compressedForms = compressBothForms(digest, content).then(
    (forms) => {
      compressedFormsByFilePath.set(filePath, forms);
      pendingCompressionByFilePath.delete(filePath);
      return forms;
    },
    (error: unknown) => {
      pendingCompressionByFilePath.delete(filePath);
      throw error;
    },
  );
  pendingCompressionByFilePath.set(filePath, { digest, compressedForms });
  return compressedForms;
};

export const prepareStaticAssetCompression = async (input: {
  filePath: string;
  content: Buffer;
}): Promise<void> => {
  await compressStaticAsset(input.filePath, input.content);
};

export const buildStaticAssetResponseBody = async (input: {
  filePath: string;
  content: Buffer;
  acceptEncoding: string | undefined;
}): Promise<{ body: Buffer; encoding: StaticAssetEncoding }> => {
  const encoding = selectStaticAssetEncoding(input.acceptEncoding);
  if (encoding === 'identity') {
    return { body: input.content, encoding };
  }
  const compressedForms = await compressStaticAsset(
    input.filePath,
    input.content,
  );
  return {
    body: encoding === 'br' ? compressedForms.brotli : compressedForms.gzip,
    encoding,
  };
};
