import * as zlib from 'node:zlib';

import {
  buildStaticAssetResponseBody,
  isContentHashedAssetPath,
  isVersionedMermaidFrameRequest,
  prepareStaticAssetCompression,
  selectStaticAssetEncoding,
} from './staticAssetDelivery';

jest.mock('node:zlib', () => ({
  ...jest.requireActual<typeof import('node:zlib')>('node:zlib'),
  brotliCompress: jest.fn(),
  gzip: jest.fn(),
}));

describe('isContentHashedAssetPath', () => {
  it('returns the expected result for each asset path', () => {
    const cases = [
      { input: '/assets/index-DMpT3DM0.js', expected: true },
      { input: '/assets/index-C79F4qHC.css', expected: true },
      { input: '/assets/index-DMpT3DM0.js.map', expected: true },
      { input: '/assets/app.js', expected: false },
      { input: '/assets/mermaid-frame.js', expected: false },
      { input: '/assets/index-short.js', expected: false },
      { input: '/assets/index-1234567.js', expected: false },
      { input: '/assets/', expected: false },
      { input: '/index.html', expected: false },
      { input: '/', expected: false },
      { input: '/sw.js', expected: false },
      { input: '/manifest.webmanifest', expected: false },
      { input: 'index-DMpT3DM0.js', expected: false },
      { input: '/nested/assets/index-DMpT3DM0.js', expected: false },
    ];
    for (const { input, expected } of cases) {
      expect(Reflect.apply(isContentHashedAssetPath, undefined, [input])).toBe(
        expected,
      );
    }
  });
});

describe('isVersionedMermaidFrameRequest', () => {
  it('accepts the frame document and script only when they carry a version', () => {
    const cases = [
      { path: '/mermaid-frame.html', query: 'v=2.271.3', expected: true },
      {
        path: '/assets/mermaid-frame.js',
        query: 'v=KlZKvLfQw8GyXAr-',
        expected: true,
      },
      { path: '/mermaid-frame.html', query: '', expected: false },
      { path: '/assets/mermaid-frame.js', query: 'v=', expected: false },
      { path: '/assets/mermaid-frame.js', query: 'v=a', expected: false },
      {
        path: '/assets/mermaid-frame.js',
        query: 'v=a%20b%20c%20d',
        expected: false,
      },
      { path: '/assets/app.js', query: 'v=2.271.3', expected: false },
      { path: '/index.html', query: 'v=2.271.3', expected: false },
    ];
    for (const { path, query, expected } of cases) {
      expect(
        isVersionedMermaidFrameRequest(path, new URLSearchParams(query)),
      ).toBe(expected);
    }
  });
});

it('selects the supported encoding from Accept-Encoding values', () => {
  const cases = [
    { header: 'br;q=0, gzip', expected: 'gzip' },
    { header: 'br;q=0.5', expected: 'br' },
    { header: 'gzip;q=0', expected: 'identity' },
    { header: 'br;q=abc', expected: 'identity' },
    { header: 'identity', expected: 'identity' },
  ] as const;

  for (const { header, expected } of cases) {
    expect(selectStaticAssetEncoding(header)).toBe(expected);
  }
});

it.each([
  {
    name: 'Brotli',
    encoding: 'br, gzip',
    method: 'brotliCompress' as const,
  },
  {
    name: 'gzip',
    encoding: 'gzip',
    method: 'gzip' as const,
  },
])('rejects when $name compression fails', async ({ encoding, method }) => {
  const compressionError = new Error(`${method} failed`);
  const compressionFunction = jest.spyOn(zlib, method);
  compressionFunction.mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1);
    if (typeof callback !== 'function') {
      throw new Error('compression callback was not provided');
    }
    Reflect.apply(callback, undefined, [compressionError, Buffer.alloc(0)]);
  });

  await expect(
    buildStaticAssetResponseBody({
      filePath: `asset-${method}.js`,
      content: Buffer.from('console.log("asset");'),
      acceptEncoding: encoding,
    }),
  ).rejects.toBe(compressionError);

  compressionFunction.mockRestore();
});

it('compresses an asset once when identical content is requested while it is in flight', async () => {
  const actualZlib =
    jest.requireActual<typeof import('node:zlib')>('node:zlib');
  const brotliCompressionSpy = jest
    .spyOn(zlib, 'brotliCompress')
    .mockImplementation((...args: unknown[]) => {
      Reflect.apply(actualZlib.brotliCompress, undefined, args);
    });
  const gzipSpy = jest
    .spyOn(zlib, 'gzip')
    .mockImplementation((...args: unknown[]) => {
      Reflect.apply(actualZlib.gzip, undefined, args);
    });
  gzipSpy.mockClear();
  brotliCompressionSpy.mockClear();
  const input = {
    filePath: 'in-flight-dedupe-asset.js',
    content: Buffer.from('console.log("in flight");'),
    acceptEncoding: 'br',
  };

  const [first, second] = await Promise.all([
    buildStaticAssetResponseBody(input),
    buildStaticAssetResponseBody(input),
  ]);

  expect(brotliCompressionSpy).toHaveBeenCalledTimes(1);
  expect(first.encoding).toBe('br');
  expect(second.body).toEqual(first.body);

  brotliCompressionSpy.mockRestore();
  gzipSpy.mockRestore();
});

it('starts compressing an asset ahead of its first request and reuses that compression', async () => {
  const actualZlib =
    jest.requireActual<typeof import('node:zlib')>('node:zlib');
  const brotliCompressionSpy = jest
    .spyOn(zlib, 'brotliCompress')
    .mockImplementation((...args: unknown[]) => {
      Reflect.apply(actualZlib.brotliCompress, undefined, args);
    });
  const gzipSpy = jest
    .spyOn(zlib, 'gzip')
    .mockImplementation((...args: unknown[]) => {
      Reflect.apply(actualZlib.gzip, undefined, args);
    });
  brotliCompressionSpy.mockClear();
  gzipSpy.mockClear();
  const filePath = 'warmed-ahead-asset.js';
  const content = Buffer.from('console.log("warmed ahead");');

  await prepareStaticAssetCompression({ filePath, content });
  const response = await buildStaticAssetResponseBody({
    filePath,
    content,
    acceptEncoding: 'br',
  });

  expect(brotliCompressionSpy).toHaveBeenCalledTimes(1);
  expect(gzipSpy).toHaveBeenCalledTimes(1);
  expect(response.encoding).toBe('br');
  expect(response.body).toEqual(
    actualZlib.brotliCompressSync(content, {
      params: { [actualZlib.constants.BROTLI_PARAM_QUALITY]: 9 },
    }),
  );

  brotliCompressionSpy.mockRestore();
  gzipSpy.mockRestore();
});
