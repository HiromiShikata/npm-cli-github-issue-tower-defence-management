import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

const SW_PATH = path.join(__dirname, '../public/sw.js');
const swSource = fs.readFileSync(SW_PATH, 'utf8');

Object.assign(globalThis, { MessagePort, MessageChannel });

const {
  Response: UndiciResponse,
}: { Response: typeof globalThis.Response } = require('undici');

const origin = 'http://localhost';
const itemUrl = 'https://github.com/owner/repo/issues/1';

type FetchEvent = {
  request: { method: string; mode: string; url: string };
  respondWith: jest.Mock;
  waitUntil: jest.Mock;
};

type FetchListener = (event: FetchEvent) => void;

type Harness = {
  fetchListener: () => FetchListener;
  fetchMock: jest.Mock;
  waitUntilPromises: Promise<unknown>[];
};

const requestUrlOf = (request: unknown): string =>
  typeof request === 'string'
    ? request
    : typeof request === 'object' &&
        request !== null &&
        'url' in request &&
        typeof request.url === 'string'
      ? request.url
      : '';

const createCacheStorage = () => {
  const stores = new Map<string, Map<string, unknown>>();
  return {
    open: async (name: string) => {
      let store = stores.get(name);
      if (store === undefined) {
        store = new Map<string, unknown>();
        stores.set(name, store);
      }
      const entries = store;
      return {
        put: async (request: unknown, response: unknown) => {
          entries.set(requestUrlOf(request), response);
        },
        match: async (request: unknown) => entries.get(requestUrlOf(request)),
        delete: async (request: unknown) =>
          entries.delete(requestUrlOf(request)),
        keys: async () => [...entries.keys()].map((url) => ({ url })),
      };
    },
  };
};

const createHarness = (fetchMock: jest.Mock): Harness => {
  const listeners: Record<string, FetchListener> = {};
  const waitUntilPromises: Promise<unknown>[] = [];
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (type: string, listener: FetchListener) => {
        listeners[type] = listener;
      },
      clients: { matchAll: async () => [] },
    },
    caches: createCacheStorage(),
    fetch: fetchMock,
    URL,
    Response: UndiciResponse,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSource, context);
  return {
    fetchListener: () => listeners.fetch,
    fetchMock,
    waitUntilPromises,
  };
};

const proxyUrl = (source: string): string =>
  `${origin}/api/img?url=${encodeURIComponent(source)}&itemUrl=${encodeURIComponent(itemUrl)}`;

// Dispatches one image request through the service worker's fetch listener
// and waits for every promise it handed to waitUntil (cache writes included).
const requestImage = async (
  harness: Harness,
  source: string,
): Promise<PromiseSettledResult<Response>> => {
  const event: FetchEvent = {
    request: { method: 'GET', mode: 'cors', url: proxyUrl(source) },
    respondWith: jest.fn(),
    waitUntil: jest.fn((promise: Promise<unknown>) => {
      harness.waitUntilPromises.push(promise);
    }),
  };
  harness.fetchListener()(event);
  const [responsePromise] = event.respondWith.mock.calls[0] as [
    Promise<Response>,
  ];
  const [outcome] = await Promise.allSettled([responsePromise]);
  await Promise.allSettled(harness.waitUntilPromises.splice(0));
  return outcome;
};

const imageResponse = (bytes: number[]): Response =>
  new UndiciResponse(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });

const readBytes = async (response: Response): Promise<number[]> =>
  Array.from(new Uint8Array(await response.arrayBuffer()));

describe('service worker image requests across a console server restart', () => {
  // Both cases go through the image branch of sw.js: an immutable GitHub
  // attachment is cache-first, an avatar image is network-first with the
  // cache as fallback. Each case fails once with a network error (server
  // unreachable), then succeeds on the next attempt (server reachable again).
  it.each([
    {
      name: 'immutable attachment',
      source: 'https://github.com/user-attachments/assets/restart-retry-1',
    },
    {
      name: 'avatar image',
      source: 'https://avatars.githubusercontent.com/u/1?v=4',
    },
  ])(
    'does not drop a $name that failed while the server was unreachable and fetches it again once reachable',
    async ({ source }) => {
      const networkError = new TypeError('fetch failed');
      const fetchMock = jest
        .fn()
        .mockRejectedValueOnce(networkError)
        .mockResolvedValueOnce(imageResponse([1, 2, 3]));
      const harness = createHarness(fetchMock);

      const unreachable = await requestImage(harness, source);
      expect(unreachable).toEqual({ status: 'rejected', reason: networkError });

      const reachable = await requestImage(harness, source);
      expect(reachable.status).toBe('fulfilled');
      if (reachable.status !== 'fulfilled') return;
      expect(reachable.value.status).toBe(200);
      expect(await readBytes(reachable.value)).toEqual([1, 2, 3]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('does not refetch an immutable image after it succeeded', async () => {
    const source =
      'https://github.com/user-attachments/assets/restart-cached-1';
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(imageResponse([9, 8, 7]))
      .mockRejectedValue(new TypeError('fetch failed'));
    const harness = createHarness(fetchMock);

    const first = await requestImage(harness, source);
    expect(first.status).toBe('fulfilled');
    if (first.status !== 'fulfilled') return;
    expect(await readBytes(first.value)).toEqual([9, 8, 7]);

    const second = await requestImage(harness, source);
    expect(second.status).toBe('fulfilled');
    if (second.status !== 'fulfilled') return;
    expect(await readBytes(second.value)).toEqual([9, 8, 7]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
