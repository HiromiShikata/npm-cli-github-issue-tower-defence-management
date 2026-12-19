import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type GlobalWithMessaging = {
  MessagePort?: unknown;
  MessageChannel?: unknown;
};

(globalThis as GlobalWithMessaging).MessagePort = MessagePort;
(globalThis as GlobalWithMessaging).MessageChannel = MessageChannel;

const UndiciResponse = (() => {
  try {
    return (require('undici') as { Response: typeof Response }).Response;
  } catch {
    return globalThis.Response;
  }
})();

const swSourceCode = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf-8',
);

type FakeFetchRequest = {
  method: string;
  url: string;
  mode: string;
};

type FetchListenerEvent = {
  request: FakeFetchRequest;
  respondWith: jest.Mock;
  waitUntil: jest.Mock;
};

type CacheKeyable = FakeFetchRequest | string;

type MockCacheEntry = {
  store: Map<string, unknown>;
  put: jest.Mock;
  match: jest.Mock;
  keys: jest.Mock;
  delete: jest.Mock;
};

type ServiceWorkerListeners = Partial<
  Record<'install' | 'activate' | 'fetch' | 'message', (event: unknown) => void>
>;

type SwHarness = {
  listeners: ServiceWorkerListeners;
  getCacheEntry: (cacheName: string) => MockCacheEntry;
  mockFetch: jest.Mock;
};

function cacheKeyFor(key: CacheKeyable): string {
  return typeof key === 'string' ? key : key.url;
}

function createSwHarness(): SwHarness {
  const listeners: ServiceWorkerListeners = {};
  const namedCaches = new Map<string, MockCacheEntry>();

  function getCacheEntry(cacheName: string): MockCacheEntry {
    const existingEntry = namedCaches.get(cacheName);
    if (existingEntry !== undefined) {
      return existingEntry;
    }
    const store = new Map<string, unknown>();
    const entry: MockCacheEntry = {
      store,
      put: jest.fn(async (key: CacheKeyable, response: unknown) => {
        store.set(cacheKeyFor(key), response);
      }),
      match: jest.fn((key: CacheKeyable) =>
        Promise.resolve(store.get(cacheKeyFor(key))),
      ),
      keys: jest.fn(async () =>
        Array.from(store.keys(), (key) => ({
          url: new URL(key, 'http://localhost').href,
        })),
      ),
      delete: jest.fn(async (key: CacheKeyable) =>
        store.delete(cacheKeyFor(key)),
      ),
    };
    namedCaches.set(cacheName, entry);
    return entry;
  }

  const cacheStorage = {
    open: jest.fn((cacheName: string) =>
      Promise.resolve(getCacheEntry(cacheName)),
    ),
  };
  const mockFetch = jest.fn();
  const sandbox = vm.createContext({
    self: {
      addEventListener: (
        eventName: 'install' | 'activate' | 'fetch' | 'message',
        handler: (event: unknown) => void,
      ) => {
        listeners[eventName] = handler;
      },
      location: { origin: 'http://localhost' },
      clients: {
        claim: jest.fn(),
        matchAll: jest.fn(() => Promise.resolve([])),
      },
      skipWaiting: jest.fn(),
    },
    caches: cacheStorage,
    fetch: mockFetch,
    URL,
    Response: UndiciResponse,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSourceCode, sandbox);

  return { listeners, getCacheEntry, mockFetch };
}

function dispatchFetchEvent(
  harness: SwHarness,
  request: FakeFetchRequest,
): FetchListenerEvent {
  const waitUntilPromises: Promise<unknown>[] = [];
  const event: FetchListenerEvent = {
    request,
    respondWith: jest.fn(),
    waitUntil: jest.fn((promise: Promise<unknown>) => {
      waitUntilPromises.push(promise);
    }),
  };
  const handler = harness.listeners.fetch;
  if (handler === undefined) {
    throw new Error('sw.js did not register a fetch listener');
  }
  handler(event);
  const responseCall = event.respondWith.mock.calls[0];
  if (responseCall !== undefined) {
    const responsePromise = responseCall[0] as Promise<unknown>;
    responseCall[0] = responsePromise.then(
      async (response) => {
        await Promise.allSettled(waitUntilPromises);
        return response;
      },
      async (error) => {
        await Promise.allSettled(waitUntilPromises);
        throw error;
      },
    );
  }
  return event;
}

async function flushMicrotasks(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve();
  }
}

describe('sw.js image trim window', () => {
  it('keeps newly stored unprotected images while evicting the oldest entries', async () => {
    const harness = createSwHarness();
    const imageCache = harness.getCacheEntry('console-image-v1');
    const oldKeys = Array.from(
      { length: 300 },
      (_, index) => `${'http://localhost'}/api/img?url=old-${index}`,
    );
    for (const key of oldKeys) {
      imageCache.store.set(key, new UndiciResponse('old'));
    }
    harness.mockFetch.mockImplementation(() =>
      Promise.resolve(
        new UndiciResponse('new', { headers: { 'content-type': 'image/png' } }),
      ),
    );

    const newKeys: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const imageUrl = `https://github.com/user-attachments/assets/new-${index}`;
      const request: FakeFetchRequest = {
        method: 'GET',
        url: `${'http://localhost'}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
        mode: 'cors',
      };
      newKeys.push(
        `${'http://localhost'}/api/img?url=${encodeURIComponent(imageUrl)}&repo=acme%2Frepo`,
      );
      const event = dispatchFetchEvent(harness, request);
      await event.respondWith.mock.calls[0][0];
      await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
      await flushMicrotasks();
    }

    expect(newKeys.every((key) => imageCache.store.has(key))).toBe(true);
    expect(
      oldKeys.slice(0, 30).every((key) => !imageCache.store.has(key)),
    ).toBe(true);
    expect(oldKeys.slice(30).every((key) => imageCache.store.has(key))).toBe(
      true,
    );
  });
});
