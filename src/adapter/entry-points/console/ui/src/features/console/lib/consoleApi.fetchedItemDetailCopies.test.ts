import type { ConsoleComment } from '../logic/types';
import {
  consoleItemDetailCacheKeys,
  createConsoleApiClient,
  storeLocalItemDetailCopies,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

class FakeResponse {
  readonly body: string;

  constructor(body: string) {
    this.body = body;
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const itemUrl = 'https://github.com/o/r/issues/1';
const body = 'item body';
const comments: ConsoleComment[] = [
  {
    id: 1,
    author: 'octocat',
    body: 'comment body',
    createdAt: '2026-11-28T00:00:00Z',
  },
];

type PendingPut = {
  key: string;
  finish: () => void;
};

const installFakeCaches = (putPending = false) => {
  const entries = new Map<string, string>();
  const puts: string[] = [];
  const pendingPuts: PendingPut[] = [];
  const cache = {
    match: async (url: string) =>
      entries.has(url) ? new FakeResponse(entries.get(url) ?? '') : undefined,
    put: async (url: string, response: FakeResponse) => {
      puts.push(url);
      if (putPending) {
        await new Promise<void>((resolve) => {
          pendingPuts.push({
            key: url,
            finish: () => {
              entries.set(url, response.body);
              resolve();
            },
          });
        });
      } else {
        entries.set(url, response.body);
      }
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => cache },
    configurable: true,
    writable: true,
  });
  return { entries, puts, pendingPuts };
};

const removeFakeCaches = (): void => {
  Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
};

const flushPromises = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const installItemDetailFetch = (): void => {
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/itembody')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ body }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ comments }),
    };
  }) as unknown as typeof fetch;
};

describe('storeLocalItemDetailCopies', () => {
  const originalResponse = globalThis.Response;
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      value: FakeResponse,
      configurable: true,
      writable: true,
    });
  });

  afterAll(() => {
    Object.defineProperty(globalThis, 'Response', {
      value: originalResponse,
      configurable: true,
      writable: true,
    });
    removeFakeCaches();
  });

  afterEach(() => {
    removeFakeCaches();
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('claims each network write and resolves only after both pending writes finish', async () => {
    const { puts, pendingPuts } = installFakeCaches(true);
    installItemDetailFetch();
    const client = createConsoleApiClient({ localCopyFallback: false });

    await Promise.all([
      client.fetchItemBody(itemUrl),
      client.fetchComments(itemUrl),
    ]);
    await flushPromises();

    const stored = storeLocalItemDetailCopies(itemUrl, body, comments, {
      reuseNetworkWrite: true,
    });
    let settled = false;
    void stored.then(() => {
      settled = true;
    });
    await flushPromises();

    expect(puts).toEqual(
      consoleItemDetailCacheKeys(itemUrl, {
        isPr: false,
        loadsRelatedPullRequests: false,
      }).slice(0, 2),
    );
    expect(settled).toBe(false);

    pendingPuts.forEach(({ finish }) => {
      finish();
    });
    await stored;
    expect(settled).toBe(true);
  });

  it('writes both copies when no network write exists', async () => {
    const { puts } = installFakeCaches();

    await storeLocalItemDetailCopies(itemUrl, body, comments, {
      reuseNetworkWrite: true,
    });

    expect(puts).toEqual(
      consoleItemDetailCacheKeys(itemUrl, {
        isPr: false,
        loadsRelatedPullRequests: false,
      }).slice(0, 2),
    );
  });

  it('writes both copies again after an earlier claim has completed', async () => {
    const { puts } = installFakeCaches();
    installItemDetailFetch();
    const client = createConsoleApiClient({ localCopyFallback: false });

    await Promise.all([
      client.fetchItemBody(itemUrl),
      client.fetchComments(itemUrl),
    ]);
    await flushPromises();
    await storeLocalItemDetailCopies(itemUrl, body, comments, {
      reuseNetworkWrite: true,
    });
    await storeLocalItemDetailCopies(itemUrl, body, comments, {
      reuseNetworkWrite: true,
    });

    const keys = consoleItemDetailCacheKeys(itemUrl, {
      isPr: false,
      loadsRelatedPullRequests: false,
    }).slice(0, 2);
    expect(puts).toEqual([...keys, ...keys]);
  });

  it('writes both copies without reusing unclaimed network writes', async () => {
    const { puts } = installFakeCaches();
    installItemDetailFetch();
    const client = createConsoleApiClient({ localCopyFallback: false });

    await Promise.all([
      client.fetchItemBody(itemUrl),
      client.fetchComments(itemUrl),
    ]);
    await flushPromises();
    await storeLocalItemDetailCopies(itemUrl, body, comments);

    const keys = consoleItemDetailCacheKeys(itemUrl, {
      isPr: false,
      loadsRelatedPullRequests: false,
    }).slice(0, 2);
    expect(puts).toEqual([...keys, ...keys]);
  });

  it('fetchItemEssentials reuses each network write once', async () => {
    const { puts } = installFakeCaches();
    installItemDetailFetch();
    const target: ItemDetailPrefetchTarget = {
      url: itemUrl,
      isPr: false,
      loadsRelatedPullRequests: false,
      signature: 'signature',
    };
    const prefetcher = createItemDetailPrefetcher({
      client: createConsoleApiClient({ localCopyFallback: false }),
      signatureStore: { load: () => ({}), save: () => undefined },
      hasLocalCopy: async () => false,
      concurrency: 4,
      onNetworkFailure: () => undefined,
    });

    await prefetcher.enqueue([target]);
    while (prefetcher.pendingCount() > 0) {
      await flushPromises();
    }

    const [itemBodyKey, commentsKey] = consoleItemDetailCacheKeys(itemUrl, {
      isPr: false,
      loadsRelatedPullRequests: false,
    });
    expect(puts.filter((key) => key === itemBodyKey)).toHaveLength(1);
    expect(puts.filter((key) => key === commentsKey)).toHaveLength(1);
  });
});
