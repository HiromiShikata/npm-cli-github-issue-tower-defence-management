import {
  createConsoleApiClient,
  hasLocalItemDetailCopy,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailSignatureStore,
  itemDetailTargetsFromListPayload,
} from './consoleItemDetailPrefetch';

// Simulates the browser profile across page loads: Cache Storage and
// localStorage survive a reload, while the in-memory prefetcher does not.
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
  return { entries, cache, signatureStore };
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

const runPageLoad = async (
  device: ReturnType<typeof createDeviceStorage>,
  payload: unknown,
): Promise<string[]> => {
  const requested: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    return new FakeResponse(
      url.startsWith('/api/comments') ? '{"comments":[]}' : '{"body":"b"}',
    );
  }) as unknown as typeof fetch;
  try {
    const prefetcher = createItemDetailPrefetcher({
      client: createConsoleApiClient({ localCopyFallback: false }),
      signatureStore: device.signatureStore,
      hasLocalCopy: hasLocalItemDetailCopy,
      concurrency: 4,
      onNetworkFailure: () => undefined,
    });
    await prefetcher.enqueue(itemDetailTargetsFromListPayload(payload, null));
    for (let index = 0; index < 500 && prefetcher.pendingCount() > 0; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(prefetcher.pendingCount()).toBe(0);
  } finally {
    globalThis.fetch = originalFetch;
  }
  return requested;
};

describe('item detail prefetch across page loads', () => {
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
    Object.defineProperty(globalThis, 'Response', {
      value: originalResponse,
      configurable: true,
      writable: true,
    });
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
  });

  it('does not request the body or comments of unchanged items on a later page load', async () => {
    const payload = listPayload({ 1: '2026-12-18T00:00:00Z', 2: '2026-12-18T01:00:00Z' });

    const firstLoad = await runPageLoad(device, payload);
    expect(firstLoad.some((url) => url.startsWith('/api/itembody'))).toBe(true);

    const secondLoad = await runPageLoad(device, payload);
    expect(
      secondLoad.filter(
        (url) => url.startsWith('/api/itembody') || url.startsWith('/api/comments'),
      ),
    ).toEqual([]);
  });

  it('re-fetches only the item whose signature changed', async () => {
    await runPageLoad(
      device,
      listPayload({ 1: '2026-12-18T00:00:00Z', 2: '2026-12-18T01:00:00Z' }),
    );

    const requested = await runPageLoad(
      device,
      listPayload({ 1: '2026-12-18T00:00:00Z', 2: '2026-12-19T02:00:00Z' }),
    );

    const bodyRequests = requested.filter((url) => url.startsWith('/api/itembody'));
    expect(bodyRequests).toEqual([
      `/api/itembody?url=${encodeURIComponent('https://github.com/o/r/issues/2')}`,
    ]);
  });
});
