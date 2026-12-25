import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type MessageEventShape = {
  data: {
    type: string;
    imageProxyUrls: string[];
    boardGroups?: Array<{
      boardKey: string;
      imageProxyUrls: string[];
      releasedImageProxyUrls: string[];
    }>;
  };
  source: { id: string };
  waitUntil: (promise: Promise<unknown>) => void;
};

type FetchEventShape = {
  request: { method: string; mode: string; url: string };
  respondWith: (promise: Promise<unknown>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
};

type Listener = (event: MessageEventShape | FetchEventShape) => void;
type CacheRequest = string | { url: string };
type CacheOperations = { put: jest.Mock; keys: jest.Mock; match: jest.Mock };

const getRequestUrl = (request: unknown): string =>
  typeof request === 'string'
    ? request
    : typeof request === 'object' &&
        request !== null &&
        'url' in request &&
        typeof request.url === 'string'
      ? request.url
      : '';

const swSource = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf8',
);

Object.assign(globalThis, { MessagePort, MessageChannel });

const {
  Response: UndiciResponse,
}: { Response: typeof globalThis.Response } = require('undici');

const origin = 'http://localhost';
const itemUrl = 'https://owner/repo/issues/1'.replace(
  'https://owner',
  'https://github.com/owner',
);
const itemUrlForRepository = (repository: string): string =>
  `https://github.com/${repository}/issues/1`;

const imageUrl = (host: string, name: string): string =>
  `https://${host}/assets/${name}`;

const proxyUrl = (source: string, requestedItemUrl = itemUrl): string =>
  `${origin}/api/img?url=${encodeURIComponent(source)}&itemUrl=${encodeURIComponent(requestedItemUrl)}`;

const cacheKey = (source: string, requestedItemUrl = itemUrl): string => {
  const repository = new URL(requestedItemUrl).pathname
    .split('/')
    .slice(1, 3)
    .join('/');
  return `${origin}/api/img?url=${encodeURIComponent(source)}&repo=${encodeURIComponent(repository)}`;
};

const createHarness = (
  clientIds: string[],
  options: {
    imageCachePutError?: Error;
    stores?: Map<string, Map<string, unknown>>;
  } = {},
) => {
  const listeners: Record<string, Listener> = {};
  const stores = options.stores ?? new Map<string, Map<string, unknown>>();
  const cacheOperations = new Map<string, CacheOperations>();
  const open = jest.fn(async (name: string) => {
    let store = stores.get(name);
    if (store === undefined) {
      store = new Map();
      stores.set(name, store);
    }
    const existingOperations = cacheOperations.get(name);
    if (existingOperations !== undefined) {
      return {
        put: existingOperations.put,
        match: existingOperations.match,
        delete: jest.fn(async (request: CacheRequest) =>
          store?.delete(getRequestUrl(request)),
        ),
        keys: existingOperations.keys,
      };
    }
    const put = jest.fn(async (request: CacheRequest, response: unknown) => {
      if (name === 'console-image-v1' && options.imageCachePutError) {
        throw options.imageCachePutError;
      }
      store?.set(getRequestUrl(request), response);
    });
    const match = jest.fn(async (request: CacheRequest) =>
      store?.get(getRequestUrl(request)),
    );
    const keys = jest.fn(async () =>
      [...(store?.keys() ?? [])].map((url) => ({ url })),
    );
    cacheOperations.set(name, { put, match, keys });
    return {
      put,
      match,
      delete: jest.fn(async (request: CacheRequest) =>
        store?.delete(getRequestUrl(request)),
      ),
      keys,
    };
  });
  const mockFetch = jest.fn();
  const waitUntilPromises: Promise<unknown>[] = [];
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (type: string, listener: Listener) => {
        listeners[type] = listener;
      },
      clients: {
        matchAll: jest.fn(async () => clientIds.map((id) => ({ id }))),
      },
    },
    caches: { open },
    fetch: mockFetch,
    URL,
    Response: UndiciResponse,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSource, context);
  return {
    listeners,
    stores,
    mockFetch,
    waitUntilPromises,
    cacheOperations,
    open,
  };
};

const createDeferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolvePromise: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
};

const sendProtection = async (
  harness: ReturnType<typeof createHarness>,
  clientId: string,
  sources: string[],
  requestedItemUrl = itemUrl,
): Promise<void> => {
  const waitUntil = jest.fn((promise: Promise<unknown>) => {
    harness.waitUntilPromises.push(promise);
  });
  harness.listeners.message({
    data: {
      type: 'console-image-protect',
      imageProxyUrls: sources.map((source) =>
        proxyUrl(source, requestedItemUrl),
      ),
    },
    source: { id: clientId },
    waitUntil,
  });
  await Promise.all(harness.waitUntilPromises.splice(0));
};

const sendBoardProtection = async (
  harness: ReturnType<typeof createHarness>,
  boardKey: string,
  sources: string[],
  releasedSources: string[] = [],
): Promise<void> => {
  const waitUntil = jest.fn((promise: Promise<unknown>) => {
    harness.waitUntilPromises.push(promise);
  });
  harness.listeners.message({
    data: {
      type: 'console-image-protect',
      imageProxyUrls: [],
      boardGroups: [
        {
          boardKey,
          imageProxyUrls: sources.map((source) => proxyUrl(source)),
          releasedImageProxyUrls: releasedSources.map((source) =>
            proxyUrl(source),
          ),
        },
      ],
    },
    source: { id: `window-${Math.random()}` },
    waitUntil,
  });
  await Promise.all(harness.waitUntilPromises.splice(0));
};

const fetchImage = async (
  harness: ReturnType<typeof createHarness>,
  source: string,
  requestedItemUrl = itemUrl,
): Promise<unknown> => {
  const event = {
    request: {
      method: 'GET',
      mode: 'cors',
      url: proxyUrl(source, requestedItemUrl),
    },
    respondWith: jest.fn(),
    waitUntil: jest.fn((promise: Promise<unknown>) => {
      harness.waitUntilPromises.push(promise);
    }),
  };
  harness.listeners.fetch(event);
  const responsePromise = event.respondWith.mock.calls[0][0];
  await Promise.allSettled([responsePromise]);
  await Promise.allSettled(harness.waitUntilPromises);
  return responsePromise;
};

describe('offline image cache retention', () => {
  it('evicts only unprotected images and keeps protection from every client', async () => {
    const harness = createHarness(['tab-a', 'tab-b']);
    const imageCache = new Map<string, unknown>();
    for (let index = 0; index < 301; index += 1) {
      imageCache.set(
        cacheKey(
          imageUrl('user-images.githubusercontent.com', `unprotected-${index}`),
        ),
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    const protectedA = imageUrl(
      'user-images.githubusercontent.com',
      'protected-a',
    );
    const protectedB = imageUrl(
      'user-images.githubusercontent.com',
      'protected-b',
    );
    imageCache.set(
      cacheKey(protectedA),
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    imageCache.set(
      cacheKey(protectedB),
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    const store = harness.stores;
    store.set('console-image-v1', imageCache);
    await sendProtection(harness, 'tab-a', [protectedA]);
    await sendProtection(harness, 'tab-b', [protectedB]);
    const added = imageUrl('user-images.githubusercontent.com', 'added');
    harness.mockFetch.mockResolvedValue(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    await fetchImage(harness, added);
    expect(imageCache.has(cacheKey(protectedA))).toBe(true);
    expect(imageCache.has(cacheKey(protectedB))).toBe(true);
    expect(
      [...imageCache.keys()].filter((key) =>
        key.startsWith(`${origin}/api/img`),
      ),
    ).toHaveLength(302);
  });

  it('keeps the board protection of a closed client after the browser restarts', async () => {
    const beforeRestart = createHarness(['tab-old']);
    const imageCache = new Map<string, unknown>();
    const boardImage = imageUrl(
      'user-images.githubusercontent.com',
      'board-image',
    );
    imageCache.set(
      cacheKey(boardImage),
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    for (let index = 0; index < 301; index += 1) {
      imageCache.set(
        cacheKey(
          imageUrl('user-images.githubusercontent.com', `unprotected-${index}`),
        ),
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    beforeRestart.stores.set('console-image-v1', imageCache);
    await sendBoardProtection(beforeRestart, 'project-a', [boardImage]);

    const afterRestart = createHarness(['tab-new'], {
      stores: beforeRestart.stores,
    });
    const added = imageUrl('user-images.githubusercontent.com', 'added');
    afterRestart.mockFetch.mockResolvedValue(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    await fetchImage(afterRestart, added);
    expect(imageCache.has(cacheKey(boardImage))).toBe(true);
  });

  it('stores one pin per image of a board, not one per page load', async () => {
    const stores = new Map<string, Map<string, unknown>>();
    const boardSources = Array.from({ length: 10 }, (_, index) =>
      imageUrl('user-images.githubusercontent.com', `board-${index}`),
    );
    for (const clientId of ['tab-1', 'tab-2', 'tab-3']) {
      const harness = createHarness([clientId], { stores });
      await sendBoardProtection(harness, 'project-a', boardSources);
    }
    expect(stores.get('console-image-pins-v1')?.size).toBe(10);
  });

  it('writes repeated board pin messages without scanning the pins cache', async () => {
    const harness = createHarness(['tab-1']);
    const source = imageUrl('user-images.githubusercontent.com', 'board');

    await sendBoardProtection(harness, 'project-a', [source]);
    await sendBoardProtection(harness, 'project-a', [source]);

    const pinOperations = harness.cacheOperations.get('console-image-pins-v1');
    if (pinOperations === undefined) {
      throw new Error('the image pins cache was not opened');
    }
    expect(pinOperations.keys).not.toHaveBeenCalled();
    expect(pinOperations.match).toHaveBeenCalled();
    expect(harness.stores.get('console-image-pins-v1')?.size).toBe(1);
  });

  it('keeps the image cache snapshot across overlapping trims', async () => {
    const harness = createHarness([]);
    const imageCache = new Map<string, unknown>();
    for (let index = 0; index < 300; index += 1) {
      imageCache.set(
        `${origin}/api/img?url=old-${index}`,
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    harness.stores.set('console-image-v1', imageCache);
    await harness.open('console-image-v1');
    harness.mockFetch.mockResolvedValue(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    const imageCacheOperations =
      harness.cacheOperations.get('console-image-v1');
    if (imageCacheOperations === undefined) {
      throw new Error('the image cache was not opened');
    }
    const firstKeysEntered = createDeferred();
    const releaseFirstKeys = createDeferred();
    imageCacheOperations.keys.mockImplementationOnce(async () => {
      firstKeysEntered.resolve();
      await releaseFirstKeys.promise;
      return [...imageCache.keys()].map((url) => ({ url }));
    });

    const firstFetch = fetchImage(
      harness,
      imageUrl('user-images.githubusercontent.com', 'first'),
    );
    await firstKeysEntered.promise;
    const secondFetch = fetchImage(
      harness,
      imageUrl('user-images.githubusercontent.com', 'second'),
    );
    await Promise.resolve();
    await Promise.resolve();
    releaseFirstKeys.resolve();
    await Promise.all([firstFetch, secondFetch]);

    expect(imageCacheOperations.keys).toHaveBeenCalledTimes(1);
  });

  it('releases a board image that the page reports as removed from its board', async () => {
    const stores = new Map<string, Map<string, unknown>>();
    const removed = imageUrl('user-images.githubusercontent.com', 'removed');
    const kept = imageUrl('user-images.githubusercontent.com', 'kept');
    const imageCache = new Map<string, unknown>();
    stores.set('console-image-v1', imageCache);
    for (const source of [removed, kept]) {
      imageCache.set(
        cacheKey(source),
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    const before = createHarness(['tab-old'], { stores });
    await sendBoardProtection(before, 'project-a', [removed, kept]);

    for (let index = 0; index < 301; index += 1) {
      imageCache.set(
        cacheKey(
          imageUrl('user-images.githubusercontent.com', `unprotected-${index}`),
        ),
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    const after = createHarness(['tab-new'], { stores });
    await sendBoardProtection(after, 'project-a', [kept], [removed]);
    after.mockFetch.mockResolvedValue(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    await fetchImage(
      after,
      imageUrl('user-images.githubusercontent.com', 'added'),
    );

    expect(imageCache.has(cacheKey(kept))).toBe(true);
    expect(imageCache.has(cacheKey(removed))).toBe(false);
  });

  it('keeps a board image that a remaining item of the same board still lists, even when another item releases it', async () => {
    const stores = new Map<string, Map<string, unknown>>();
    const shared = imageUrl('user-images.githubusercontent.com', 'shared');
    const imageCache = new Map<string, unknown>();
    stores.set('console-image-v1', imageCache);
    imageCache.set(
      cacheKey(shared),
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    for (let index = 0; index < 301; index += 1) {
      imageCache.set(
        cacheKey(
          imageUrl('user-images.githubusercontent.com', `unprotected-${index}`),
        ),
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    const before = createHarness(['tab-old'], { stores });
    await sendBoardProtection(before, 'project-a', [shared]);

    const after = createHarness(['tab-new'], { stores });
    await sendBoardProtection(after, 'project-a', [shared], [shared]);
    after.mockFetch.mockResolvedValue(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    await fetchImage(
      after,
      imageUrl('user-images.githubusercontent.com', 'added'),
    );

    expect(imageCache.has(cacheKey(shared))).toBe(true);
  });

  it('keeps every image of a board when a restarted page reports an empty or partial set', async () => {
    const stores = new Map<string, Map<string, unknown>>();
    const first = imageUrl('user-images.githubusercontent.com', 'first');
    const second = imageUrl('user-images.githubusercontent.com', 'second');
    const imageCache = new Map<string, unknown>();
    stores.set('console-image-v1', imageCache);
    for (const source of [first, second]) {
      imageCache.set(
        cacheKey(source),
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    for (let index = 0; index < 301; index += 1) {
      imageCache.set(
        cacheKey(
          imageUrl('user-images.githubusercontent.com', `unprotected-${index}`),
        ),
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    const before = createHarness(['tab-old'], { stores });
    await sendBoardProtection(before, 'project-a', [first, second]);

    const after = createHarness(['tab-new'], { stores });
    await sendBoardProtection(after, 'project-a', []);
    await sendBoardProtection(after, 'project-a', [first]);
    after.mockFetch.mockResolvedValue(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    await fetchImage(
      after,
      imageUrl('user-images.githubusercontent.com', 'added'),
    );

    expect(imageCache.has(cacheKey(first))).toBe(true);
    expect(imageCache.has(cacheKey(second))).toBe(true);
  });

  it('keeps content-addressed GitHub images cache-first and immutable', async () => {
    const cases = [
      'user-images.githubusercontent.com',
      'private-user-images.githubusercontent.com',
    ];

    for (const host of cases) {
      const harness = createHarness([]);
      const source = imageUrl(host, 'asset');
      const response = new UndiciResponse(host, {
        headers: { 'content-type': 'image/png' },
      });
      harness.mockFetch.mockResolvedValueOnce(response);

      await expect(fetchImage(harness, source)).resolves.toBe(response);
      expect(
        harness.stores.get('console-image-v1')?.has(cacheKey(source)),
      ).toBe(true);
      harness.mockFetch.mockClear();
      await expect(fetchImage(harness, source)).resolves.toBeDefined();
      expect(harness.mockFetch).not.toHaveBeenCalled();
    }
  });

  it.each(['raw.githubusercontent.com', 'avatars.githubusercontent.com'])(
    'serves a fresh network response and stores mutable %s images under the page key',
    async (host) => {
      const harness = createHarness([]);
      const source = imageUrl(host, 'asset');
      const response = new UndiciResponse(host, {
        headers: { 'content-type': 'image/png' },
      });
      harness.mockFetch.mockResolvedValueOnce(response);

      await expect(fetchImage(harness, source)).resolves.toBe(response);
      const storedResponse = harness.stores
        .get('console-image-v1')
        ?.get(cacheKey(source));
      expect(storedResponse).toBeDefined();
      expect(storedResponse).not.toBe(response);
      expect(storedResponse).toHaveProperty('status', 200);
      expect((storedResponse as Response).headers.get('content-type')).toBe(
        'image/png',
      );
    },
  );

  it.each(['raw.githubusercontent.com', 'avatars.githubusercontent.com'])(
    'serves the stored response when mutable %s images go offline',
    async (host) => {
      const harness = createHarness([]);
      const source = imageUrl(host, 'asset');
      const storedResponse = new UndiciResponse('stored', {
        headers: { 'content-type': 'image/png' },
      });
      harness.stores.set(
        'console-image-v1',
        new Map([[cacheKey(source), storedResponse]]),
      );
      harness.mockFetch.mockRejectedValueOnce(new Error('offline'));

      const response = await fetchImage(harness, source);
      expect(response).toBe(storedResponse);
      expect(response).toHaveProperty('status', 200);
    },
  );

  it('propagates a mutable image cache put failure instead of serving stale content', async () => {
    const cachePutError = new Error('QuotaExceededError');
    const harness = createHarness([], { imageCachePutError: cachePutError });
    const source = imageUrl('raw.githubusercontent.com', 'asset');
    const storedResponse = new UndiciResponse('stored', {
      headers: { 'content-type': 'image/png' },
    });
    harness.stores.set(
      'console-image-v1',
      new Map([[cacheKey(source), storedResponse]]),
    );
    const networkResponse = new UndiciResponse('fresh', {
      headers: { 'content-type': 'image/png' },
    });
    harness.mockFetch.mockResolvedValueOnce(networkResponse);

    await expect(fetchImage(harness, source)).resolves.toBe(networkResponse);
    const waitUntilPromise = harness.waitUntilPromises[0];
    await expect(waitUntilPromise).rejects.toBe(cachePutError);
  });

  it('handles resolved network failures for mutable images', async () => {
    const cases = [
      {
        host: 'raw.githubusercontent.com',
        name: 'stored response',
        hasStoredResponse: true,
        expectedResponse: 'network',
        networkStatus: 502,
        expectedStatus: 502,
        expectedBody: 'bad gateway',
      },
      {
        host: 'raw.githubusercontent.com',
        name: 'uncached network failure',
        hasStoredResponse: false,
        expectedResponse: 'network',
        networkStatus: 502,
        expectedStatus: 502,
        expectedBody: 'bad gateway',
      },
      {
        host: 'avatars.githubusercontent.com',
        name: 'stored response',
        hasStoredResponse: true,
        expectedResponse: 'network',
        networkStatus: 502,
        expectedStatus: 502,
        expectedBody: 'bad gateway',
      },
      {
        host: 'avatars.githubusercontent.com',
        name: 'uncached network failure',
        hasStoredResponse: false,
        expectedResponse: 'network',
        networkStatus: 502,
        expectedStatus: 502,
        expectedBody: 'bad gateway',
      },
      {
        host: 'raw.githubusercontent.com',
        name: 'replaced asset',
        hasStoredResponse: true,
        expectedResponse: 'network',
        networkStatus: 404,
        expectedStatus: 404,
        expectedBody: 'not found',
      },
      {
        host: 'avatars.githubusercontent.com',
        name: 'replaced asset',
        hasStoredResponse: true,
        expectedResponse: 'network',
        networkStatus: 404,
        expectedStatus: 404,
        expectedBody: 'not found',
      },
      {
        host: 'raw.githubusercontent.com',
        name: 'server failure',
        hasStoredResponse: true,
        expectedResponse: 'network',
        networkStatus: 503,
        expectedStatus: 503,
        expectedBody: 'service unavailable',
      },
    ];

    for (const testCase of cases) {
      const harness = createHarness([]);
      const source = imageUrl(testCase.host, testCase.name);
      const storedResponse = new UndiciResponse('stored', {
        headers: { 'content-type': 'image/png' },
      });
      if (testCase.hasStoredResponse) {
        harness.stores.set(
          'console-image-v1',
          new Map([[cacheKey(source), storedResponse]]),
        );
      }
      const networkResponse = new UndiciResponse(testCase.expectedBody, {
        status: testCase.networkStatus,
        headers: { 'content-type': 'text/plain' },
      });
      harness.mockFetch.mockResolvedValueOnce(networkResponse);

      const response = await fetchImage(harness, source);

      expect(response).toBe(
        testCase.expectedResponse === 'stored'
          ? storedResponse
          : networkResponse,
      );
      expect(response).toHaveProperty('status', testCase.expectedStatus);
      await expect((response as Response).text()).resolves.toBe(
        testCase.expectedBody,
      );
    }
  });

  it('propagates the network error for an uncached mutable image offline', async () => {
    const harness = createHarness([]);
    harness.mockFetch.mockRejectedValueOnce(new Error('offline'));

    await expect(
      fetchImage(harness, imageUrl('raw.githubusercontent.com', 'asset')),
    ).rejects.toThrow('offline');
  });

  it('shares and protects separate image keys across repositories', async () => {
    const source = imageUrl('raw.githubusercontent.com', 'shared');
    const repositoryA = itemUrlForRepository('owner/repository-a');
    const repositoryB = itemUrlForRepository('owner/repository-b');
    const harness = createHarness(['tab-a', 'tab-b']);
    await sendProtection(harness, 'tab-a', [source], repositoryA);
    await sendProtection(harness, 'tab-b', [source], repositoryB);

    const repositoryAKey = cacheKey(source, repositoryA);
    const repositoryBKey = cacheKey(source, repositoryB);
    const sharedResponse = new UndiciResponse('shared', {
      headers: { 'content-type': 'image/png' },
    });

    const imageCache = new Map<string, unknown>([
      [repositoryAKey, sharedResponse],
    ]);
    for (let index = 0; index < 300; index += 1) {
      imageCache.set(
        `${origin}/api/img?url=unprotected-${index}`,
        new UndiciResponse('image', {
          headers: { 'content-type': 'image/png' },
        }),
      );
    }
    harness.stores.set('console-image-v1', imageCache);
    harness.mockFetch.mockRejectedValueOnce(new Error('offline'));
    await expect(fetchImage(harness, source, repositoryB)).rejects.toThrow(
      'offline',
    );
    imageCache.set(repositoryBKey, sharedResponse);
    await sendProtection(harness, 'tab-a', [], repositoryA);
    harness.mockFetch.mockResolvedValueOnce(
      new UndiciResponse('new', { headers: { 'content-type': 'image/png' } }),
    );
    await fetchImage(
      harness,
      imageUrl('user-images.githubusercontent.com', 'new'),
    );

    expect(repositoryAKey).not.toBe(repositoryBKey);
    const pins = harness.stores.get('console-image-pins-v1');
    const protectedKeys = [...(pins?.keys() ?? [])].map((key) =>
      key.replace(/&pinClient=.*$/, ''),
    );
    expect(new Set(protectedKeys)).toEqual(new Set([repositoryBKey]));
    expect(imageCache.has(repositoryAKey)).toBe(false);
    expect(imageCache.has(repositoryBKey)).toBe(true);
  });
});
