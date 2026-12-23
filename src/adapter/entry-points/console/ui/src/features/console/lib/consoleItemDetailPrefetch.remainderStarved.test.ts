import {
  createConsoleApiClient,
  hasLocalItemDetailCopy,
  hasLocalItemEssentialsCopy,
  readLocalItemMarkdownSources,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetcher,
  type ItemDetailSignatureStore,
  itemDetailTargetsFromListPayload,
} from './consoleItemDetailPrefetch';
import { serverErrorRetryDelayMs } from './consoleServerErrorRetry';

class FakeResponse {
  readonly body: string;
  readonly ok = true;
  readonly status = 200;
  constructor(body: string) {
    this.body = body;
  }
  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const createDeviceStorage = () => {
  const entries = new Map<string, string>();
  const signatureStorage = new Map<string, string>();
  const cache = {
    match: async (url: string) =>
      entries.has(url) ? new FakeResponse(entries.get(url) ?? '') : undefined,
    put: async (url: string, response: FakeResponse) => {
      entries.set(url, response.body);
    },
  };
  const signatureStore: ItemDetailSignatureStore = {
    load: () => Object.fromEntries(signatureStorage.entries()),
    save: (signatures) => {
      signatureStorage.clear();
      for (const [key, value] of Object.entries(signatures)) {
        signatureStorage.set(key, value);
      }
    },
  };
  return { cache, signatureStore, signatureStorage };
};

const listPayload = (updatedAtByNumber: Record<number, string>) => ({
  items: Object.entries(updatedAtByNumber).map(([number, updatedAt]) => ({
    url: `https://github.com/o/r/issues/${number}`,
    number: Number(number),
    title: `item ${number}`,
    status: 'Todo',
    isPr: false,
    updatedAt,
    relatedOpenPullRequestUrls: [],
  })),
  stories: [],
});

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const openPage = (
  device: ReturnType<typeof createDeviceStorage>,
  options: {
    failBodyWith?: number;
    onMarkdownFetched?: (itemUrl: string, sources: string[]) => void;
  } = {},
): { prefetcher: ItemDetailPrefetcher; requested: string[] } => {
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    if (url.startsWith('/api/issuetitle')) {
      return new Promise<never>(() => undefined);
    }
    if (url.startsWith('/api/itembody') && options.failBodyWith !== undefined) {
      return {
        ok: false,
        status: options.failBodyWith,
        json: async () => ({ error: 'failed' }),
      } as unknown as Response;
    }
    return new FakeResponse(
      url.startsWith('/api/comments') ? '{"comments":[]}' : '{"body":"b"}',
    );
  }) as unknown as typeof fetch;
  const prefetcher = createItemDetailPrefetcher({
    client: createConsoleApiClient({ localCopyFallback: false }),
    signatureStore: device.signatureStore,
    hasLocalCopy: hasLocalItemDetailCopy,
    hasLocalEssentialsCopy: hasLocalItemEssentialsCopy,
    concurrency: 4,
    onNetworkFailure: () => undefined,
    onMarkdownFetched: options.onMarkdownFetched,
    readLocalMarkdownSources: (target) =>
      readLocalItemMarkdownSources(target.url),
  });
  return { prefetcher, requested };
};

const countRequests = (requested: string[], prefix: string): number =>
  requested.filter((url) => url.startsWith(prefix)).length;

describe('item detail prefetch when the remainder stage never completes', () => {
  const originalFetch = globalThis.fetch;
  const originalResponse = globalThis.Response;
  let device: ReturnType<typeof createDeviceStorage>;

  beforeEach(() => {
    device = createDeviceStorage();
    Object.defineProperty(globalThis, 'Response', {
      value: FakeResponse,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'caches', {
      value: { open: async () => device.cache },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, 'Response', {
      value: originalResponse,
      configurable: true,
      writable: true,
    });
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
  });

  it('does not store the signature of an item whose body request failed', async () => {
    jest.useFakeTimers();
    const first = openPage(device, { failBodyWith: 500 });
    try {
      await first.prefetcher.enqueue(
        itemDetailTargetsFromListPayload(
          listPayload({ 1: '2026-12-18T00:00:00Z' }),
          null,
        ),
      );
      await jest.advanceTimersByTimeAsync(0);
      const retryCount = 4;
      for (
        let failureCount = 1;
        failureCount <= retryCount;
        failureCount += 1
      ) {
        await jest.advanceTimersByTimeAsync(
          serverErrorRetryDelayMs(failureCount),
        );
      }
      first.prefetcher.flush();

      expect({
        bodyAttempted: first.requested.filter((url) =>
          url.startsWith('/api/itembody'),
        ).length,
        stored: Object.keys(device.signatureStore.load()),
      }).toEqual({
        bodyAttempted: 1 + retryCount,
        stored: [],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('redelivers the stored body and comments of an unchanged item whose remaining resources never completed', async () => {
    const first = openPage(device);
    await first.prefetcher.enqueue(
      itemDetailTargetsFromListPayload(
        listPayload({ 1: '2026-12-18T00:00:00Z' }),
        null,
      ),
    );
    for (let index = 0; index < 100; index += 1) await tick();
    first.prefetcher.flush();

    const delivered: { url: string; sources: string[] }[] = [];
    const second = openPage(device, {
      onMarkdownFetched: (url, sources) => delivered.push({ url, sources }),
    });
    await second.prefetcher.enqueue(
      itemDetailTargetsFromListPayload(
        listPayload({ 1: '2026-12-18T00:00:00Z' }),
        null,
      ),
    );
    for (let index = 0; index < 100; index += 1) await tick();

    expect({
      delivered: delivered.filter(
        (entry) => entry.url === 'https://github.com/o/r/issues/1',
      ),
      bodyRequests: second.requested.filter((url) =>
        url.startsWith('/api/itembody'),
      ),
    }).toEqual({
      delivered: [{ url: 'https://github.com/o/r/issues/1', sources: ['b'] }],
      bodyRequests: [],
    });
  });

  it('keeps stored bodies and comments of unchanged items across a hidden page and a reload', async () => {
    const first = openPage(device);
    await first.prefetcher.enqueue(
      itemDetailTargetsFromListPayload(
        listPayload({ 1: '2026-12-18T00:00:00Z', 2: '2026-12-18T01:00:00Z' }),
        null,
      ),
    );
    for (let index = 0; index < 200; index += 1) {
      if (countRequests(first.requested, '/api/comments') === 2) break;
      await tick();
    }
    for (let index = 0; index < 20; index += 1) await tick();
    first.prefetcher.flush();
    expect(device.signatureStorage.size).toBeGreaterThan(0);

    const second = openPage(device);
    await second.prefetcher.enqueue(
      itemDetailTargetsFromListPayload(
        listPayload({ 1: '2026-12-18T00:00:00Z', 2: '2026-12-19T02:00:00Z' }),
        null,
      ),
    );
    for (let index = 0; index < 200; index += 1) await tick();

    expect({
      unchangedBodyOrComments: second.requested.filter(
        (url) =>
          url.includes(encodeURIComponent('https://github.com/o/r/issues/1')) &&
          (url.startsWith('/api/itembody') || url.startsWith('/api/comments')),
      ),
      changedBodyRequests: second.requested.filter((url) =>
        url.startsWith('/api/itembody'),
      ),
    }).toEqual({
      unchangedBodyOrComments: [],
      changedBodyRequests: [
        `/api/itembody?url=${encodeURIComponent('https://github.com/o/r/issues/2')}`,
      ],
    });
  });
});
