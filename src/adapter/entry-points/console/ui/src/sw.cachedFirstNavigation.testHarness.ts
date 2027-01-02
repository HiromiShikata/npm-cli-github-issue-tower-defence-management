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

import { Response as UndiciResponse } from 'undici';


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
  add: jest.Mock;
  keys: jest.Mock;
  delete: jest.Mock;
};

type MockCacheStorage = {
  open: jest.Mock;
  match: jest.Mock;
  keys: jest.Mock;
  delete: jest.Mock;
};

type ServiceWorkerListeners = Partial<
  Record<'install' | 'activate' | 'fetch' | 'message', (event: unknown) => void>
>;

type SwHarness = {
  listeners: ServiceWorkerListeners;
  mockCacheStorage: MockCacheStorage;
  mockFetch: jest.Mock;
  mockClients: { matchAll: jest.Mock };
  liveClientIds: Set<string>;
  getCacheEntry: (cacheName: string) => MockCacheEntry;
  seedCacheEntry: (
    cacheName: string,
    key: CacheKeyable,
    response: unknown,
  ) => void;
};

const CONSOLE_FEATURE_FLAGS_GLOBAL = '__CONSOLE_FEATURE_FLAGS__';

function cacheKeyFor(key: CacheKeyable): string {
  return typeof key === 'string' ? key : key.url;
}

function createMockCacheStorage(): {
  cacheStorage: MockCacheStorage;
  getCacheEntry: (cacheName: string) => MockCacheEntry;
  seedCacheEntry: (
    cacheName: string,
    key: CacheKeyable,
    response: unknown,
  ) => void;
} {
  const namedCaches = new Map<string, MockCacheEntry>();

  function getOrCreateCacheEntry(cacheName: string): MockCacheEntry {
    const existingEntry = namedCaches.get(cacheName);
    if (existingEntry !== undefined) {
      return existingEntry;
    }
    const store = new Map<string, unknown>();
    const awaitOperationTick: () => Promise<void> =
      cacheName === 'console-image-pins-v1'
        ? () => new Promise<void>((resolve) => setTimeout(resolve, 0))
        : () => Promise.resolve();
    const newEntry: MockCacheEntry = {
      store,
      put: jest.fn(async (key: CacheKeyable, response: unknown) => {
        await awaitOperationTick();
        store.set(cacheKeyFor(key), response);
        return undefined;
      }),
      match: jest.fn((key: CacheKeyable) =>
        Promise.resolve(store.get(cacheKeyFor(key))),
      ),
      add: jest.fn((key: CacheKeyable) => {
        store.set(cacheKeyFor(key), undefined);
        return Promise.resolve(undefined);
      }),
      keys: jest.fn(async () => {
        await awaitOperationTick();
        return Array.from(store.keys(), (key) => ({
          url: new URL(key, 'http://localhost').href,
        }));
      }),
      delete: jest.fn(async (request: CacheKeyable) => {
        await awaitOperationTick();
        const requestKey = cacheKeyFor(request);
        if (store.delete(requestKey)) {
          return true;
        }
        for (const storedKey of store.keys()) {
          if (new URL(storedKey, 'http://localhost').href === requestKey) {
            store.delete(storedKey);
            return true;
          }
        }
        return false;
      }),
    };
    namedCaches.set(cacheName, newEntry);
    return newEntry;
  }

  const cacheStorage: MockCacheStorage = {
    open: jest.fn((cacheName: string) =>
      Promise.resolve(getOrCreateCacheEntry(cacheName)),
    ),
    match: jest.fn((key: CacheKeyable) => {
      const targetKey = cacheKeyFor(key);
      for (const entry of namedCaches.values()) {
        if (entry.store.has(targetKey)) {
          return Promise.resolve(entry.store.get(targetKey));
        }
      }
      return Promise.resolve(undefined);
    }),
    keys: jest.fn(() => Promise.resolve(Array.from(namedCaches.keys()))),
    delete: jest.fn((cacheName: string) =>
      Promise.resolve(namedCaches.delete(cacheName)),
    ),
  };

  return {
    cacheStorage,
    getCacheEntry: getOrCreateCacheEntry,
    seedCacheEntry: (
      cacheName: string,
      key: CacheKeyable,
      response: unknown,
    ) => {
      getOrCreateCacheEntry(cacheName).store.set(cacheKeyFor(key), response);
    },
  };
}

function createSwHarness(options?: {
  sharedWith?: SwHarness;
  consoleCachedFirstNavigation?: boolean;
}): SwHarness {
  const listeners: ServiceWorkerListeners = {};
  const liveClientIds =
    options?.sharedWith === undefined
      ? new Set<string>()
      : options.sharedWith.liveClientIds;
  const mockClients = {
    claim: jest.fn(),
    matchAll: jest.fn(() =>
      Promise.resolve(Array.from(liveClientIds, (id) => ({ id }))),
    ),
  };
  const featureFlags =
    options?.consoleCachedFirstNavigation === undefined
      ? undefined
      : { consoleCachedFirstNavigation: options.consoleCachedFirstNavigation };
  const mockSelf = {
    addEventListener: (
      eventName: 'install' | 'activate' | 'fetch' | 'message',
      handler: (event: unknown) => void,
    ) => {
      listeners[eventName] = handler;
    },
    location: { origin: 'http://localhost' },
    clients: mockClients,
    skipWaiting: jest.fn(),
    ...(featureFlags === undefined
      ? {}
      : { [CONSOLE_FEATURE_FLAGS_GLOBAL]: featureFlags }),
  };
  const sharedWith = options?.sharedWith;
  const { cacheStorage, getCacheEntry, seedCacheEntry } =
    sharedWith === undefined
      ? createMockCacheStorage()
      : {
          cacheStorage: sharedWith.mockCacheStorage,
          getCacheEntry: sharedWith.getCacheEntry,
          seedCacheEntry: sharedWith.seedCacheEntry,
        };
  const mockFetch = jest.fn();

  const sandbox = vm.createContext({
    self: mockSelf,
    caches: cacheStorage,
    fetch: mockFetch,
    URL,
    Response: UndiciResponse,
    console,
    AbortController,
    MessageChannel,
    MessagePort,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSourceCode, sandbox);

  return {
    listeners,
    mockCacheStorage: cacheStorage,
    mockFetch,
    mockClients,
    liveClientIds,
    getCacheEntry,
    seedCacheEntry,
  };
}

function createFetchEvent(
  request: FakeFetchRequest,
  waitUntilPromises: Promise<unknown>[],
): FetchListenerEvent {
  return {
    request,
    respondWith: jest.fn(),
    waitUntil: jest.fn((promise: Promise<unknown>) => {
      waitUntilPromises.push(promise);
    }),
  };
}

function dispatchFetchEvent(
  harness: SwHarness,
  request: FakeFetchRequest,
): FetchListenerEvent {
  const waitUntilPromises: Promise<unknown>[] = [];
  const event = createFetchEvent(request, waitUntilPromises);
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

const SHELL_CACHE_NAME = 'console-shell-v1';
const ORIGIN = 'http://localhost';

export type { FakeFetchRequest, SwHarness };
export {
  createFetchEvent,
  createSwHarness,
  dispatchFetchEvent,
  flushMicrotasks,
  ORIGIN,
  SHELL_CACHE_NAME,
};
