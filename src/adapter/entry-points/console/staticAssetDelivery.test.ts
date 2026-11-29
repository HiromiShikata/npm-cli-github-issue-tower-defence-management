import * as zlib from 'node:zlib';

import {
  buildStaticAssetResponseBody,
  isContentHashedAssetPath,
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
