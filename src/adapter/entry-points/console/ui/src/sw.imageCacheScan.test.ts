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

type FetchRequest = {
  method: string;
  url: string;
  mode: string;
};

type CacheEntry = {
  store: Map<string, unknown>;
  match: jest.Mock;
  put: jest.Mock;
  delete: jest.Mock;
  keys: jest.Mock;
};

type FetchEvent = {
  respondWith: jest.Mock;
  waitUntil: jest.Mock;
};

const swSourceCode = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf-8',
);

function requestKey(request: FetchRequest | string): string {
  return typeof request === 'string' ? request : request.url;
}

function createHarness(): {
  listeners: Record<string, (event: unknown) => void>;
  fetch: jest.Mock;
  imageCache: CacheEntry;
  waitForFirstEviction: Promise<void>;
  releaseFirstEviction: () => void;
} {
  const listeners: Record<string, (event: unknown) => void> = {};
  let markFirstEvictionStarted: () => void = () => undefined;
  const waitForFirstEviction = new Promise<void>((resolve) => {
    markFirstEvictionStarted = resolve;
  });
  let releaseFirstEviction: () => void = () => undefined;
  const firstEvictionRelease = new Promise<void>((resolve) => {
    releaseFirstEviction = resolve;
  });
  const createCache = (): CacheEntry => {
    const store = new Map<string, unknown>();
    const cache: CacheEntry = {
      store,
      match: jest.fn((request: FetchRequest | string) =>
        Promise.resolve(store.get(requestKey(request))),
      ),
      put: jest.fn(
        async (request: FetchRequest | string, response: unknown) => {
          store.set(requestKey(request), response);
        },
      ),
      delete: jest.fn(async (request: FetchRequest | string) => {
        if (cache.delete.mock.calls.length === 1) {
          markFirstEvictionStarted();
          await firstEvictionRelease;
        }
        return store.delete(requestKey(request));
      }),
      keys: jest.fn(async () => Array.from(store.keys(), (url) => ({ url }))),
    };
    return cache;
  };
  const imageCache = createCache();
  // The pins cache is separate and empty so pin hydration follows the production cache boundary.
  const pinsCache = createCache();
  const fetch = jest.fn();
  const cachesByName = new Map<string, CacheEntry>([
    ['console-image-v1', imageCache],
    ['console-image-pins-v1', pinsCache],
  ]);
  const cacheStorage = {
    open: jest.fn((name: string) => {
      let cache = cachesByName.get(name);
      if (cache === undefined) {
        cache = createCache();
        cachesByName.set(name, cache);
      }
      return Promise.resolve(cache);
    }),
  };
  const mockSelf = {
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      listeners[type] = handler;
    },
    location: { origin: 'http://localhost' },
    clients: {
      matchAll: jest.fn(() => Promise.resolve([])),
      claim: jest.fn(),
    },
    skipWaiting: jest.fn(),
  };
  const sandbox = vm.createContext({
    self: mockSelf,
    caches: cacheStorage,
    fetch,
    URL,
    Response: UndiciResponse,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSourceCode, sandbox);
  return {
    listeners,
    fetch,
    imageCache,
    waitForFirstEviction,
    releaseFirstEviction,
  };
}

function dispatchFetch(
  handler: (event: unknown) => void,
  request: FetchRequest,
): { response: Promise<unknown>; waitUntil: Promise<unknown>[] } {
  const waitUntil: Promise<unknown>[] = [];
  const event: FetchEvent & { request: FetchRequest } = {
    request,
    respondWith: jest.fn(),
    waitUntil: jest.fn((promise: Promise<unknown>) => waitUntil.push(promise)),
  };
  handler(event);
  return {
    response: event.respondWith.mock.calls[0][0],
    waitUntil,
  };
}

function imageRequest(imageNumber: number): FetchRequest {
  const imageUrl = `https://github.com/user-attachments/assets/image-${imageNumber}`;
  return {
    method: 'GET',
    url: `http://localhost/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=${encodeURIComponent('https://github.com/acme/repo/issues/1')}`,
    mode: 'cors',
  };
}

function imageCacheKey(imageNumber: number): string {
  const requestUrl = new URL(imageRequest(imageNumber).url);
  return new URL(
    `/api/img?url=${encodeURIComponent(requestUrl.searchParams.get('url') ?? '')}&repo=${encodeURIComponent('acme/repo')}`,
    requestUrl.origin,
  ).href;
}

describe('sw.js image cache scan behavior', () => {
  it('does not rescan the image cache for stores overlapping a trim', async () => {
    const harness = createHarness();
    for (let imageNumber = 0; imageNumber < 300; imageNumber += 1) {
      harness.imageCache.store.set(
        imageCacheKey(imageNumber),
        new UndiciResponse('seed', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    harness.fetch.mockImplementation(async (request: FetchRequest) => {
      const imageNumber = new URL(request.url).searchParams.get('url');
      return new UndiciResponse(imageNumber, {
        headers: { 'content-type': 'image/png' },
      });
    });
    const handler = harness.listeners.fetch;
    if (handler === undefined) {
      throw new Error('sw.js did not register a fetch listener');
    }

    const firstStore = dispatchFetch(handler, imageRequest(300));
    await firstStore.response;
    await harness.waitForFirstEviction;

    const secondStore = dispatchFetch(handler, imageRequest(301));
    await secondStore.response;
    harness.releaseFirstEviction();
    await Promise.all([...firstStore.waitUntil, ...secondStore.waitUntil]);

    expect(harness.imageCache.keys).toHaveBeenCalledTimes(1);
  });
});
