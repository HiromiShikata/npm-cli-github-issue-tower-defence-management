import { buildImageProxyUrl } from './imageProxy';

type GlobalWithCaches = { caches?: { open: jest.Mock } };

const IMAGE_URL = 'https://github.com/user-attachments/assets/abc';
const ITEM_URL = 'https://github.com/Acme/Repo/issues/7';

const proxyUrl = buildImageProxyUrl(IMAGE_URL, ITEM_URL);

const loadHasStoredImageCopy =
  (): typeof import('./consoleImagePrefetch').hasStoredImageCopy => {
    let isolatedHasStoredImageCopy:
      typeof import('./consoleImagePrefetch').hasStoredImageCopy | undefined;
    jest.isolateModules(() => {
      isolatedHasStoredImageCopy = require('./consoleImagePrefetch')
        .hasStoredImageCopy as typeof import('./consoleImagePrefetch').hasStoredImageCopy;
    });
    if (isolatedHasStoredImageCopy === undefined)
      throw new Error('hasStoredImageCopy was not loaded');
    return isolatedHasStoredImageCopy;
  };

describe('hasStoredImageCopy cache handle reuse', () => {
  afterEach(() => {
    delete (globalThis as unknown as GlobalWithCaches).caches;
    jest.restoreAllMocks();
  });

  it('opens Cache Storage once for concurrent lookups and a later lookup', async () => {
    const cache = {
      match: jest.fn<Promise<undefined>, [string]>(() =>
        Promise.resolve(undefined),
      ),
    };
    const open = jest.fn<Promise<typeof cache>, []>(() =>
      Promise.resolve(cache),
    );
    (globalThis as unknown as GlobalWithCaches).caches = { open };
    const hasStoredImageCopy = loadHasStoredImageCopy();

    const results = await Promise.all(
      Array.from({ length: 20 }, () => hasStoredImageCopy(proxyUrl)),
    );
    results.push(await hasStoredImageCopy(proxyUrl));

    expect(results).toEqual(Array(21).fill(false));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('retries Cache Storage after a rejected open and logs the failed lookup', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = {
      match: jest.fn<Promise<undefined>, [string]>(() =>
        Promise.resolve(undefined),
      ),
    };
    const open = jest
      .fn<Promise<typeof cache>, []>()
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockRejectedValueOnce(new Error('storage unavailable'));
    (globalThis as unknown as GlobalWithCaches).caches = { open };
    const hasStoredImageCopy = loadHasStoredImageCopy();

    const firstResult = await hasStoredImageCopy(proxyUrl);
    const secondResult = await hasStoredImageCopy(proxyUrl);

    expect(firstResult).toBe(false);
    expect(secondResult).toBe(false);
    expect(open).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenCalled();
  });
});
