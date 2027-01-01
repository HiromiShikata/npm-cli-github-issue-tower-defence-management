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

import { isContentHashedAssetPath } from '../../staticAssetDelivery';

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

function createActivateEvent(): { waitUntil: jest.Mock } {
  return { waitUntil: jest.fn() };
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

describe('sw.js image proxy cache', () => {
  it('shares immutable images within a repository and isolates other repositories', async () => {
    const harness = createSwHarness();
    const imageUrl = 'https://github.com/user-attachments/assets/a';
    const request: FakeFetchRequest = {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2FAcme%2FRepo%2Fissues%2F1&k=token`,
      mode: 'cors',
    };
    const networkResponse = new UndiciResponse('image', {
      headers: { 'content-type': 'image/png' },
    });
    harness.mockFetch.mockResolvedValue(networkResponse);

    const event = dispatchFetchEvent(harness, request);
    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
    await flushMicrotasks();
    const imageCache = harness.getCacheEntry('console-image-v1');
    expect(
      imageCache.store.has(
        `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&repo=Acme%2FRepo`,
      ),
    ).toBe(true);

    const secondRequest = {
      ...request,
      url: `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2FAcme%2FRepo%2Fpull%2F2&k=other`,
    };
    const secondEvent = dispatchFetchEvent(harness, secondRequest);
    const cachedResponse = await secondEvent.respondWith.mock.calls[0][0];
    await expect(cachedResponse.text()).resolves.toBe('image');
    expect(harness.mockFetch).toHaveBeenCalledTimes(1);

    const otherRepositoryRequest = {
      ...request,
      url: `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2FAcme%2FOther%2Fissues%2F3&k=third`,
    };
    const otherRepositoryResponse = new UndiciResponse('other-repository');
    harness.mockFetch.mockResolvedValueOnce(otherRepositoryResponse);
    const otherRepositoryEvent = dispatchFetchEvent(
      harness,
      otherRepositoryRequest,
    );
    await expect(
      otherRepositoryEvent.respondWith.mock.calls[0][0],
    ).resolves.toBe(otherRepositoryResponse);
    expect(harness.mockFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['missing itemUrl', ''],
    ['malformed itemUrl', '&itemUrl=https%3A%2F%2Fexample.com%2Fissues%2F1'],
  ])(
    'passes through an image request with %s without caching',
    async (_name, itemUrl) => {
      const harness = createSwHarness();
      const request: FakeFetchRequest = {
        method: 'GET',
        url: `${ORIGIN}/api/img?url=${encodeURIComponent('https://github.com/user-attachments/assets/a')}${itemUrl}`,
        mode: 'cors',
      };
      const networkResponse = new UndiciResponse('image');
      harness.mockFetch.mockResolvedValue(networkResponse);

      const event = dispatchFetchEvent(harness, request);

      await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
        networkResponse,
      );
      expect(harness.getCacheEntry('console-image-v1').store.size).toBe(0);
    },
  );

  it('does not cache a non-ok image response or a rejected image fetch', async () => {
    const harness = createSwHarness();
    const request: FakeFetchRequest = {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fbad&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    };
    harness.mockFetch.mockResolvedValue(
      new UndiciResponse('bad', { status: 502 }),
    );
    const failureEvent = dispatchFetchEvent(harness, request);
    await expect(
      failureEvent.respondWith.mock.calls[0][0],
    ).resolves.toHaveProperty('status', 502);
    expect(harness.getCacheEntry('console-image-v1').store.size).toBe(0);

    harness.mockFetch.mockRejectedValue(new Error('offline'));
    const rejectedEvent = dispatchFetchEvent(harness, request);
    await expect(rejectedEvent.respondWith.mock.calls[0][0]).rejects.toThrow(
      'offline',
    );
    expect(harness.getCacheEntry('console-image-v1').store.size).toBe(0);
  });

  it('does not cache a successful SVG image response', async () => {
    const harness = createSwHarness();
    const request: FakeFetchRequest = {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent('https://github.com/user-attachments/assets/a')}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    };
    const networkResponse = new UndiciResponse('<svg />', {
      headers: { 'content-type': 'image/svg+xml' },
    });
    harness.mockFetch.mockResolvedValue(networkResponse);

    const event = dispatchFetchEvent(harness, request);
    const response = await event.respondWith.mock.calls[0][0];
    expect(response).toHaveProperty('status', 200);
    await expect(response.text()).resolves.toBe('<svg />');
    await flushMicrotasks();
    expect(harness.getCacheEntry('console-image-v1').store.size).toBe(0);
  });

  it('deletes a cached SVG response and fetches the network response', async () => {
    const harness = createSwHarness();
    const imageUrl = 'https://github.com/user-attachments/assets/a';
    const cacheKey = `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&repo=acme%2Frepo`;
    const cachedSvg = new UndiciResponse('<svg />', {
      headers: { 'content-type': 'image/svg+xml' },
    });
    harness.seedCacheEntry('console-image-v1', cacheKey, cachedSvg);
    const networkResponse = new UndiciResponse('png', {
      headers: { 'content-type': 'image/png' },
    });
    harness.mockFetch.mockResolvedValue(networkResponse);

    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    });
    const response = await event.respondWith.mock.calls[0][0];
    expect(response).toHaveProperty('status', 200);
    await expect(response.text()).resolves.toBe('png');
    await flushMicrotasks();
    expect(harness.getCacheEntry('console-image-v1').delete).toHaveBeenCalled();
    expect(harness.mockFetch).toHaveBeenCalledTimes(1);
  });

  it('returns a cached PNG response without fetching', async () => {
    const harness = createSwHarness();
    const imageUrl = 'https://github.com/user-attachments/assets/a';
    const cachedPng = new UndiciResponse('png', {
      headers: { 'content-type': 'image/png' },
    });
    harness.seedCacheEntry(
      'console-image-v1',
      `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&repo=acme%2Frepo`,
      cachedPng,
    );
    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    });

    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(cachedPng);
    expect(harness.mockFetch).not.toHaveBeenCalled();
  });

  it('caches a successful PNG response on a cache miss', async () => {
    const harness = createSwHarness();
    const imageUrl = 'https://github.com/user-attachments/assets/a';
    const networkResponse = new UndiciResponse('png', {
      headers: { 'content-type': 'image/png' },
    });
    harness.mockFetch.mockResolvedValue(networkResponse);
    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    });

    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
    await flushMicrotasks();
    expect(harness.getCacheEntry('console-image-v1').store.size).toBe(1);
  });

  it('caches a legacy github assets PNG response on a cache miss', async () => {
    const harness = createSwHarness();
    const imageUrl =
      'https://github.com/octo-org/octo-repo/assets/123456/0a07a387-df2a-4fb7-8adb-c1b98bce6526';
    const networkResponse = new UndiciResponse('png', {
      headers: { 'content-type': 'image/png' },
    });
    harness.mockFetch.mockResolvedValue(networkResponse);
    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    });

    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
    await flushMicrotasks();
    expect(harness.getCacheEntry('console-image-v1').store.size).toBe(1);
  });

  it('leaves a mutable image URL to the network without caching it', async () => {
    const harness = createSwHarness();
    const request: FakeFetchRequest = {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent('https://raw.githubusercontent.com/acme/repo/main/a.png')}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    };
    const networkResponse = new UndiciResponse('image');
    harness.mockFetch.mockResolvedValue(networkResponse);
    const event = dispatchFetchEvent(harness, request);
    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
    await flushMicrotasks();
    expect(harness.getCacheEntry('console-image-v1').store.size).toBe(0);
  });

  it('trims the image cache to 300 oldest-first entries', async () => {
    const harness = createSwHarness();
    const imageCache = harness.getCacheEntry('console-image-v1');
    for (let index = 0; index < 300; index += 1) {
      imageCache.store.set(
        `${ORIGIN}/api/img?url=old-${index}`,
        new UndiciResponse(String(index)),
      );
    }
    harness.mockFetch.mockResolvedValue(
      new UndiciResponse('new', {
        headers: { 'content-type': 'image/png' },
      }),
    );
    const request: FakeFetchRequest = {
      method: 'GET',
      url: `${ORIGIN}/api/img?url=${encodeURIComponent('https://github.com/user-attachments/assets/new-image')}&itemUrl=https%3A%2F%2Fgithub.com%2Facme%2Frepo%2Fissues%2F1`,
      mode: 'cors',
    };
    const event = dispatchFetchEvent(harness, request);
    await event.respondWith.mock.calls[0][0];
    await flushMicrotasks();
    expect(imageCache.store.size).toBeLessThanOrEqual(300);
    expect(imageCache.store.has(`${ORIGIN}/api/img?url=old-0`)).toBe(false);
  });
});

describe('sw.js cached-first navigation contract', () => {
  const navigationCases: { name: string; path: string }[] = [
    { name: 'the root route', path: '/' },
    { name: 'a project route', path: '/projects/some-project' },
  ];

  it.each(navigationCases)(
    '$name returns the cached shell without waiting for an unanswered network request',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockImplementation(() => new Promise(() => {}));
      const event = createFetchEvent(
        {
          method: 'GET',
          url: `${ORIGIN}${navigationPath}`,
          mode: 'navigate',
        },
        [],
      );
      const handler = harness.listeners.fetch;
      if (handler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }
      handler(event);

      const responsePromise = event.respondWith.mock
        .calls[0][0] as Promise<unknown>;
      const timeoutMarker = Symbol('network-timeout');
      const resolvedResponse = await Promise.race([
        responsePromise,
        new Promise<symbol>((resolve) =>
          setTimeout(() => resolve(timeoutMarker), 100),
        ),
      ]);

      expect(resolvedResponse).toBe(cachedShellResponse);
    },
  );

  const bundleRefreshCases: {
    name: string;
    failedBundlePath: string | null;
    expectedShellBody: string;
  }[] = [
    {
      name: 'all referenced bundles are fetched successfully',
      failedBundlePath: null,
      expectedShellBody:
        '<!doctype html><script src="/assets/index-NEWHASH1.js"></script><script src="/assets/index-NEWHASH2.js"></script>',
    },
    {
      name: 'one referenced bundle fails to fetch',
      failedBundlePath: '/assets/index-NEWHASH2.js',
      expectedShellBody: 'previous-shell',
    },
  ];

  it.each(bundleRefreshCases)(
    'updates the shell atomically when $name',
    async ({ failedBundlePath, expectedShellBody }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const previousShell = new UndiciResponse('previous-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', previousShell);
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        '/assets/previous.js',
        new UndiciResponse('previous-bundle'),
      );
      const refreshedShellBody =
        '<!doctype html><script src="/assets/index-NEWHASH1.js"></script><script src="/assets/index-NEWHASH2.js"></script>';
      const bundleResponses = new Map<string, UndiciResponse>([
        [`${ORIGIN}/assets/index-NEWHASH1.js`, new UndiciResponse('new-a')],
        [`${ORIGIN}/assets/index-NEWHASH2.js`, new UndiciResponse('new-b')],
      ]);
      harness.mockFetch.mockImplementation((input: unknown) => {
        const requestUrl = String(input);
        if (
          requestUrl === `${ORIGIN}/assets/index-NEWHASH2.js` &&
          failedBundlePath !== null
        ) {
          return Promise.reject(new Error('bundle fetch failed'));
        }
        const bundleResponse = bundleResponses.get(requestUrl);
        if (bundleResponse !== undefined) {
          return Promise.resolve(bundleResponse);
        }
        return Promise.resolve(
          new UndiciResponse(refreshedShellBody, { status: 200 }),
        );
      });

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}/projects/some-project`,
        mode: 'navigate',
      });
      await event.respondWith.mock.calls[0][0];
      await Promise.allSettled(
        event.waitUntil.mock.calls.map((call: unknown[]) => call[0]),
      );
      await flushMicrotasks();

      const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
      const storedShell = shellCache.get('/') as UndiciResponse | undefined;
      expect(storedShell).toBeDefined();
      await expect(storedShell?.text()).resolves.toBe(expectedShellBody);
      if (failedBundlePath === null) {
        expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(true);
        expect(shellCache.has('/assets/index-NEWHASH2.js')).toBe(true);
      } else {
        expect(shellCache.has('/assets/previous.js')).toBe(true);
        expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(false);
        expect(shellCache.has('/assets/index-NEWHASH2.js')).toBe(false);
      }
    },
  );

  it.each([401, 503])(
    'does not store a non-ok navigation response with status %s as the shell',
    async (status) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const networkResponse = new UndiciResponse('not-shell', { status });
      harness.mockFetch.mockResolvedValue(networkResponse);

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}/projects/some-project`,
        mode: 'navigate',
      });

      await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
        networkResponse,
      );
      await flushMicrotasks();
      expect(harness.getCacheEntry(SHELL_CACHE_NAME).store.has('/')).toBe(
        false,
      );
    },
  );

  it('returns the network response on the first visit when no shell is cached', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const networkResponse = new UndiciResponse('first-network-shell');
    harness.mockFetch.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(networkResponse), 25),
        ),
    );

    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/`,
      mode: 'navigate',
    });

    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
  });
});

describe('sw.js consoleCachedFirstNavigation feature flag', () => {
  const navigationCases: { name: string; path: string }[] = [
    { name: 'the root route', path: '/' },
    { name: 'a project route', path: '/projects/some-project' },
  ];

  it.each(navigationCases)(
    '$name remains network-first when consoleCachedFirstNavigation is off',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({
        consoleCachedFirstNavigation: false,
      });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      const networkResponse = new UndiciResponse('network-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockResolvedValue(networkResponse);

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${navigationPath}`,
        mode: 'navigate',
      });

      await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
        networkResponse,
      );
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(navigationCases)(
    '$name serves the cached shell first when consoleCachedFirstNavigation is on',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({
        consoleCachedFirstNavigation: true,
      });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockReturnValue(new Promise(() => undefined));

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${navigationPath}`,
        mode: 'navigate',
      });

      await expect(
        Promise.race([
          event.respondWith.mock.calls[0][0],
          new Promise((resolve) => setTimeout(() => resolve('timeout'), 100)),
        ]),
      ).resolves.toBe(cachedShellResponse);
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(navigationCases)(
    '$name serves the cached shell first when consoleCachedFirstNavigation is on',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({
        consoleCachedFirstNavigation: true,
      });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockReturnValue(new Promise(() => undefined));

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${navigationPath}`,
        mode: 'navigate',
      });

      await expect(
        Promise.race([
          event.respondWith.mock.calls[0][0],
          new Promise((resolve) => setTimeout(() => resolve('timeout'), 100)),
        ]),
      ).resolves.toBe(cachedShellResponse);
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    },
  );
});

describe('sw.js window count message', () => {
  it('replies with the count of controlled and uncontrolled windows', async () => {
    const harness = createSwHarness();
    harness.liveClientIds.add('first-window');
    harness.liveClientIds.add('second-window');
    const messageHandler = harness.listeners.message;
    if (messageHandler === undefined) {
      throw new Error('sw.js did not register a message listener');
    }
    const channel = new MessageChannel();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const reply = Promise.race<unknown>([
      new Promise<unknown>((resolve) => {
        channel.port2.once('message', resolve);
      }),
      new Promise<null>((resolve) => {
        timeoutId = setTimeout(() => resolve(null), 100);
      }),
    ]);
    const waitUntilPromises: Promise<unknown>[] = [];
    const event = {
      data: { type: 'console-window-count' },
      ports: [channel.port1],
      waitUntil: jest.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      }),
    };

    messageHandler(event);

    await expect(reply).resolves.toEqual({ count: 2 });
    await Promise.all(waitUntilPromises);
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    expect(harness.mockClients.matchAll).toHaveBeenCalledWith({
      type: 'window',
      includeUncontrolled: true,
    });
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    channel.port1.close();
    channel.port2.close();
  });
});

describe('sw.js fetch listener requests left to the normal network fetch', () => {
  const cases: { name: string; request: FakeFetchRequest }[] = [
    {
      name: 'a non-GET request',
      request: { method: 'POST', url: `${ORIGIN}/`, mode: 'navigate' },
    },
    {
      name: 'a GET request whose URL origin differs from self.location.origin',
      request: {
        method: 'GET',
        url: 'http://other-origin.example.com/',
        mode: 'navigate',
      },
    },
    {
      name: 'a GET request under /api/',
      request: { method: 'GET', url: `${ORIGIN}/api/review`, mode: 'cors' },
    },
    {
      name: 'a non-navigation GET request to a /projects/ data endpoint',
      request: {
        method: 'GET',
        url: `${ORIGIN}/projects/acme/prs/list.json`,
        mode: 'cors',
      },
    },
  ];

  it.each(cases)('$name is never passed to respondWith', ({ request }) => {
    const harness = createSwHarness();
    const event = dispatchFetchEvent(harness, request);
    expect(event.respondWith).not.toHaveBeenCalled();
  });
});

it('serves the fresh network response for GET / and updates the shell cache on success', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  const networkResponse = new UndiciResponse('network-body', { status: 200 });
  harness.mockFetch.mockImplementation(() => Promise.resolve(networkResponse));

  const event = dispatchFetchEvent(harness, request);

  expect(event.respondWith).toHaveBeenCalledTimes(1);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];
  expect(resolvedResponse).toBe(networkResponse);
  await flushMicrotasks();
  const shellCacheEntry = harness.getCacheEntry(SHELL_CACHE_NAME);
  expect(shellCacheEntry.put).toHaveBeenCalledTimes(1);
  expect(shellCacheEntry.put.mock.calls[0][0]).toBe(request);
});

it('serves the saved / screen immediately and does not wait for the network', async () => {
  const harness = createSwHarness({ consoleCachedFirstNavigation: true });
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  const savedScreen = new UndiciResponse('saved-screen-body');
  harness.seedCacheEntry(SHELL_CACHE_NAME, '/', savedScreen);
  harness.mockFetch.mockReturnValue(new Promise(() => undefined));

  const event = dispatchFetchEvent(harness, request);

  expect(event.respondWith).toHaveBeenCalledTimes(1);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];
  expect(resolvedResponse).toBe(savedScreen);
  await flushMicrotasks();
  expect(harness.mockFetch).toHaveBeenCalledTimes(1);
});

it('resolves to the exact cached match for GET / when offline, ignoring the root fallback', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  harness.mockFetch.mockImplementation(() =>
    Promise.reject(new Error('offline')),
  );
  const exactMatchResponse = new UndiciResponse('exact-match-body');
  const rootFallbackResponse = new UndiciResponse('root-fallback-body');
  harness.seedCacheEntry(SHELL_CACHE_NAME, request, exactMatchResponse);
  harness.seedCacheEntry(SHELL_CACHE_NAME, '/', rootFallbackResponse);

  const event = dispatchFetchEvent(harness, request);

  expect(event.respondWith).toHaveBeenCalledTimes(1);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];
  expect(resolvedResponse).toBe(exactMatchResponse);
});

it('falls back to the cached root response for GET / when offline with no exact match cached', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  harness.mockFetch.mockImplementation(() =>
    Promise.reject(new Error('offline')),
  );
  const rootFallbackResponse = new UndiciResponse('root-fallback-body');
  harness.seedCacheEntry(SHELL_CACHE_NAME, '/', rootFallbackResponse);

  const event = dispatchFetchEvent(harness, request);

  expect(event.respondWith).toHaveBeenCalledTimes(1);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];
  expect(resolvedResponse).toBe(rootFallbackResponse);
});

it('resolves to a Response.error() result for GET / when offline with nothing cached', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  harness.mockFetch.mockImplementation(() =>
    Promise.reject(new Error('offline')),
  );

  const event = dispatchFetchEvent(harness, request);

  expect(event.respondWith).toHaveBeenCalledTimes(1);
  const resolvedResponse = (await event.respondWith.mock
    .calls[0][0]) as UndiciResponse;
  expect(resolvedResponse.type).toBe('error');
  expect(resolvedResponse.status).toBe(0);
  expect(resolvedResponse.ok).toBe(false);
});

it('keeps a non-hashed asset network-first when the network succeeds', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/assets/app.js`,
    mode: 'no-cors',
  };
  const cachedResponse = new UndiciResponse('cached');
  const networkResponse = new UndiciResponse('network');
  harness.seedCacheEntry(SHELL_CACHE_NAME, request, cachedResponse);
  harness.mockFetch.mockResolvedValue(networkResponse);

  const event = dispatchFetchEvent(harness, request);

  expect(await event.respondWith.mock.calls[0][0]).toBe(networkResponse);
  expect(harness.mockFetch).toHaveBeenCalledTimes(1);
});

it('serves a cached hashed asset without fetching', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/assets/index-DMpT3DM0.js`,
    mode: 'no-cors',
  };
  const cachedResponse = new UndiciResponse('cached');
  harness.seedCacheEntry(SHELL_CACHE_NAME, request, cachedResponse);

  const event = dispatchFetchEvent(harness, request);

  expect(await event.respondWith.mock.calls[0][0]).toBe(cachedResponse);
  expect(harness.mockFetch).not.toHaveBeenCalled();
});

it('fetches and caches a hashed asset on a cache miss', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/assets/index-DMpT3DM0.js`,
    mode: 'no-cors',
  };
  const networkResponse: { ok: boolean; clone: jest.Mock } = {
    ok: true,
    clone: jest.fn(),
  };
  networkResponse.clone.mockReturnValue(networkResponse);
  harness.mockFetch.mockResolvedValue(networkResponse);

  const event = dispatchFetchEvent(harness, request);

  expect(await event.respondWith.mock.calls[0][0]).toBe(networkResponse);
  expect(harness.mockFetch).toHaveBeenCalledTimes(1);
  await flushMicrotasks();
  expect(harness.getCacheEntry(SHELL_CACHE_NAME).store.get(request.url)).toBe(
    networkResponse,
  );
});

it('returns a hashed asset when caching the miss fails and logs the failure', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/assets/index-DMpT3DM0.js`,
    mode: 'no-cors',
  };
  const networkResponse = new UndiciResponse('network');
  const failure = new Error('cache unavailable');
  harness.mockFetch.mockResolvedValue(networkResponse);
  harness.getCacheEntry(SHELL_CACHE_NAME).put.mockRejectedValue(failure);
  const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

  const event = dispatchFetchEvent(harness, request);

  await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
    networkResponse,
  );
  await flushMicrotasks();
  expect(warnSpy).toHaveBeenCalledWith('Shell cache put failed:', failure);
  warnSpy.mockRestore();
});

it('keeps a fetched hashed asset response readable after caching a miss', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/assets/index-DMpT3DM0.js`,
    mode: 'no-cors',
  };
  const createResponse = () => {
    let bodyUsed = false;
    return {
      text: jest.fn(async () => {
        if (bodyUsed) {
          throw new Error('body already used');
        }
        bodyUsed = true;
        return 'network';
      }),
    };
  };
  const networkResponse = {
    ok: true,
    clone: jest.fn(createResponse),
    ...createResponse(),
  };
  harness.mockFetch.mockResolvedValue(networkResponse);
  harness
    .getCacheEntry(SHELL_CACHE_NAME)
    .put.mockImplementation(
      async (_key: CacheKeyable, response: { text: () => Promise<string> }) => {
        await response.text();
      },
    );

  const event = dispatchFetchEvent(harness, request);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];

  await expect(resolvedResponse.text()).resolves.toBe('network');
});

it('prunes stale hashed bundles when the shell document is refreshed', async () => {
  const harness = createSwHarness();
  const shellDocument =
    '<!doctype html><html><head><script type="module" src="/assets/index-NEWHASH1.js"></script></head><body></body></html>';
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-OLDHASH1.js',
    new UndiciResponse('old'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-NEWHASH1.js',
    new UndiciResponse('new'),
  );
  harness.seedCacheEntry(SHELL_CACHE_NAME, '/', new UndiciResponse('root'));
  harness.seedCacheEntry('console-list-v1', 'list', 'list');
  harness.seedCacheEntry('tdpm-airplane-v1', 'airplane', 'airplane');
  harness.mockFetch.mockResolvedValue(
    new UndiciResponse(shellDocument, { status: 200 }),
  );

  const event = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  });
  await event.respondWith.mock.calls[0][0];
  await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
  await flushMicrotasks();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await flushMicrotasks();

  const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
  expect(shellCache.has('/assets/index-OLDHASH1.js')).toBe(false);
  expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(true);
  expect(harness.getCacheEntry('console-list-v1').store.has('list')).toBe(true);
  expect(harness.getCacheEntry('tdpm-airplane-v1').store.has('airplane')).toBe(
    true,
  );
});

it('keeps a non-hashed asset while pruning an old hashed bundle on shell refresh', async () => {
  const harness = createSwHarness({ consoleCachedFirstNavigation: true });
  const shellDocument =
    '<!doctype html><html><head><script type="module" src="/assets/index-NEWHASH1.js"></script></head><body></body></html>';
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-OLDHASH1.js',
    new UndiciResponse('old'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/mermaid-frame.js',
    new UndiciResponse('mermaid'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-NEWHASH1.js',
    new UndiciResponse('new'),
  );
  harness.mockFetch.mockResolvedValue(
    new UndiciResponse(shellDocument, { status: 200 }),
  );

  const event = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  });
  await event.respondWith.mock.calls[0][0];
  await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
  await flushMicrotasks();

  const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
  expect(shellCache.has('/assets/index-OLDHASH1.js')).toBe(false);
  expect(shellCache.has('/assets/mermaid-frame.js')).toBe(true);
});

it('prunes stale bundles after the navigation response body is read', async () => {
  const harness = createSwHarness();
  const shellDocument =
    '<!doctype html><html><head><script type="module" src="/assets/index-NEWHASH1.js"></script></head><body></body></html>';
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-OLDHASH1.js',
    new UndiciResponse('old'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-NEWHASH1.js',
    new UndiciResponse('new'),
  );
  const createResponseClone = () => {
    let bodyUsed = false;
    return {
      text: jest.fn(async () => {
        if (bodyUsed) {
          throw new Error('body already used');
        }
        bodyUsed = true;
        return shellDocument;
      }),
    };
  };
  let bodyUsed = false;
  const navigationResponse = {
    ok: true,
    clone: jest.fn(() => {
      if (bodyUsed) {
        throw new Error('body already used');
      }
      return createResponseClone();
    }),
    text: jest.fn(async () => {
      if (bodyUsed) {
        throw new Error('body already used');
      }
      bodyUsed = true;
      return shellDocument;
    }),
  };
  harness.mockFetch.mockResolvedValue(navigationResponse);

  const event = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  });
  const responsePassedToPage = await event.respondWith.mock.calls[0][0];
  await responsePassedToPage.text();
  await flushMicrotasks();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await flushMicrotasks();

  const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
  expect(shellCache.has('/assets/index-OLDHASH1.js')).toBe(false);
  expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(true);
});

it('does not prune hashed bundles for the mermaid frame navigation', async () => {
  const harness = createSwHarness();
  const mermaidFrameDocument =
    '<!doctype html><html><head><script type="module" src="/assets/mermaid-frame.js"></script></head><body></body></html>';
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-OLDHASH1.js',
    new UndiciResponse('old'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-NEWHASH1.js',
    new UndiciResponse('new'),
  );
  harness.mockFetch.mockResolvedValue(
    new UndiciResponse(mermaidFrameDocument, { status: 200 }),
  );

  const event = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/mermaid-frame.html`,
    mode: 'navigate',
  });
  await event.respondWith.mock.calls[0][0];
  await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
  await flushMicrotasks();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await flushMicrotasks();

  const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
  expect(shellCache.has('/assets/index-OLDHASH1.js')).toBe(true);
  expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(true);
});

it('returns a navigation response and logs when caching it fails', async () => {
  const harness = createSwHarness();
  const navigationResponse = new UndiciResponse('navigation');
  const failure = new Error('cache unavailable');
  harness.mockFetch.mockResolvedValue(navigationResponse);
  harness.getCacheEntry(SHELL_CACHE_NAME).put.mockRejectedValue(failure);
  const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

  const event = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/mermaid-frame.html`,
    mode: 'navigate',
  });

  await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
    navigationResponse,
  );
  await flushMicrotasks();
  expect(warnSpy).toHaveBeenCalledWith('Shell cache put failed:', failure);
  warnSpy.mockRestore();
});

it('uses the server source of truth when classifying service-worker assets', async () => {
  const cases = [
    '/assets/index-DMpT3DM0.js',
    '/assets/index-C79F4qHC.css',
    '/assets/app.js',
    '/assets/mermaid-frame.js',
    '/assets/index-short.js',
    '/assets/index-1234567.js',
  ];
  for (const assetPath of cases) {
    const harness = createSwHarness();
    const request: FakeFetchRequest = {
      method: 'GET',
      url: `${ORIGIN}${assetPath}`,
      mode: 'no-cors',
    };
    const cachedResponse = new UndiciResponse('cached');
    const networkResponse = new UndiciResponse('network');
    harness.seedCacheEntry(SHELL_CACHE_NAME, request, cachedResponse);
    harness.mockFetch.mockResolvedValue(networkResponse);

    const event = dispatchFetchEvent(harness, request);
    const resolvedResponse = await event.respondWith.mock.calls[0][0];

    if (isContentHashedAssetPath(assetPath)) {
      expect(resolvedResponse).toBe(cachedResponse);
      expect(harness.mockFetch).not.toHaveBeenCalled();
    } else {
      expect(resolvedResponse).toBe(networkResponse);
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    }
  }
});

describe('direct navigation to a /projects/ app route (bug fix acceptance criteria)', () => {
  const navigationCases: { name: string; path: string }[] = [
    {
      name: 'a 3-segment /projects/{pjcode}/{tab} route',
      path: '/projects/acme/prs',
    },
    {
      name: 'a 2-segment /projects/{pjcode} route',
      path: '/projects/acme',
    },
  ];

  it.each(navigationCases)(
    '$name is intercepted and served the cached shell when offline',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness();
      harness.mockFetch.mockImplementation(() =>
        Promise.reject(new Error('offline')),
      );
      const cachedShellResponse = new UndiciResponse('cached-shell-body');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      const request: FakeFetchRequest = {
        method: 'GET',
        url: `${ORIGIN}${navigationPath}`,
        mode: 'navigate',
      };

      const event = dispatchFetchEvent(harness, request);

      expect(event.respondWith).toHaveBeenCalledTimes(1);
      const resolvedResponse = await event.respondWith.mock.calls[0][0];
      expect(resolvedResponse).toBe(cachedShellResponse);
    },
  );
});

it('clones a first-visit network response before its body is read', async () => {
  const harness = createSwHarness({ consoleCachedFirstNavigation: true });
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  const operationOrder: string[] = [];
  const mockResponse = {
    ok: true,
    clone: jest.fn(() => {
      operationOrder.push('clone');
      return { text: jest.fn(() => operationOrder.push('body-read')) };
    }),
  };
  harness.mockFetch.mockImplementation(() => Promise.resolve(mockResponse));
  harness.mockCacheStorage.open.mockImplementation(() => {
    operationOrder.push('cache-open');
    return Promise.resolve(harness.getCacheEntry(SHELL_CACHE_NAME));
  });

  const event = createFetchEvent(request, []);
  harness.listeners.fetch?.(event);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];

  expect(resolvedResponse).toBe(mockResponse);
  expect(mockResponse.clone).toHaveBeenCalled();
  expect(operationOrder.slice(0, 4)).toEqual([
    'cache-open',
    'clone',
    'clone',
    'clone',
  ]);
  expect(operationOrder).not.toContain('body-read');
});

describe('network path with cached-first navigation OFF', () => {
it('clones the network response synchronously, before caches.open(SHELL_CACHE) has any chance to resolve', async () => {
  const harness = createSwHarness();
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  const mockResponse = { ok: true, clone: jest.fn() };
  harness.mockFetch.mockImplementation(() => Promise.resolve(mockResponse));
  harness.mockCacheStorage.open.mockImplementation(() => new Promise(() => {}));

  const event = dispatchFetchEvent(harness, request);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];

  expect(resolvedResponse).toBe(mockResponse);
  expect(mockResponse.clone).toHaveBeenCalled();
});
});

describe('sw.js activate listener cache preservation', () => {
  const CONSOLE_LIST_CACHE_NAME = 'console-list-v1';
  const AIRPLANE_CACHE_NAME = 'tdpm-airplane-v1';
  const ITEM_DETAIL_CACHE_NAME = 'console-api-v1';
  const STALE_CACHE_NAME = 'console-shell-v0';

  function dispatchActivateEvent(harness: SwHarness): {
    waitUntil: jest.Mock;
  } {
    const event = createActivateEvent();
    const handler = harness.listeners.activate;
    if (handler === undefined) {
      throw new Error('sw.js did not register an activate listener');
    }
    handler(event);
    return event;
  }

  it('preserves the shell, board-data, and item-detail caches while deleting a stale cache name and the retired airplane cache', async () => {
    const harness = createSwHarness();
    harness.seedCacheEntry(SHELL_CACHE_NAME, 'k1', 'v1');
    harness.seedCacheEntry(CONSOLE_LIST_CACHE_NAME, 'k2', 'v2');
    harness.seedCacheEntry(ITEM_DETAIL_CACHE_NAME, 'k3', 'v3');
    harness.seedCacheEntry(AIRPLANE_CACHE_NAME, 'k4', 'v4');
    harness.seedCacheEntry(STALE_CACHE_NAME, 'k5', 'v5');

    const event = dispatchActivateEvent(harness);
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    await event.waitUntil.mock.calls[0][0];

    expect(harness.mockCacheStorage.delete.mock.calls.flat().sort()).toEqual(
      [AIRPLANE_CACHE_NAME, STALE_CACHE_NAME].sort(),
    );
  });

  it('deletes the retired airplane cache even when no other stale cache exists', async () => {
    const harness = createSwHarness();
    harness.seedCacheEntry(SHELL_CACHE_NAME, 'k1', 'v1');
    harness.seedCacheEntry(CONSOLE_LIST_CACHE_NAME, 'k2', 'v2');
    harness.seedCacheEntry(ITEM_DETAIL_CACHE_NAME, 'k3', 'v3');
    harness.seedCacheEntry(AIRPLANE_CACHE_NAME, 'k4', 'v4');

    const event = dispatchActivateEvent(harness);
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    await event.waitUntil.mock.calls[0][0];

    expect(harness.mockCacheStorage.delete.mock.calls.flat()).toEqual([
      AIRPLANE_CACHE_NAME,
    ]);
  });
});

describe('sw.js install precaches the console app shell for a first visit', () => {
  const SHELL_DOCUMENT_HTML = `<!doctype html><html><head><link rel="stylesheet" href="/assets/index-test.css"><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>`;

  it('caches the root document and every same-origin /assets/ script and stylesheet it references during install', async () => {
    const harness = createSwHarness();
    harness.mockFetch.mockImplementation(() =>
      Promise.resolve(
        new UndiciResponse(SHELL_DOCUMENT_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      ),
    );
    const handler = harness.listeners.install;
    if (handler === undefined) {
      throw new Error('sw.js did not register an install listener');
    }
    const event = createActivateEvent();

    handler(event);
    await event.waitUntil.mock.calls[0][0];

    const shellCacheKeys = Array.from(
      harness.getCacheEntry(SHELL_CACHE_NAME).store.keys(),
    );
    expect(shellCacheKeys).toEqual(
      expect.arrayContaining([
        '/',
        '/assets/index-test.js',
        '/assets/index-test.css',
      ]),
    );
  });

  it('caches a modulepreload library bundle during install', async () => {
    const libraryPath = '/assets/library-TESTHASH.js';
    const html = `<!doctype html><html><head><script type="module" src="/assets/index-TESTHASH.js"></script><link rel="modulepreload" href="${libraryPath}"></head></html>`;
    const harness = createSwHarness();
    harness.mockFetch.mockImplementation(() =>
      Promise.resolve(new UndiciResponse(html, { status: 200 })),
    );
    const handler = harness.listeners.install;
    if (handler === undefined) {
      throw new Error('sw.js did not register an install listener');
    }
    const event = createActivateEvent();
    handler(event);
    await event.waitUntil.mock.calls[0][0];

    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
    expect(shellCache.store.has('/assets/index-TESTHASH.js')).toBe(true);
    expect(shellCache.store.has(libraryPath)).toBe(true);
  });
});

it('keeps both referenced bundles when a later navigation references the same bundles', async () => {
  const html =
    '<!doctype html><html><head><script type="module" src="/assets/index-TESTHASH.js"></script><link rel="modulepreload" href="/assets/library-TESTHASH.js"></head></html>';
  const harness = createSwHarness();
  harness.mockFetch.mockImplementation(() =>
    Promise.resolve(new UndiciResponse(html, { status: 200 })),
  );
  const installHandler = harness.listeners.install;
  if (installHandler === undefined) {
    throw new Error('sw.js did not register an install listener');
  }
  const installEvent = createActivateEvent();
  installHandler(installEvent);
  await installEvent.waitUntil.mock.calls[0][0];

  const navigationEvent = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  });
  await navigationEvent.respondWith.mock.calls[0][0];
  await flushMicrotasks();

  const shellKeys = Array.from(
    harness.getCacheEntry(SHELL_CACHE_NAME).store.keys(),
  );
  expect(shellKeys).toEqual(
    expect.arrayContaining([
      '/assets/index-TESTHASH.js',
      '/assets/library-TESTHASH.js',
    ]),
  );
});

it('caches a newly referenced non-eight-character bundle during project navigation', async () => {
  const html = '<script type="module" src="/assets/index-h38429a.js"></script>';
  const harness = createSwHarness();
  harness.mockFetch.mockImplementation((input: unknown) =>
    Promise.resolve(
      (typeof input === 'string'
        ? input
        : input !== null && typeof input === 'object' && 'url' in input
          ? String(input.url)
          : '') === `${ORIGIN}/projects/umino` || input === '/'
        ? new UndiciResponse(html, { status: 200 })
        : new UndiciResponse('bundle', { status: 200 }),
    ),
  );
  const event = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/projects/umino`,
    mode: 'navigate',
  });
  await event.respondWith.mock.calls[0][0];
  await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
  await flushMicrotasks();
  expect(
    harness
      .getCacheEntry(SHELL_CACHE_NAME)
      .store.has('/assets/index-h38429a.js'),
  ).toBe(true);
});

describe('sw.js fetch listener does not answer bundle requests with the HTML shell', () => {
  const ORIGIN_ASSET_CASES: {
    name: string;
    request: FakeFetchRequest & { destination: string };
  }[] = [
    {
      name: 'a script request that fails with nothing cached',
      request: {
        method: 'GET',
        url: `${ORIGIN}/assets/index-test.js`,
        mode: 'no-cors',
        destination: 'script',
      },
    },
    {
      name: 'a stylesheet request that fails with nothing cached',
      request: {
        method: 'GET',
        url: `${ORIGIN}/assets/index-test.css`,
        mode: 'no-cors',
        destination: 'style',
      },
    },
  ];

  it.each(ORIGIN_ASSET_CASES)(
    'resolves to a network error for $name instead of the cached root document',
    async ({ request }) => {
      const harness = createSwHarness();
      harness.mockFetch.mockImplementation(() =>
        Promise.reject(new Error('offline')),
      );
      const rootHtmlResponse = new UndiciResponse(
        '<!doctype html><html><body></body></html>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', rootHtmlResponse);

      const event = dispatchFetchEvent(harness, request);

      expect(event.respondWith).toHaveBeenCalledTimes(1);
      const resolvedResponse = (await event.respondWith.mock
        .calls[0][0]) as UndiciResponse;
      expect(resolvedResponse.type).toBe('error');
    },
  );
});

describe('sw.js install reports precache failures', () => {
  const FAILURE_SHELL_HTML = `<!doctype html><html><head><link rel="stylesheet" href="/assets/index-test.css"><script type="module" src="/assets/index-test.js"></script></head><body></body></html>`;

  it('rejects the install when the shell document responds with a non-OK status', async () => {
    const harness = createSwHarness();
    harness.mockFetch.mockImplementation(() =>
      Promise.resolve(new UndiciResponse('Server Error', { status: 500 })),
    );
    const handler = harness.listeners.install;
    if (handler === undefined) {
      throw new Error('sw.js did not register an install listener');
    }
    const event = createActivateEvent();

    handler(event);

    await expect(event.waitUntil.mock.calls[0][0]).rejects.toThrow(
      'shell document responded 500',
    );
  });

  it('keeps the install successful and logs a warning when one referenced bundle responds with a non-OK status', async () => {
    const harness = createSwHarness();
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    harness.mockFetch.mockImplementation((input: unknown) => {
      if (input === '/') {
        return Promise.resolve(
          new UndiciResponse(FAILURE_SHELL_HTML, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
        );
      }
      if (input === '/assets/index-test.js') {
        return Promise.resolve(
          new UndiciResponse('Not Found', { status: 404 }),
        );
      }
      return Promise.resolve(new UndiciResponse('body { }', { status: 200 }));
    });
    const handler = harness.listeners.install;
    if (handler === undefined) {
      throw new Error('sw.js did not register an install listener');
    }
    const event = createActivateEvent();

    handler(event);
    await event.waitUntil.mock.calls[0][0];

    const shellCacheKeys = Array.from(
      harness.getCacheEntry(SHELL_CACHE_NAME).store.keys(),
    );
    expect(shellCacheKeys).toEqual(
      expect.arrayContaining(['/', '/assets/index-test.css']),
    );
    expect(shellCacheKeys).not.toContain('/assets/index-test.js');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [warnMessage, warnReason] = warnSpy.mock.calls[0] as [
      string,
      { message: string },
    ];
    expect(warnMessage).toBe('Shell bundle precache failed:');
    expect(warnReason.message).toBe('/assets/index-test.js responded 404');
    warnSpy.mockRestore();
  });

  it('keeps the previous shell and bundles when a referenced bundle fetch fails', async () => {
    const harness = createSwHarness();
    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
    const previousShell =
      '<script type="module" src="/assets/old.js"></script>';
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/',
      new UndiciResponse(previousShell),
    );
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/assets/old.js',
      new UndiciResponse('old'),
    );
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    harness.mockFetch.mockImplementation((input: unknown) => {
      if (input === '/')
        return Promise.resolve(
          new UndiciResponse(
            '<script type="module" src="/assets/new.js"></script>',
          ),
        );
      return Promise.reject(new Error('temporary bundle failure'));
    });
    const handler = harness.listeners.install;
    if (handler === undefined)
      throw new Error('sw.js did not register an install listener');
    const event = createActivateEvent();
    handler(event);
    await event.waitUntil.mock.calls[0][0];
    await expect(shellCache.match('/')).resolves.toBeInstanceOf(UndiciResponse);
    await expect((await shellCache.match('/'))?.text()).resolves.toBe(
      previousShell,
    );
    expect(shellCache.store.has('/assets/old.js')).toBe(true);
    expect(shellCache.store.has('/assets/new.js')).toBe(false);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

it('removes stale hashed bundles from the shell cache during install', async () => {
  const harness = createSwHarness();
  const shellDocument =
    '<!doctype html><html><head><script type="module" src="/assets/index-NEWHASH1.js"></script></head><body></body></html>';
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-OLDHASH1.js',
    new UndiciResponse('old'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-NEWHASH1.js',
    new UndiciResponse('new'),
  );
  harness.seedCacheEntry(SHELL_CACHE_NAME, '/', new UndiciResponse('root'));
  harness.seedCacheEntry('console-list-v1', 'list', 'list');
  harness.seedCacheEntry('tdpm-airplane-v1', 'airplane', 'airplane');
  harness.mockFetch.mockImplementation((input: unknown) =>
    Promise.resolve(
      input === '/'
        ? new UndiciResponse(shellDocument, { status: 200 })
        : new UndiciResponse('new', { status: 200 }),
    ),
  );
  const handler = harness.listeners.install;
  if (handler === undefined) {
    throw new Error('sw.js did not register an install listener');
  }
  const event = createActivateEvent();

  handler(event);
  await event.waitUntil.mock.calls[0][0];

  const shellKeys = Array.from(
    harness.getCacheEntry(SHELL_CACHE_NAME).store.keys(),
  );
  expect(shellKeys).not.toContain('/assets/index-OLDHASH1.js');
  expect(shellKeys).toEqual(
    expect.arrayContaining(['/assets/index-NEWHASH1.js', '/']),
  );
  expect(harness.getCacheEntry('console-list-v1').store.has('list')).toBe(true);
  expect(harness.getCacheEntry('tdpm-airplane-v1').store.has('airplane')).toBe(
    true,
  );
});

describe('sw.js image cache protection', () => {
  jest.setTimeout(60000);

  const IMAGE_CACHE_NAME = 'console-image-v1';
  const IMAGE_PINS_CACHE_NAME = 'console-image-pins-v1';
  const DISPLAYED_ITEM_URL = 'https://github.com/Acme/repo/issues/1';

  function imageUrlFor(prefix: string, index: number): string {
    return `https://github.com/user-attachments/assets/${prefix}-${index}`;
  }

  function cacheKeyFor(imageUrl: string): string {
    return `${ORIGIN}/api/img?url=${encodeURIComponent(imageUrl)}&repo=${encodeURIComponent('Acme/repo')}`;
  }

  function proxyUrlFor(imageUrl: string, itemUrl: string): string {
    return `/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`;
  }

  function seedImages(
    harness: SwHarness,
    prefix: string,
    count: number,
  ): string[] {
    const imageCache = harness.getCacheEntry(IMAGE_CACHE_NAME);
    const keys: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const key = cacheKeyFor(imageUrlFor(prefix, index));
      imageCache.store.set(key, new UndiciResponse(`${prefix}-${index}`));
      keys.push(key);
    }
    return keys;
  }

  function proxyUrlsFor(prefix: string, count: number): string[] {
    const urls: string[] = [];
    for (let index = 0; index < count; index += 1) {
      urls.push(proxyUrlFor(imageUrlFor(prefix, index), DISPLAYED_ITEM_URL));
    }
    return urls;
  }

  async function settle(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  async function dispatchProtectMessage(
    harness: SwHarness,
    imageProxyUrls: string[],
    clientId?: string,
  ): Promise<void> {
    const handler = harness.listeners.message;
    if (handler === undefined) {
      throw new Error('sw.js did not register a message listener');
    }
    if (clientId !== undefined) {
      harness.liveClientIds.add(clientId);
    }
    const event = {
      data: { type: 'console-image-protect', imageProxyUrls },
      source: clientId === undefined ? undefined : { id: clientId },
      waitUntil: jest.fn(),
    };
    handler(event);
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    await event.waitUntil.mock.calls[0][0];
    await settle();
  }

  async function fetchBackgroundImages(
    harness: SwHarness,
    prefix: string,
    count: number,
  ): Promise<void> {
    harness.mockFetch.mockImplementation(() =>
      Promise.resolve(
        new UndiciResponse('network', {
          headers: { 'content-type': 'image/png' },
        }),
      ),
    );
    for (let index = 0; index < count; index += 1) {
      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${proxyUrlFor(imageUrlFor(prefix, index), 'https://github.com/Acme/repo/issues/2')}`,
        mode: 'cors',
      });
      await event.respondWith.mock.calls[0][0];
      await settle();
    }
  }

  function countPresent(harness: SwHarness, keys: string[]): number {
    const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;
    return keys.filter((key) => store.has(key)).length;
  }

  it('evicts the oldest unprotected entries first when nothing is protected', async () => {
    const harness = createSwHarness();
    const seededKeys = seedImages(harness, 'plain', 300);

    await fetchBackgroundImages(harness, 'bg', 150);

    const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;
    expect(store.size).toBe(300);
    expect(countPresent(harness, seededKeys.slice(0, 150))).toBe(0);
    expect(countPresent(harness, seededKeys.slice(150))).toBe(150);
  });

  it.each([
    {
      name: '300 protected displayed-tab images and no other cached image',
      protectedCount: 300,
      unprotectedCount: 0,
      fetchedCount: 150,
      expectedTotal: 450,
      expectedSeededUnprotectedPresent: 0,
    },
    {
      name: '300 protected displayed-tab images below 300 older unprotected images',
      protectedCount: 300,
      unprotectedCount: 300,
      fetchedCount: 150,
      expectedTotal: 600,
      expectedSeededUnprotectedPresent: 150,
    },
  ])(
    'keeps every protected image cached after background prefetch: $name',
    async (testCase) => {
      const harness = createSwHarness();
      const protectedKeys = seedImages(harness, 'tab', testCase.protectedCount);
      const unprotectedKeys = seedImages(
        harness,
        'old',
        testCase.unprotectedCount,
      );
      await dispatchProtectMessage(
        harness,
        proxyUrlsFor('tab', testCase.protectedCount),
      );

      await fetchBackgroundImages(harness, 'bg', testCase.fetchedCount);

      const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;
      expect(countPresent(harness, protectedKeys)).toBe(
        testCase.protectedCount,
      );
      expect(store.size).toBe(testCase.expectedTotal);
      expect(store.size).toBeLessThanOrEqual(1000);
      expect(countPresent(harness, unprotectedKeys)).toBe(
        testCase.expectedSeededUnprotectedPresent,
      );
    },
  );

  it('caps the unprotected entries at 300 while protected entries stay', async () => {
    const harness = createSwHarness();
    const protectedKeys = seedImages(harness, 'tab', 50);
    await dispatchProtectMessage(harness, proxyUrlsFor('tab', 50));

    await fetchBackgroundImages(harness, 'bg', 400);

    const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;
    expect(countPresent(harness, protectedKeys)).toBe(50);
    expect(store.size).toBe(350);
  });

  it('stores every valid key of a message with 1100 URLs in the pins cache', async () => {
    const harness = createSwHarness();
    seedImages(harness, 'tab', 1100);

    await dispatchProtectMessage(harness, proxyUrlsFor('tab', 1100));

    expect(
      harness.getCacheEntry(IMAGE_PINS_CACHE_NAME).store.size,
    ).toBeGreaterThanOrEqual(1100);
  });

  it('keeps all 1100 protected entries and at most 300 unprotected entries after 50 new images are fetched', async () => {
    const harness = createSwHarness();
    const protectedKeys = seedImages(harness, 'tab', 1100);
    const unprotectedKeys = seedImages(harness, 'old', 300);
    await dispatchProtectMessage(harness, proxyUrlsFor('tab', 1100));

    await fetchBackgroundImages(harness, 'bg', 50);

    const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;
    const backgroundKeys = Array.from({ length: 50 }, (_, index) =>
      cacheKeyFor(imageUrlFor('bg', index)),
    );
    expect(countPresent(harness, protectedKeys)).toBe(1100);
    expect(
      countPresent(harness, unprotectedKeys) +
        countPresent(harness, backgroundKeys),
    ).toBe(300);
    expect(countPresent(harness, backgroundKeys)).toBe(50);
    expect(store.size).toBe(1400);
  });

  it('counts a duplicated protected URL once and protects every distinct URL', async () => {
    const harness = createSwHarness();
    const firstKeys = seedImages(harness, 'tab', 500);
    const secondKeys = seedImages(harness, 'dup', 300);
    seedImages(harness, 'old', 300);

    await dispatchProtectMessage(harness, [
      ...proxyUrlsFor('tab', 500),
      ...proxyUrlsFor('tab', 500),
      ...proxyUrlsFor('dup', 300),
    ]);
    await fetchBackgroundImages(harness, 'bg', 400);

    expect(countPresent(harness, [...firstKeys, ...secondKeys])).toBe(800);
    expect(harness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(1100);
  });

  it('keeps the images of client A protected when client B sends a new set, while B old images lose protection', async () => {
    const harness = createSwHarness();
    const clientAKeys = seedImages(harness, 'clienta', 100);
    const clientBOldKeys = seedImages(harness, 'clientbold', 100);
    const clientBNewKeys = seedImages(harness, 'clientbnew', 100);
    seedImages(harness, 'old', 300);
    await dispatchProtectMessage(harness, proxyUrlsFor('clienta', 100), 'A');
    await dispatchProtectMessage(harness, proxyUrlsFor('clientbold', 100), 'B');
    await dispatchProtectMessage(harness, proxyUrlsFor('clientbnew', 100), 'B');

    await fetchBackgroundImages(harness, 'bg', 400);

    expect(countPresent(harness, clientAKeys)).toBe(100);
    expect(countPresent(harness, clientBOldKeys)).toBe(0);
    expect(countPresent(harness, clientBNewKeys)).toBe(100);
    expect(harness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(500);
  });

  it('stops protecting the images of a client that is no longer returned by matchAll while other clients stay protected', async () => {
    const harness = createSwHarness();
    const clientAKeys = seedImages(harness, 'clienta', 100);
    const clientBKeys = seedImages(harness, 'clientb', 100);
    seedImages(harness, 'old', 300);
    await dispatchProtectMessage(harness, proxyUrlsFor('clienta', 100), 'A');
    await dispatchProtectMessage(harness, proxyUrlsFor('clientb', 100), 'B');
    await fetchBackgroundImages(harness, 'bg', 1);
    expect(countPresent(harness, clientAKeys)).toBe(100);
    harness.liveClientIds.delete('A');

    await fetchBackgroundImages(harness, 'bgafter', 1);

    expect(countPresent(harness, clientAKeys)).toBe(0);
    expect(countPresent(harness, clientBKeys)).toBe(100);
    expect(harness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(400);
  });

  it('keeps the union of all live clients protected after the service worker restarts', async () => {
    const firstHarness = createSwHarness();
    const clientAKeys = seedImages(firstHarness, 'clienta', 100);
    const clientBKeys = seedImages(firstHarness, 'clientb', 100);
    seedImages(firstHarness, 'old', 300);
    await dispatchProtectMessage(
      firstHarness,
      proxyUrlsFor('clienta', 100),
      'A',
    );
    await dispatchProtectMessage(
      firstHarness,
      proxyUrlsFor('clientb', 100),
      'B',
    );

    const restartedHarness = createSwHarness({ sharedWith: firstHarness });
    await fetchBackgroundImages(restartedHarness, 'bg', 400);

    expect(countPresent(restartedHarness, clientAKeys)).toBe(100);
    expect(countPresent(restartedHarness, clientBKeys)).toBe(100);
    expect(restartedHarness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(
      500,
    );
  });

  it.each([
    { name: 'set A then overlapping set B', order: ['a', 'b'], final: 'b' },
    { name: 'set B then overlapping set A', order: ['b', 'a'], final: 'a' },
  ])(
    'serialises two protect messages dispatched back to back: $name',
    async ({ order, final }) => {
      const harness = createSwHarness();
      const setUrls: Record<string, string[]> = {
        a: proxyUrlsFor('tab', 50),
        b: proxyUrlsFor('tab', 75).slice(25),
      };
      const handler = harness.listeners.message;
      if (handler === undefined) {
        throw new Error('sw.js did not register a message listener');
      }
      const pending: unknown[] = [];
      for (const setName of order) {
        const event = {
          data: {
            type: 'console-image-protect',
            imageProxyUrls: setUrls[setName],
          },
          waitUntil: jest.fn(),
        };
        handler(event);
        pending.push(event.waitUntil.mock.calls[0][0]);
      }

      await Promise.all(pending);
      await settle();

      const expectedKeys = setUrls[final].map((proxyUrl) => {
        const parsed = new URL(proxyUrl, ORIGIN);
        return cacheKeyFor(parsed.searchParams.get('url') ?? '');
      });
      const pinnedKeys = Array.from(
        harness.getCacheEntry(IMAGE_PINS_CACHE_NAME).store.keys(),
      );
      expect([...pinnedKeys].sort()).toEqual([...expectedKeys].sort());
      const overlapKey = cacheKeyFor(imageUrlFor('tab', 30));
      expect(pinnedKeys).toContain(overlapKey);
    },
  );

  it('keeps honouring the protected set after the service worker restarts', async () => {
    const firstHarness = createSwHarness();
    const protectedKeys = seedImages(firstHarness, 'tab', 300);
    seedImages(firstHarness, 'old', 300);
    await dispatchProtectMessage(firstHarness, proxyUrlsFor('tab', 300));

    const restartedHarness = createSwHarness({ sharedWith: firstHarness });
    await fetchBackgroundImages(restartedHarness, 'bg', 150);

    expect(countPresent(restartedHarness, protectedKeys)).toBe(300);
    expect(restartedHarness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(
      600,
    );
  });

  it('stores the protected set in the pins cache', async () => {
    const harness = createSwHarness();
    seedImages(harness, 'tab', 3);

    await dispatchProtectMessage(harness, proxyUrlsFor('tab', 3));

    expect(
      harness.getCacheEntry(IMAGE_PINS_CACHE_NAME).store.size,
    ).toBeGreaterThan(0);
  });

  it('replaces the previous protected set so earlier images lose protection', async () => {
    const harness = createSwHarness();
    const firstKeys = seedImages(harness, 'first', 100);
    const secondKeys = seedImages(harness, 'second', 100);
    seedImages(harness, 'old', 300);
    await dispatchProtectMessage(harness, proxyUrlsFor('first', 100));
    await dispatchProtectMessage(harness, proxyUrlsFor('second', 100));

    await fetchBackgroundImages(harness, 'bg', 1);

    expect(countPresent(harness, firstKeys)).toBe(0);
    expect(countPresent(harness, secondKeys)).toBe(100);
    expect(harness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(400);
  });

  const ignoredProxyUrls = [
    {
      name: 'a mutable image URL',
      proxyUrl: `/api/img?url=${encodeURIComponent('https://raw.githubusercontent.com/acme/repo/main/a.png')}&itemUrl=${encodeURIComponent(DISPLAYED_ITEM_URL)}`,
    },
    {
      name: 'a missing itemUrl',
      proxyUrl: `/api/img?url=${encodeURIComponent(imageUrlFor('tab', 0))}`,
    },
    {
      name: 'a malformed itemUrl',
      proxyUrl: `/api/img?url=${encodeURIComponent(imageUrlFor('tab', 0))}&itemUrl=${encodeURIComponent('https://example.com/issues/1')}`,
    },
    { name: 'an unparseable URL', proxyUrl: 'http://' },
    { name: 'an empty string', proxyUrl: '' },
  ];

  it.each(ignoredProxyUrls)(
    'ignores $name without protecting anything and without failing',
    async ({ proxyUrl }) => {
      const harness = createSwHarness();
      const candidateKeys = seedImages(harness, 'tab', 1);
      seedImages(harness, 'old', 300);

      await dispatchProtectMessage(harness, [proxyUrl]);
      await fetchBackgroundImages(harness, 'bg', 1);

      expect(countPresent(harness, candidateKeys)).toBe(0);
      expect(harness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(300);
    },
  );

  it.each(ignoredProxyUrls)(
    'still protects the valid entry sent together with $name',
    async ({ proxyUrl }) => {
      const harness = createSwHarness();
      const validKeys = seedImages(harness, 'valid', 1);
      seedImages(harness, 'old', 300);

      await dispatchProtectMessage(harness, [
        proxyUrl,
        ...proxyUrlsFor('valid', 1),
      ]);
      await fetchBackgroundImages(harness, 'bg', 1);

      expect(countPresent(harness, validKeys)).toBe(1);
      expect(harness.getCacheEntry(IMAGE_CACHE_NAME).store.size).toBe(301);
    },
  );

  it('ignores a message of another type', async () => {
    const harness = createSwHarness();
    const candidateKeys = seedImages(harness, 'tab', 1);
    seedImages(harness, 'old', 300);
    const handler = harness.listeners.message;
    if (handler === undefined) {
      throw new Error('sw.js did not register a message listener');
    }
    handler({
      data: {
        type: 'something-else',
        imageProxyUrls: proxyUrlsFor('tab', 1),
      },
      waitUntil: jest.fn(),
    });
    await settle();

    await fetchBackgroundImages(harness, 'bg', 1);

    expect(countPresent(harness, candidateKeys)).toBe(0);
  });

  it('preserves the pins cache while the activate listener deletes a stale cache', async () => {
    const harness = createSwHarness();
    harness.seedCacheEntry(IMAGE_PINS_CACHE_NAME, 'pin', 'value');
    harness.seedCacheEntry('console-shell-v0', 'k', 'v');
    const handler = harness.listeners.activate;
    if (handler === undefined) {
      throw new Error('sw.js did not register an activate listener');
    }
    const event = createActivateEvent();

    handler(event);
    await event.waitUntil.mock.calls[0][0];

    expect(harness.mockCacheStorage.delete.mock.calls.flat().sort()).toEqual(
      ['console-shell-v0', 'tdpm-airplane-v1'].sort(),
    );
  });

  describe('a trim that takes several ticks', () => {
    const SEEDED_COUNT = 400;
    const EARLY_PROTECTED_COUNT = 20;
    const LATE_PROTECTED_COUNT = 50;

    function slowDownImageCacheOperations(harness: SwHarness): void {
      const imageCache = harness.getCacheEntry(IMAGE_CACHE_NAME);
      for (const operation of [imageCache.delete, imageCache.keys]) {
        const original = operation.getMockImplementation();
        if (original === undefined) {
          throw new Error('image cache mock has no implementation');
        }
        operation.mockImplementation(async (...args: unknown[]) => {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          return original(...args);
        });
      }
    }

    function proxyUrlsForIndices(prefix: string, indices: number[]): string[] {
      return indices.map((index) =>
        proxyUrlFor(imageUrlFor(prefix, index), DISPLAYED_ITEM_URL),
      );
    }

    function rangeOf(start: number, endExclusive: number): number[] {
      return Array.from(
        { length: endExclusive - start },
        (_, offset) => start + offset,
      );
    }

    function keysAt(prefix: string, indices: number[]): string[] {
      return indices.map((index) => cacheKeyFor(imageUrlFor(prefix, index)));
    }

    function startImageFetch(harness: SwHarness): {
      finished: () => Promise<void>;
    } {
      harness.mockFetch.mockImplementation(() =>
        Promise.resolve(
          new UndiciResponse('network', {
            headers: { 'content-type': 'image/png' },
          }),
        ),
      );
      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${proxyUrlFor(imageUrlFor('bg', 0), 'https://github.com/Acme/repo/issues/2')}`,
        mode: 'cors',
      });
      return {
        finished: async () => {
          await event.respondWith.mock.calls[0][0];
          await Promise.all(
            event.waitUntil.mock.calls.map((call: unknown[]) => call[0]),
          );
          await settle();
          await flushMicrotasks();
        },
      };
    }

    async function waitUntilFirstEntryIsDeleted(
      harness: SwHarness,
      oldKeys: string[],
    ): Promise<void> {
      for (let attempt = 0; attempt < 1000; attempt += 1) {
        if (countPresent(harness, oldKeys) < oldKeys.length) {
          return;
        }
        await settle();
      }
      throw new Error('the trim never deleted an entry');
    }

    it('skips the protected entries when both protect messages arrive before the trim starts', async () => {
      const harness = createSwHarness();
      const oldKeys = seedImages(harness, 'old', SEEDED_COUNT);
      slowDownImageCacheOperations(harness);
      const earlyIndices = rangeOf(0, EARLY_PROTECTED_COUNT);
      const lateIndices = rangeOf(
        EARLY_PROTECTED_COUNT,
        EARLY_PROTECTED_COUNT + LATE_PROTECTED_COUNT,
      );
      await dispatchProtectMessage(
        harness,
        proxyUrlsForIndices('old', earlyIndices),
        'A',
      );
      await dispatchProtectMessage(
        harness,
        proxyUrlsForIndices('old', lateIndices),
        'B',
      );

      await startImageFetch(harness).finished();

      const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;
      const protectedIndices = [...earlyIndices, ...lateIndices];
      expect(
        countPresent(
          harness,
          protectedIndices.map((index) => oldKeys[index]),
        ),
      ).toBe(70);
      expect(countPresent(harness, keysAt('bg', [0]))).toBe(1);
      expect(store.size).toBe(370);
      const unprotectedPresent = oldKeys.filter(
        (key, index) => !protectedIndices.includes(index) && store.has(key),
      );
      expect(unprotectedPresent).toHaveLength(299);
    });

    it('does not delete an entry protected by a message received while the trim is already running', async () => {
      const harness = createSwHarness();
      const oldKeys = seedImages(harness, 'old', SEEDED_COUNT);
      slowDownImageCacheOperations(harness);
      const earlyIndices = rangeOf(0, EARLY_PROTECTED_COUNT);
      await dispatchProtectMessage(
        harness,
        proxyUrlsForIndices('old', earlyIndices),
        'A',
      );
      const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;

      const imageFetch = startImageFetch(harness);
      await waitUntilFirstEntryIsDeleted(harness, oldKeys);
      const lateIndices = oldKeys
        .map((key, index) => ({ key, index }))
        .filter(
          ({ key, index }) => store.has(key) && !earlyIndices.includes(index),
        )
        .slice(0, LATE_PROTECTED_COUNT)
        .map(({ index }) => index);
      expect(lateIndices).toHaveLength(LATE_PROTECTED_COUNT);
      const protectMessage = dispatchProtectMessage(
        harness,
        proxyUrlsForIndices('old', lateIndices),
        'B',
      );
      await protectMessage;
      await imageFetch.finished();

      const protectedIndices = [...earlyIndices, ...lateIndices];
      expect(
        countPresent(
          harness,
          lateIndices.map((index) => oldKeys[index]),
        ),
      ).toBe(LATE_PROTECTED_COUNT);
      expect(
        countPresent(
          harness,
          earlyIndices.map((index) => oldKeys[index]),
        ),
      ).toBe(EARLY_PROTECTED_COUNT);
      expect(countPresent(harness, keysAt('bg', [0]))).toBe(1);
      const unprotectedPresent = oldKeys.filter(
        (key, index) => !protectedIndices.includes(index) && store.has(key),
      );
      expect(unprotectedPresent).toHaveLength(299);
      expect(store.size).toBe(370);
    });

    describe('with a cached non-raster entry for an immutable image', () => {
      const LEGACY_PREFIX = 'legacy';
      const TRIM_DELETES_BEFORE_LEGACY_REQUEST = 81;

      function seedLegacyNonRasterEntry(harness: SwHarness): string {
        const key = cacheKeyFor(imageUrlFor(LEGACY_PREFIX, 0));
        harness.getCacheEntry(IMAGE_CACHE_NAME).store.set(
          key,
          new UndiciResponse('<svg/>', {
            headers: { 'content-type': 'image/svg+xml' },
          }),
        );
        return key;
      }

      function dispatchImageFetch(
        harness: SwHarness,
        prefix: string,
      ): FetchListenerEvent {
        harness.mockFetch.mockImplementation(() =>
          Promise.resolve(
            new UndiciResponse('network', {
              status: 200,
              headers: { 'content-type': 'image/png' },
            }),
          ),
        );
        return dispatchFetchEvent(harness, {
          method: 'GET',
          url: `${ORIGIN}${proxyUrlFor(imageUrlFor(prefix, 0), DISPLAYED_ITEM_URL)}`,
          mode: 'cors',
        });
      }

      it('fails neither request when the non-raster entry is requested while a trim is in flight', async () => {
        const harness = createSwHarness();
        const oldKeys = seedImages(harness, 'old', SEEDED_COUNT);
        const legacyKey = seedLegacyNonRasterEntry(harness);
        slowDownImageCacheOperations(harness);
        const protectedIndices = rangeOf(0, EARLY_PROTECTED_COUNT);
        await dispatchProtectMessage(
          harness,
          proxyUrlsForIndices('old', protectedIndices),
          'A',
        );
        const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;

        const imageCache = harness.getCacheEntry(IMAGE_CACHE_NAME);
        const slowDelete = imageCache.delete.getMockImplementation();
        if (slowDelete === undefined) {
          throw new Error('image cache mock has no implementation');
        }
        let trimDeleteCount = 0;
        let legacyEventOrNull: FetchListenerEvent | null = null;
        imageCache.delete.mockImplementation(async (...args: unknown[]) => {
          trimDeleteCount += 1;
          if (trimDeleteCount === TRIM_DELETES_BEFORE_LEGACY_REQUEST) {
            legacyEventOrNull = dispatchImageFetch(harness, LEGACY_PREFIX);
          }
          return slowDelete(...args);
        });

        const triggeringEvent = dispatchImageFetch(harness, 'bg');
        await waitUntilFirstEntryIsDeleted(harness, oldKeys);
        while (legacyEventOrNull === null) {
          await settle();
        }
        const legacyEvent: FetchListenerEvent = legacyEventOrNull;
        const triggeringResponse = triggeringEvent.respondWith.mock.calls[0][0];
        const legacyResponse = legacyEvent.respondWith.mock.calls[0][0];
        await expect(triggeringResponse).resolves.toHaveProperty('status', 200);
        await expect(legacyResponse).resolves.toHaveProperty('status', 200);
        await Promise.all(
          [triggeringEvent, legacyEvent].flatMap((event) =>
            event.waitUntil.mock.calls.map((call: unknown[]) => call[0]),
          ),
        );
        await settle();
        await flushMicrotasks();

        expect(harness.mockFetch).toHaveBeenCalledTimes(2);
        const legacyResponseBody = store.get(legacyKey);
        expect(
          (legacyResponseBody as UndiciResponse | undefined)?.headers.get(
            'content-type',
          ),
        ).toBe('image/png');
        const protectedKeys = protectedIndices.map((index) => oldKeys[index]);
        expect(countPresent(harness, protectedKeys)).toBe(
          EARLY_PROTECTED_COUNT,
        );
        const unprotectedPresent = [...store.keys()].filter(
          (key) => !protectedKeys.includes(key),
        );
        expect(unprotectedPresent.length).toBeLessThanOrEqual(300);
      });

      it('answers the non-raster entry from the network and trims normally when it is the first request of a fresh service worker', async () => {
        const harness = createSwHarness();
        const oldKeys = seedImages(harness, 'old', 299);
        const legacyKey = seedLegacyNonRasterEntry(harness);
        slowDownImageCacheOperations(harness);
        const store = harness.getCacheEntry(IMAGE_CACHE_NAME).store;

        const legacyEvent = dispatchImageFetch(harness, LEGACY_PREFIX);
        await expect(
          legacyEvent.respondWith.mock.calls[0][0],
        ).resolves.toHaveProperty('status', 200);
        await Promise.all(
          legacyEvent.waitUntil.mock.calls.map((call: unknown[]) => call[0]),
        );
        await settle();
        expect(harness.mockFetch).toHaveBeenCalledTimes(1);
        expect(
          (store.get(legacyKey) as UndiciResponse | undefined)?.headers.get(
            'content-type',
          ),
        ).toBe('image/png');
        expect(store.size).toBe(300);

        await startImageFetch(harness).finished();

        expect(store.size).toBe(300);
        expect(countPresent(harness, keysAt('bg', [0]))).toBe(1);
        expect(countPresent(harness, [legacyKey])).toBe(1);
        expect(countPresent(harness, [oldKeys[0]])).toBe(0);
        expect(countPresent(harness, [oldKeys[1]])).toBe(1);
      });
    });
  });
});

describe('sw.js keeps a reload possible after the bundle hash changes', () => {
  const documentReferencing = (hash: string): string =>
    `<!doctype html><html><head><script type="module" src="/assets/index-${hash}.js"></script></head><body></body></html>`;

  it('caches the hashed bundle a refreshed project route document references when it is not cached yet', async () => {
    const harness = createSwHarness();
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/assets/index-OLDHASH1.js',
      new UndiciResponse('old'),
    );
    harness.mockFetch.mockImplementation(async (input: unknown) => {
      const requestUrl = typeof input === 'string' ? input : String(input);
      return requestUrl.includes('/assets/index-NEWHASH1.js')
        ? new UndiciResponse('new bundle', { status: 200 })
        : new UndiciResponse(documentReferencing('NEWHASH1'), { status: 200 });
    });

    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/projects/umino/queued`,
      mode: 'navigate',
    });
    await event.respondWith.mock.calls[0][0];
    await flushMicrotasks();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await flushMicrotasks();

    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
    expect(shellCache.has('/assets/index-OLDHASH1.js')).toBe(false);
    expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(true);
  });

  it('serves the newest shell document for an offline project route whose own cached copy references a pruned bundle', async () => {
    const harness = createSwHarness();
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      `${ORIGIN}/projects/umino/queued`,
      new UndiciResponse(documentReferencing('OLDHASH1')),
    );
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/',
      new UndiciResponse(documentReferencing('NEWHASH1')),
    );
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/assets/index-NEWHASH1.js',
      new UndiciResponse('new bundle'),
    );
    harness.mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/projects/umino/queued`,
      mode: 'navigate',
    });
    const served: UndiciResponse = await event.respondWith.mock.calls[0][0];

    expect(await served.text()).toContain('/assets/index-NEWHASH1.js');
  });

  it('serves the cached shell document when a project route navigation gets no answer from a flaky connection', async () => {
    const harness = createSwHarness();
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/',
      new UndiciResponse(documentReferencing('NEWHASH1')),
    );
    harness.mockFetch.mockReturnValue(new Promise(() => undefined));

    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/projects/umino/queued`,
      mode: 'navigate',
    });
    const startedAt = Date.now();
    const served: UndiciResponse = await event.respondWith.mock.calls[0][0];
    const answeredAfterMs = Date.now() - startedAt;

    expect(await served.text()).toContain('/assets/index-NEWHASH1.js');
    expect(answeredAfterMs).toBeLessThan(2000);
  });

  it('serves the saved screen while a never-answering connection refresh remains pending', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/',
      new UndiciResponse(documentReferencing('NEWHASH1')),
    );
    harness.mockFetch.mockReturnValue(new Promise(() => undefined));

    const event = createFetchEvent(
      {
        method: 'GET',
        url: `${ORIGIN}/projects/umino/queued`,
        mode: 'navigate',
      },
      [],
    );
    harness.listeners.fetch?.(event);
    const served: UndiciResponse = await event.respondWith.mock.calls[0][0];
    await flushMicrotasks();

    expect(await served.text()).toContain('/assets/index-NEWHASH1.js');
    expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['rejects', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'answers 404',
      () => Promise.resolve(new UndiciResponse('missing', { status: 404 })),
    ],
  ])(
    'does not cache a bundle whose fetch %s and still serves the refreshed document',
    async (_name, bundleAnswer) => {
      const harness = createSwHarness();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      harness.mockFetch.mockImplementation((input: unknown) =>
        String(input).includes('/assets/index-NEWHASH1.js')
          ? bundleAnswer()
          : Promise.resolve(
              new UndiciResponse(documentReferencing('NEWHASH1'), {
                status: 200,
              }),
            ),
      );

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}/projects/umino/queued`,
        mode: 'navigate',
      });
      const served: UndiciResponse = await event.respondWith.mock.calls[0][0];
      await flushMicrotasks();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await flushMicrotasks();

      expect(await served.text()).toContain('/assets/index-NEWHASH1.js');
      expect(
        harness
          .getCacheEntry(SHELL_CACHE_NAME)
          .store.has('/assets/index-NEWHASH1.js'),
      ).toBe(false);
      warn.mockRestore();
    },
  );

  it('waits for the network when a slow project route navigation has no cached shell to fall back on', async () => {
    const harness = createSwHarness();
    harness.mockFetch.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(
                new UndiciResponse(documentReferencing('NEWHASH1'), {
                  status: 200,
                }),
              ),
            1800,
          ),
        ),
    );

    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/projects/umino/queued`,
      mode: 'navigate',
    });
    const served: UndiciResponse = await event.respondWith.mock.calls[0][0];

    expect(served.status).toBe(200);
    expect(await served.text()).toContain('NEWHASH1');
  });
});

function createSwHarnessWithNetwork(): SwHarness {
  const harness = createSwHarness();
  harness.mockFetch.mockImplementation(() =>
    Promise.resolve(new UndiciResponse('network-body', { status: 200 })),
  );
  return harness;
}

describe('sw.js leaves the /v2/ console scope to the network and out of its caches', () => {
  const v2PassthroughCases: { name: string; request: FakeFetchRequest }[] = [
    {
      name: 'a /v2/ navigation',
      request: {
        method: 'GET',
        url: `${ORIGIN}/v2/projects/acme/prs`,
        mode: 'navigate',
      },
    },
    {
      name: 'the /v2/ root navigation',
      request: { method: 'GET', url: `${ORIGIN}/v2/`, mode: 'navigate' },
    },
    {
      name: 'a /v2/ content-hashed asset',
      request: {
        method: 'GET',
        url: `${ORIGIN}/v2/assets/index-ABCDEFGH.js`,
        mode: 'no-cors',
      },
    },
    {
      name: 'a /v2/ api request',
      request: {
        method: 'GET',
        url: `${ORIGIN}/v2/api/review`,
        mode: 'cors',
      },
    },
    {
      name: 'a /v2/ image proxy request for an immutable image',
      request: {
        method: 'GET',
        url: `${ORIGIN}/v2/api/img?url=${encodeURIComponent('https://github.com/user-attachments/assets/abc')}&itemUrl=${encodeURIComponent('https://github.com/acme/repo/issues/1')}`,
        mode: 'no-cors',
      },
    },
  ];

  it.each(v2PassthroughCases)(
    '$name is never passed to respondWith and never reaches a V1 cache',
    async ({ request }) => {
      const harness = createSwHarnessWithNetwork();
      const event = dispatchFetchEvent(harness, request);
      await flushMicrotasks();
      expect(event.respondWith).not.toHaveBeenCalled();
      expect(event.waitUntil).not.toHaveBeenCalled();
      expect(harness.mockFetch).not.toHaveBeenCalled();
      expect(harness.mockCacheStorage.open).not.toHaveBeenCalled();
    },
  );

  it('leaves a /v2/ range request to the browser instead of answering it', () => {
    const harness = createSwHarnessWithNetwork();
    const request = {
      method: 'GET',
      url: `${ORIGIN}/v2/assets/video.mp4`,
      mode: 'no-cors',
      headers: new Map([['Range', 'bytes=0-99']]),
    };
    const event = dispatchFetchEvent(harness, request);
    expect(event.respondWith).not.toHaveBeenCalled();
  });

  const pinnedV1NavigationCases: { name: string; url: string }[] = [
    { name: 'the bare /v2 path without a trailing slash', url: `${ORIGIN}/v2` },
    {
      name: 'a path that only starts with the characters v2x',
      url: `${ORIGIN}/v2x/projects/acme/prs`,
    },
    {
      name: 'a V1 project route',
      url: `${ORIGIN}/projects/acme/prs`,
    },
  ];

  it.each(pinnedV1NavigationCases)(
    'still answers a navigation to $name through the V1 network-first path',
    async ({ url }) => {
      const harness = createSwHarnessWithNetwork();
      harness.mockFetch.mockImplementation(() =>
        Promise.resolve(new UndiciResponse('v1-body', { status: 200 })),
      );
      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url,
        mode: 'navigate',
      });
      expect(event.respondWith).toHaveBeenCalledTimes(1);
      await flushMicrotasks();
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    },
  );
});

describe('sw.js cached-first navigation refresh (design N1)', () => {
  const OLD_BUNDLE = '/assets/old.js';
  const NEW_BUNDLE = '/assets/new.js';
  const SHARED_BUNDLE = '/assets/shared.js';
  const STALE_BUNDLE = '/assets/stale-Ab12Cd34.js';

  const shellDocumentHtml = (bundlePaths: string[]): string =>
    `<!doctype html><html><head>${bundlePaths
      .map(
        (bundlePath) => `<script type="module" src="${bundlePath}"></script>`,
      )
      .join('')}</head><body></body></html>`;

  const htmlResponse = (body: string, status = 200): UndiciResponse =>
    new UndiciResponse(body, {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

  const requestedUrl = (input: unknown): string =>
    typeof input === 'string' ? input : (input as { url: string }).url;

  const requestedPaths = (harness: SwHarness): string[] =>
    harness.mockFetch.mock.calls.map(
      ([input]) => new URL(requestedUrl(input), ORIGIN).pathname,
    );

  const navigationRequest = (path: string): FakeFetchRequest => ({
    method: 'GET',
    url: `${ORIGIN}${path}`,
    mode: 'navigate',
  });

  function seedShell(
    harness: SwHarness,
    bundlePaths: string[],
  ): UndiciResponse {
    const savedShell = htmlResponse(shellDocumentHtml(bundlePaths));
    harness.seedCacheEntry(SHELL_CACHE_NAME, '/', savedShell);
    for (const bundlePath of bundlePaths) {
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        bundlePath,
        new UndiciResponse(`saved ${bundlePath}`),
      );
    }
    return savedShell;
  }

  function routeShellFetch(
    harness: SwHarness,
    shell: () => Promise<UndiciResponse>,
  ): void {
    harness.mockFetch.mockImplementation((input: unknown) => {
      const requestPath = new URL(requestedUrl(input), ORIGIN).pathname;
      if (requestPath === '/') {
        return shell();
      }
      return Promise.resolve(new UndiciResponse(`network ${requestPath}`));
    });
  }

  it.each(['/', '/projects/some-project'])(
    'sends %s with a token query to the network even when a shell is cached',
    async (pagePath) => {
      const harness = createSwHarness();
      seedShell(harness, [OLD_BUNDLE]);
      const networkResponse = new UndiciResponse('network-with-token');
      harness.mockFetch.mockResolvedValue(networkResponse);

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${pagePath}?k=token-value`,
        mode: 'navigate',
      });

      await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
        networkResponse,
      );
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
      const requested = new URL(
        requestedUrl(harness.mockFetch.mock.calls[0][0]),
        ORIGIN,
      );
      expect(requested.searchParams.get('k')).toBe('token-value');
    },
  );

  it('does not fetch any bundle when the refreshed shell HTML equals the saved one', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const savedShellHtml = shellDocumentHtml([OLD_BUNDLE]);
    harness.seedCacheEntry(SHELL_CACHE_NAME, '/', htmlResponse(savedShellHtml));
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      OLD_BUNDLE,
      new UndiciResponse('saved old'),
    );
    routeShellFetch(harness, () =>
      Promise.resolve(htmlResponse(savedShellHtml)),
    );

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/projects/some-project'),
    );
    await event.respondWith.mock.calls[0][0];

    expect(requestedPaths(harness)).toEqual(['/']);
  });

  it('keeps the parts the returned old screen references and removes only parts neither screen references', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    seedShell(harness, [OLD_BUNDLE, SHARED_BUNDLE]);
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      STALE_BUNDLE,
      new UndiciResponse('saved stale'),
    );
    routeShellFetch(harness, () =>
      Promise.resolve(
        htmlResponse(shellDocumentHtml([NEW_BUNDLE, SHARED_BUNDLE])),
      ),
    );

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/projects/some-project'),
    );
    await event.respondWith.mock.calls[0][0];

    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
    const storedShell = shellCache.get('/') as UndiciResponse | undefined;
    await expect(storedShell?.text()).resolves.toContain(NEW_BUNDLE);
    expect(shellCache.has(NEW_BUNDLE)).toBe(true);
    expect(shellCache.has(SHARED_BUNDLE)).toBe(true);
    expect(shellCache.has(OLD_BUNDLE)).toBe(true);
    expect(shellCache.has(STALE_BUNDLE)).toBe(false);
  });

  const failedRefreshCases: {
    name: string;
    serverShell: () => Promise<UndiciResponse>;
  }[] = [
    {
      name: 'a 401 response',
      serverShell: () => Promise.resolve(htmlResponse('unauthorized', 401)),
    },
    {
      name: 'a 500 response',
      serverShell: () => Promise.resolve(htmlResponse('server error', 500)),
    },
    {
      name: 'a rejected request',
      serverShell: () => Promise.reject(new Error('shell fetch failed')),
    },
  ];

  it.each(failedRefreshCases)(
    'changes nothing and logs a warning when the refresh fails with $name',
    async ({ serverShell }) => {
      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const savedShell = seedShell(harness, [OLD_BUNDLE]);
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        STALE_BUNDLE,
        new UndiciResponse('saved stale'),
      );
      routeShellFetch(harness, serverShell);

      const event = dispatchFetchEvent(
        harness,
        navigationRequest('/projects/some-project'),
      );
      await event.respondWith.mock.calls[0][0];
      await flushMicrotasks();

      const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
      expect(shellCache.get('/')).toBe(savedShell);
      expect(shellCache.has(OLD_BUNDLE)).toBe(true);
      expect(shellCache.has(STALE_BUNDLE)).toBe(true);
      expect(requestedPaths(harness)).toEqual(['/']);
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    },
  );

  it('runs one background refresh at a time while navigations are answered from the saved shell', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const savedShell = seedShell(harness, [OLD_BUNDLE]);
    let resolveRefresh: (response: UndiciResponse) => void = () => undefined;
    routeShellFetch(
      harness,
      () =>
        new Promise<UndiciResponse>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const handler = harness.listeners.fetch;
    if (handler === undefined) {
      throw new Error('sw.js did not register a fetch listener');
    }
    const waitUntilPromises: Promise<unknown>[] = [];
    const firstEvent = createFetchEvent(
      navigationRequest('/projects/first'),
      waitUntilPromises,
    );
    const secondEvent = createFetchEvent(
      navigationRequest('/projects/second'),
      waitUntilPromises,
    );
    handler(firstEvent);
    handler(secondEvent);

    await expect(firstEvent.respondWith.mock.calls[0][0]).resolves.toBe(
      savedShell,
    );
    await expect(secondEvent.respondWith.mock.calls[0][0]).resolves.toBe(
      savedShell,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(requestedPaths(harness).filter((path) => path === '/')).toHaveLength(
      1,
    );

    resolveRefresh(htmlResponse(shellDocumentHtml([OLD_BUNDLE])));
    await Promise.all(waitUntilPromises);
  });

  const refreshMessageCases: {
    name: string;
    serverShell: () => Promise<UndiciResponse>;
    expected: { updated: boolean; current: boolean };
  }[] = [
    {
      name: 'the refreshed shell replaces the saved one',
      serverShell: () =>
        Promise.resolve(htmlResponse(shellDocumentHtml([NEW_BUNDLE]))),
      expected: { updated: true, current: true },
    },
    {
      name: 'the saved shell already equals the server HTML',
      serverShell: () =>
        Promise.resolve(htmlResponse(shellDocumentHtml([OLD_BUNDLE]))),
      expected: { updated: false, current: true },
    },
    {
      name: 'the refresh fails with a 500 response',
      serverShell: () => Promise.resolve(htmlResponse('server error', 500)),
      expected: { updated: false, current: false },
    },
  ];

  it.each(refreshMessageCases)(
    'replies with the refresh outcome when $name',
    async ({ serverShell, expected }) => {
      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const harness = createSwHarness();
      seedShell(harness, [OLD_BUNDLE]);
      routeShellFetch(harness, serverShell);
      const messageHandler = harness.listeners.message;
      if (messageHandler === undefined) {
        throw new Error('sw.js did not register a message listener');
      }
      const channel = new MessageChannel();
      const replyTimeoutMarker = null;
      let replyTimeoutId: ReturnType<typeof setTimeout> | undefined;
      const reply = Promise.race<unknown>([
        new Promise<unknown>((resolve) => {
          channel.port2.once('message', resolve);
        }),
        new Promise<unknown>((resolve) => {
          replyTimeoutId = setTimeout(() => resolve(replyTimeoutMarker), 200);
        }),
      ]);
      const waitUntilPromises: Promise<unknown>[] = [];
      messageHandler({
        data: { type: 'refresh-console-shell' },
        ports: [channel.port1],
        waitUntil: jest.fn((promise: Promise<unknown>) => {
          waitUntilPromises.push(promise);
        }),
      });

      await expect(reply).resolves.toEqual(expected);
      if (replyTimeoutId !== undefined) clearTimeout(replyTimeoutId);
      await Promise.all(waitUntilPromises);
      channel.port1.close();
      channel.port2.close();
      warnSpy.mockRestore();
    },
  );

  it('leaves a /v2/ navigation out of the service worker even when a shell is saved', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    seedShell(harness, [OLD_BUNDLE]);

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/v2/projects/acme/prs'),
    );

    expect(event.respondWith).not.toHaveBeenCalled();
    expect(requestedPaths(harness)).toEqual([]);
  });

  it('leaves the mermaid frame navigation to the network even when a shell is saved', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    seedShell(harness, [OLD_BUNDLE]);
    const networkResponse = new UndiciResponse('network-frame');
    harness.mockFetch.mockResolvedValue(networkResponse);

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/mermaid-frame.html'),
    );

    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
    expect(requestedPaths(harness)).toContain('/mermaid-frame.html');
  });
});
