import {
  type ImageFetcher,
  type ProxiedImageResult,
  computeImageEntityTag,
  createImageByteCache,
  fetchProxiedImage,
  isAllowedImageUrl,
  isImmutableImageUrl,
} from './consoleImageProxy';

const legacyGitHubAssetsUrl =
  'https://github.com/octo-org/octo-repo/assets/123456/0a07a387-df2a-4fb7-8adb-c1b98bce6526';

describe('isAllowedImageUrl', () => {
  it.each([
    ['https://github.com/user-attachments/assets/x', true],
    [legacyGitHubAssetsUrl, true],
    ['https://user-images.githubusercontent.com/1/2.png', true],
    ['https://private-user-images.githubusercontent.com/1/2.png', true],
    ['https://raw.githubusercontent.com/o/r/main/a.png', true],
    ['https://avatars.githubusercontent.com/u/1', true],
    ['https://objects.githubusercontent.com/a/b', true],
    ['https://release-assets.githubusercontent.com/a/b', true],
    ['https://camo.githubusercontent.com/a/b', true],
    ['https://media.githubusercontent.com/a/b', true],
    ['https://github.com/other/path', false],
    ['http://github.com/user-attachments/assets/x', false],
    ['https://evil.githubusercontent.com/x.png', false],
  ])('classifies allowed image URL %s as %s', (url, expected) => {
    expect(isAllowedImageUrl(url)).toBe(expected);
  });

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

  it('allows legacy github assets URLs', () => {
    expect(isAllowedImageUrl(legacyGitHubAssetsUrl)).toBe(true);
  });

  it('rejects arbitrary external hosts', () => {
    expect(isAllowedImageUrl('https://example.com/avatar.png')).toBe(false);
  });

  it('rejects non-https github paths outside user-attachments', () => {
    expect(isAllowedImageUrl('https://github.com/HiromiShikata/repo')).toBe(
      false,
    );
  });

  it.each([
    'https://github.com/owner/repo/issues/1',
    'https://github.com/owner/repo/assets/abc/x',
    'https://github.com/owner/assets/1/x',
    'https://github.com/owner/repo/assets/1/x/extra',
    'https://github.com/owner/repo/assets/1/x/',
    'http://github.com/owner/repo/assets/1/x',
  ])('rejects github URL with a non-legacy path: %s', (url) => {
    expect(isAllowedImageUrl(url)).toBe(false);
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

  it('passes the sanitized URL and fetch options to the default fetcher', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(Buffer.from([1]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    );

    await expect(
      fetchProxiedImage(
        'https://user:secret@github.com:443/user-attachments/assets/x?download=1#fragment',
        'gh-token-value',
      ),
    ).resolves.toEqual({
      ok: true,
      contentType: 'image/png',
      body: Buffer.from([1]),
    });
    expect(fetch).toHaveBeenCalledWith(
      'https://github.com/user-attachments/assets/x?download=1',
      expect.objectContaining({
        headers: { Authorization: 'token gh-token-value' },
        redirect: 'follow',
      }),
    );
  });

  it('forwards a legacy github assets URL to the fetcher with the token', async () => {
    const fetcher = jest.fn<ReturnType<ImageFetcher>, Parameters<ImageFetcher>>(
      async () => ({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from([1]),
      }),
    );

    await expect(
      fetchProxiedImage(legacyGitHubAssetsUrl, 'gh-token-value', fetcher),
    ).resolves.toEqual({
      ok: true,
      contentType: 'image/png',
      body: Buffer.from([1]),
    });
    expect(fetcher).toHaveBeenCalledWith(legacyGitHubAssetsUrl, {
      Authorization: 'token gh-token-value',
    });
  });

  it.each([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/avif',
    'IMAGE/PNG; charset=binary',
  ])('accepts raster content type %s', async (contentType) => {
    const result = await fetchProxiedImage(
      'https://github.com/user-attachments/assets/abc',
      'gh-token-value',
      async () => ({ status: 200, contentType, body: Buffer.from([1]) }),
    );

    expect(result).toEqual({
      ok: true,
      contentType,
      body: Buffer.from([1]),
    });
  });

  it.each<string | null>([
    'image/svg+xml',
    'text/html; charset=utf-8',
    'application/octet-stream',
    null,
  ])('rejects %s upstream content type', async (contentType) => {
    const result = await fetchProxiedImage(
      'https://github.com/user-attachments/assets/abc',
      'gh-token-value',
      async () => ({ status: 200, contentType, body: Buffer.from([1]) }),
    );

    expect(result).toEqual({
      ok: false,
      statusCode: 415,
      error: 'unsupported image content type',
    });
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

  it('passes through the upstream status for a non-2xx response', async () => {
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
      statusCode: 404,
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

  it('does not cache a rejected content type', async () => {
    const cache = createImageByteCache({
      maxTotalBytes: 100,
      maxEntryBytes: 100,
      immutableTtlMs: 100,
      mutableTtlMs: 100,
    });
    const fetcher = jest.fn<ReturnType<ImageFetcher>, Parameters<ImageFetcher>>(
      async () => ({
        status: 200,
        contentType: 'image/svg+xml',
        body: Buffer.from('<svg />'),
      }),
    );

    const first = await fetchProxiedImage(
      'https://github.com/user-attachments/assets/abc',
      'gh-token-value',
      fetcher,
      cache,
    );
    const second = await fetchProxiedImage(
      'https://github.com/user-attachments/assets/abc',
      'gh-token-value',
      fetcher,
      cache,
    );

    expect(first).toEqual(second);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects an upstream response that omits content type', async () => {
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
    expect(result).toEqual({
      ok: false,
      statusCode: 415,
      error: 'unsupported image content type',
    });
  });
});

describe('image cache contract', () => {
  const okResult = (text: string): ProxiedImageResult => ({
    ok: true,
    contentType: 'image/png',
    body: Buffer.from(text),
  });

  it.each([
    ['https://github.com/user-attachments/assets/a', true],
    [legacyGitHubAssetsUrl, true],
    ['https://user-images.githubusercontent.com/1/a.png', true],
    ['https://private-user-images.githubusercontent.com/1/a.png', true],
    ['https://raw.githubusercontent.com/o/r/main/a.png', false],
    ['https://avatars.githubusercontent.com/u/1', false],
    ['http://github.com/user-attachments/assets/a', false],
    ['garbage', false],
  ])('classifies immutable image URLs: %s', (url, expected) => {
    expect(isImmutableImageUrl(url)).toBe(expected);
  });

  it('shares concurrent loads and reuses successful results until their TTL expires', async () => {
    let now = 100;
    let loads = 0;
    const cache = createImageByteCache({
      maxTotalBytes: 100,
      maxEntryBytes: 100,
      immutableTtlMs: 10,
      mutableTtlMs: 1,
      now: () => now,
    });
    const load = async (): Promise<ProxiedImageResult> => {
      loads += 1;
      return okResult('bytes');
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

  it('expires a mutable entry after the mutable TTL', async () => {
    let now = 0;
    let loads = 0;
    const cache = createImageByteCache({
      maxTotalBytes: 100,
      maxEntryBytes: 100,
      immutableTtlMs: 1000,
      mutableTtlMs: 5,
      now: () => now,
    });
    const load = async (): Promise<ProxiedImageResult> => {
      loads += 1;
      return okResult('bytes');
    };
    await cache.getOrLoad('mutable', false, load);
    now = 4;
    await cache.getOrLoad('mutable', false, load);
    expect(loads).toBe(1);
    now = 6;
    await cache.getOrLoad('mutable', false, load);
    expect(loads).toBe(2);
  });

  it('does not cache failures or entries larger than the entry budget', async () => {
    const cache = createImageByteCache({
      maxTotalBytes: 10,
      maxEntryBytes: 2,
      immutableTtlMs: 100,
      mutableTtlMs: 100,
    });
    let loads = 0;
    const failure = async (): Promise<ProxiedImageResult> => {
      loads += 1;
      return { ok: false, statusCode: 502, error: 'upstream 500' };
    };
    await cache.getOrLoad('failure', false, failure);
    await cache.getOrLoad('failure', false, failure);
    expect(loads).toBe(2);
    const oversized = async (): Promise<ProxiedImageResult> => {
      loads += 1;
      return okResult('long');
    };
    await cache.getOrLoad('large', false, oversized);
    await cache.getOrLoad('large', false, oversized);
    expect(loads).toBe(4);
  });

  it('propagates a rejected load to every waiter and loads again next time', async () => {
    const cache = createImageByteCache({
      maxTotalBytes: 100,
      maxEntryBytes: 100,
      immutableTtlMs: 100,
      mutableTtlMs: 100,
    });
    let loads = 0;
    const rejecting = async (): Promise<ProxiedImageResult> => {
      loads += 1;
      throw new Error('boom');
    };
    const results = await Promise.allSettled([
      cache.getOrLoad('rejects', true, rejecting),
      cache.getOrLoad('rejects', true, rejecting),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
    ]);
    expect(loads).toBe(1);
    const recovered = await cache.getOrLoad('rejects', true, async () =>
      okResult('ok'),
    );
    expect(recovered.ok).toBe(true);
  });

  it('evicts the least recently used entries when the total budget is exceeded', async () => {
    const cache = createImageByteCache({
      maxTotalBytes: 6,
      maxEntryBytes: 6,
      immutableTtlMs: 1000,
      mutableTtlMs: 1000,
    });
    const loads: Record<string, number> = {};
    const loadOf = (key: string) => async (): Promise<ProxiedImageResult> => {
      loads[key] = (loads[key] ?? 0) + 1;
      return okResult('abc');
    };
    await cache.getOrLoad('a', true, loadOf('a'));
    await cache.getOrLoad('b', true, loadOf('b'));
    await cache.getOrLoad('a', true, loadOf('a'));
    await cache.getOrLoad('c', true, loadOf('c'));
    await cache.getOrLoad('a', true, loadOf('a'));
    await cache.getOrLoad('b', true, loadOf('b'));
    expect(loads).toEqual({ a: 1, b: 2, c: 1 });
  });

  it('computes a quoted strong SHA-1 entity tag', () => {
    expect(computeImageEntityTag(Buffer.from('bytes'))).toBe(
      '"daf529a73101c2be626b99fc6938163e7a27620b"',
    );
  });

  it('separates cached bytes by token while sharing an identical request', async () => {
    const cache = createImageByteCache({
      maxTotalBytes: 1000,
      maxEntryBytes: 1000,
      immutableTtlMs: 1000,
      mutableTtlMs: 1000,
    });
    const fetcher = jest.fn<ReturnType<ImageFetcher>, Parameters<ImageFetcher>>(
      async (_url, headers) => ({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from(headers.Authorization),
      }),
    );
    const url = 'https://github.com/user-attachments/assets/a';
    const first = await fetchProxiedImage(url, 'token-a', fetcher, cache);
    const sameToken = await fetchProxiedImage(url, 'token-a', fetcher, cache);
    const otherToken = await fetchProxiedImage(url, 'token-b', fetcher, cache);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(first).toEqual(sameToken);
    expect(otherToken.ok && otherToken.body.toString()).toBe('token token-b');
  });

  it('validates the URL before consulting the cache', async () => {
    const cache = createImageByteCache({
      maxTotalBytes: 1000,
      maxEntryBytes: 1000,
      immutableTtlMs: 1000,
      mutableTtlMs: 1000,
    });
    const fetcher = jest.fn<
      ReturnType<ImageFetcher>,
      Parameters<ImageFetcher>
    >();
    const result = await fetchProxiedImage(
      'https://example.com/a.png',
      'token',
      fetcher,
      cache,
    );
    expect(result).toEqual({
      ok: false,
      statusCode: 400,
      error: 'url not in allowed domain',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
