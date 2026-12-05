import {
  type ImageFetcher,
  fetchProxiedImage,
  isAllowedImageUrl,
} from './consoleImageProxy';

describe('isAllowedImageUrl', () => {
  it('allows github user-attachments URLs', () => {
    expect(
      isAllowedImageUrl(
        'https://github.com/user-attachments/assets/0a1b2c3d-4e5f',
      ),
    ).toBe(true);
  });

  it('allows githubusercontent subdomain URLs', () => {
    expect(
      isAllowedImageUrl(
        'https://private-user-images.githubusercontent.com/1/2.png',
      ),
    ).toBe(true);
  });

  it('rejects arbitrary external hosts', () => {
    expect(isAllowedImageUrl('https://example.com/avatar.png')).toBe(false);
  });

  it('rejects non-https github paths outside user-attachments', () => {
    expect(isAllowedImageUrl('https://github.com/HiromiShikata/repo')).toBe(
      false,
    );
  });

  it('rejects a host that merely contains githubusercontent.com as a suffix trick', () => {
    expect(isAllowedImageUrl('https://evil-githubusercontent.com/x.png')).toBe(
      false,
    );
  });
});

describe('fetchProxiedImage', () => {
  const successFetcher: ImageFetcher = async (_url, headers) => {
    expect(headers.Authorization).toBe('token gh-token-value');
    return {
      status: 200,
      contentType: 'image/png',
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    };
  };

  it('returns image bytes for an allow-listed url with a valid token', async () => {
    const result = await fetchProxiedImage(
      'https://github.com/user-attachments/assets/abc',
      'gh-token-value',
      successFetcher,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.contentType).toBe('image/png');
      expect(Array.from(result.body)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }
  });

  it('rejects a missing url with status 400', async () => {
    const result = await fetchProxiedImage(
      '',
      'gh-token-value',
      successFetcher,
    );
    expect(result).toEqual({
      ok: false,
      statusCode: 400,
      error: 'missing url parameter',
    });
  });

  it('rejects a non-allow-listed url with status 400', async () => {
    const result = await fetchProxiedImage(
      'https://example.com/avatar.png',
      'gh-token-value',
      successFetcher,
    );
    expect(result).toEqual({
      ok: false,
      statusCode: 400,
      error: 'url not in allowed domain',
    });
  });

  it('returns 502 when the upstream responds with a non-2xx status', async () => {
    const failingFetcher: ImageFetcher = async () => ({
      status: 404,
      contentType: null,
      body: Buffer.alloc(0),
    });
    const result = await fetchProxiedImage(
      'https://github.com/user-attachments/assets/abc',
      'gh-token-value',
      failingFetcher,
    );
    expect(result).toEqual({
      ok: false,
      statusCode: 502,
      error: 'upstream 404',
    });
  });

  it('returns 502 when the fetcher throws', async () => {
    const throwingFetcher: ImageFetcher = async () => {
      throw new Error('network down');
    };
    const result = await fetchProxiedImage(
      'https://github.com/user-attachments/assets/abc',
      'gh-token-value',
      throwingFetcher,
    );
    expect(result).toEqual({
      ok: false,
      statusCode: 502,
      error: 'proxy error: network down',
    });
  });

  it('falls back to octet-stream content type when upstream omits it', async () => {
    const noContentTypeFetcher: ImageFetcher = async () => ({
      status: 200,
      contentType: null,
      body: Buffer.from([0x01]),
    });
    const result = await fetchProxiedImage(
      'https://private-user-images.githubusercontent.com/1/2',
      'gh-token-value',
      noContentTypeFetcher,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.contentType).toBe('application/octet-stream');
    }
  });
});

describe('image cache contract', () => {
  const imageProxyModule = require('./consoleImageProxy') as Record<
    string,
    unknown
  >;

  it.each([
    ['https://github.com/user-attachments/assets/a', true],
    ['https://user-images.githubusercontent.com/1/a.png', true],
    ['https://private-user-images.githubusercontent.com/1/a.png', true],
    ['https://raw.githubusercontent.com/o/r/main/a.png', false],
    ['https://avatars.githubusercontent.com/u/1', false],
    ['http://github.com/user-attachments/assets/a', false],
    ['garbage', false],
  ])('classifies immutable image URLs: %s', (url, expected) => {
    const isImmutableImageUrl = imageProxyModule.isImmutableImageUrl as (
      value: string,
    ) => boolean;
    expect(isImmutableImageUrl(url)).toBe(expected);
  });

  it('shares concurrent loads and reuses successful results until their TTL expires', async () => {
    const createImageByteCache = imageProxyModule.createImageByteCache as (
      options: Record<string, unknown>,
    ) => {
      getOrLoad: (
        key: string,
        immutable: boolean,
        load: () => Promise<unknown>,
      ) => Promise<unknown>;
    };
    let now = 100;
    let loads = 0;
    const cache = createImageByteCache({
      maxTotalBytes: 100,
      maxEntryBytes: 100,
      immutableTtlMs: 10,
      mutableTtlMs: 1,
      now: () => now,
    });
    const load = async () => {
      loads += 1;
      return { ok: true, contentType: 'image/png', body: Buffer.from('bytes') };
    };
    await Promise.all([
      cache.getOrLoad('same', true, load),
      cache.getOrLoad('same', true, load),
    ]);
    expect(loads).toBe(1);
    await cache.getOrLoad('same', true, load);
    expect(loads).toBe(1);
    now = 111;
    await cache.getOrLoad('same', true, load);
    expect(loads).toBe(2);
  });

  it('does not cache failures or entries larger than the entry budget', async () => {
    const createImageByteCache = imageProxyModule.createImageByteCache as (
      options: Record<string, unknown>,
    ) => {
      getOrLoad: (
        key: string,
        immutable: boolean,
        load: () => Promise<unknown>,
      ) => Promise<unknown>;
    };
    const cache = createImageByteCache({
      maxTotalBytes: 10,
      maxEntryBytes: 2,
      immutableTtlMs: 100,
      mutableTtlMs: 100,
    });
    let loads = 0;
    const failure = async () => {
      loads += 1;
      return { ok: false, statusCode: 502, error: 'upstream 500' };
    };
    await cache.getOrLoad('failure', false, failure);
    await cache.getOrLoad('failure', false, failure);
    expect(loads).toBe(2);
    const oversized = async () => {
      loads += 1;
      return { ok: true, contentType: 'image/png', body: Buffer.from('long') };
    };
    await cache.getOrLoad('large', false, oversized);
    await cache.getOrLoad('large', false, oversized);
    expect(loads).toBe(4);
  });

  it('computes a quoted strong SHA-1 entity tag', () => {
    const computeImageEntityTag = imageProxyModule.computeImageEntityTag as (
      body: Buffer,
    ) => string;
    expect(computeImageEntityTag(Buffer.from('bytes'))).toBe(
      '"a17c9aaa61e80a1bf71d0d850af4e5baa9800bbd"',
    );
  });

  it('separates cached bytes by token while sharing an identical request', async () => {
    const fetchProxiedImageWithCache = imageProxyModule.fetchProxiedImage as (
      url: string,
      token: string,
      fetcher: ImageFetcher,
      cache: unknown,
    ) => Promise<unknown>;
    const cache = {
      getOrLoad: jest.fn(
        async (
          _key: string,
          _immutable: boolean,
          load: () => Promise<unknown>,
        ) => load(),
      ),
    };
    const fetcher: ImageFetcher = async (_url, headers) => ({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(headers.Authorization),
    });
    await fetchProxiedImageWithCache(
      'https://github.com/user-attachments/assets/a',
      'token-a',
      fetcher,
      cache,
    );
    await fetchProxiedImageWithCache(
      'https://github.com/user-attachments/assets/a',
      'token-b',
      fetcher,
      cache,
    );
    expect(cache.getOrLoad).toHaveBeenCalledTimes(2);
    expect(cache.getOrLoad.mock.calls[0][0]).not.toBe(
      cache.getOrLoad.mock.calls[1][0],
    );
  });
});
