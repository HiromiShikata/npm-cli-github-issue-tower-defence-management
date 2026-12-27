import { act, renderHook } from '@testing-library/react';
import type { ResourceCache } from '../lib/resourceCache';
import { useConsoleCaches } from './useConsoleCaches';
import { useConsoleResource } from './useConsoleResource';

class FakeResponse {
  readonly ok = true;
  readonly status = 200;

  constructor(private readonly responseBody: unknown) {}

  async json(): Promise<unknown> {
    return this.responseBody;
  }
}

const STORED_COMMENT = {
  id: 1,
  author: 'octocat',
  body: 'stored comment',
  createdAt: '2026-12-27T00:00:00Z',
};

const NETWORK_COMMENT = {
  id: 2,
  author: 'octocat',
  body: 'network comment',
  createdAt: '2026-12-27T00:01:00Z',
};

const installFakeCaches = (): Map<string, string> => {
  const entries = new Map<string, string>();
  const cache = {
    match: async (url: string) => {
      const body = entries.get(url);
      return body === undefined
        ? undefined
        : new FakeResponse(JSON.parse(body));
    },
    put: async (url: string, response: FakeResponse) => {
      entries.set(url, JSON.stringify(await response.json()));
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    writable: true,
    value: { open: async () => cache },
  });
  return entries;
};

const flushTimers = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

describe('useConsoleResource confirmation after a network answer', () => {
  const originalResponse = globalThis.Response;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      writable: true,
      value: FakeResponse,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      writable: true,
      value: originalResponse,
    });
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
  });

  const resourceCases = [
    {
      name: 'comments',
      path: 'comments',
      stored: { comments: [STORED_COMMENT] },
      network: { comments: [NETWORK_COMMENT] },
      fallback: [] as (typeof STORED_COMMENT)[],
      getData: (data: unknown) =>
        (data as (typeof STORED_COMMENT)[]).map((comment) => comment.body),
    },
    {
      name: 'body',
      path: 'itembody',
      stored: { body: 'stored body' },
      network: { body: 'network body' },
      fallback: '',
      getData: (data: unknown) => data,
    },
  ] as const;

  it.each(resourceCases)(
    '$name replaces the stored copy and confirms it when the network answers',
    async ({ name, path, stored, network, fallback, getData }) => {
      const entries = installFakeCaches();
      const itemUrl = `https://github.com/o/r/issues/confirmation-${name}`;
      const cacheUrl = `/api/${path}?url=${encodeURIComponent(itemUrl)}`;
      entries.set(cacheUrl, JSON.stringify(stored));
      const fetchMock = jest.fn(
        () =>
          new Promise<FakeResponse>((resolve) => {
            setTimeout(() => resolve(new FakeResponse(network)), 100);
          }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const { result } = renderHook(() => {
        const caches = useConsoleCaches();
        const resourceCache = (path === 'comments'
          ? caches.comments
          : caches.body) as unknown as ResourceCache<unknown>;
        return useConsoleResource(resourceCache, itemUrl, itemUrl, fallback);
      });

      await flushTimers(0);
      expect({
        data: getData(result.current.data),
        isUnconfirmedCopy: result.current.isUnconfirmedCopy,
      }).toEqual({
        data: getData(path === 'comments' ? [STORED_COMMENT] : 'stored body'),
        isUnconfirmedCopy: true,
      });

      await flushTimers(100);
      expect({
        data: getData(result.current.data),
        isUnconfirmedCopy: result.current.isUnconfirmedCopy,
      }).toEqual({
        data: getData(path === 'comments' ? [NETWORK_COMMENT] : 'network body'),
        isUnconfirmedCopy: false,
      });

      await flushTimers(60000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(resourceCases)(
    '$name keeps the stored copy unconfirmed when the network fails',
    async ({ name, path, stored, fallback, getData }) => {
      const entries = installFakeCaches();
      const itemUrl = `https://github.com/o/r/issues/failure-${name}`;
      const cacheUrl = `/api/${path}?url=${encodeURIComponent(itemUrl)}`;
      entries.set(cacheUrl, JSON.stringify(stored));
      const fetchMock = jest.fn(
        () =>
          new Promise<never>((_resolve, reject) => {
            setTimeout(() => reject(new TypeError('Failed to fetch')), 100);
          }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const { result } = renderHook(() => {
        const caches = useConsoleCaches();
        const resourceCache = (path === 'comments'
          ? caches.comments
          : caches.body) as unknown as ResourceCache<unknown>;
        return useConsoleResource(resourceCache, itemUrl, itemUrl, fallback);
      });

      await flushTimers(100);
      expect({
        data: getData(result.current.data),
        isUnconfirmedCopy: result.current.isUnconfirmedCopy,
      }).toEqual({
        data: getData(path === 'comments' ? [STORED_COMMENT] : 'stored body'),
        isUnconfirmedCopy: true,
      });
    },
  );
});
