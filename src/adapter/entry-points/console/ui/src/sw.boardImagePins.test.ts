import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type CacheRequest = string | { url: string };
type CacheStore = Map<string, unknown>;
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
  source?: { id: string };
  ports?: MessagePort[];
  waitUntil: (promise: Promise<unknown>) => void;
};
type FetchEventShape = {
  request: {
    url: string;
    method: string;
    headers: { get: (name: string) => string | null };
    destination?: string;
    mode?: string;
  };
  respondWith: (promise: Promise<unknown>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
};
type ServiceWorkerEvent = MessageEventShape | FetchEventShape;
type CacheEntry = {
  store: CacheStore;
  put: jest.Mock;
  match: jest.Mock;
  keys: jest.Mock;
  delete: jest.Mock;
};
type Harness = {
  listeners: Record<string, (event: ServiceWorkerEvent) => void>;
  stores: Map<string, CacheStore>;
  pinCache: CacheEntry;
  waitUntilPromises: Promise<unknown>[];
  clientsMatchAll: jest.Mock;
  networkFetch: jest.Mock;
  imageDeleteUrls: string[];
};

Object.assign(globalThis, { MessagePort, MessageChannel });

const requireUndici = createRequire(__filename);
const { Response: UndiciResponse } = requireUndici(
  'undici',
) as typeof import('undici');

const swSource = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf8',
);
const origin = 'http://localhost';
const itemUrl = 'https://github.com/owner/repository/issues/1';
const pinCacheName = 'console-image-pins-v1';

const imageUrl = (name: string): string =>
  `https://user-images.githubusercontent.com/assets/${name}`;

const proxyUrl = (source: string): string =>
  `${origin}/api/img?url=${encodeURIComponent(source)}&itemUrl=${encodeURIComponent(itemUrl)}`;

const imageKey = (source: string): string =>
  `${origin}/api/img?url=${encodeURIComponent(source)}&repo=${encodeURIComponent('owner/repository')}`;

const pinKey = (boardKey: string, source: string): string =>
  `${imageKey(source)}&pinClient=${encodeURIComponent(`board:${boardKey}`)}`;

const requestUrl = (request: CacheRequest): string =>
  typeof request === 'string' ? request : request.url;

const createHarness = (
  stores = new Map<string, CacheStore>(),
  pinPutFailures: Error[] = [],
  pinDeleteFailures: Error[] = [],
): Harness => {
  const listeners: Record<string, (event: ServiceWorkerEvent) => void> = {};
  const waitUntilPromises: Promise<unknown>[] = [];
  const cacheEntries = new Map<string, CacheEntry>();
  const imageDeleteUrls: string[] = [];
  let pinCache: CacheEntry | undefined;
  const open = jest.fn(async (name: string) => {
    let store = stores.get(name);
    if (store === undefined) {
      store = new Map();
      stores.set(name, store);
    }
    const existingEntry = cacheEntries.get(name);
    if (existingEntry !== undefined) {
      if (name === pinCacheName) pinCache = existingEntry;
      return existingEntry;
    }
    const cacheEntry: CacheEntry = {
      store,
      put: jest.fn(async (request: CacheRequest, response: unknown) => {
        const failure =
          name === pinCacheName ? pinPutFailures.shift() : undefined;
        if (failure !== undefined) throw failure;
        store?.set(requestUrl(request), response);
      }),
      match: jest.fn(async (request: CacheRequest) =>
        store?.get(requestUrl(request)),
      ),
      keys: jest.fn(async () =>
        [...(store?.keys() ?? [])].map((url) => ({ url })),
      ),
      delete: jest.fn(async (request: CacheRequest) => {
        const failure =
          name === pinCacheName ? pinDeleteFailures.shift() : undefined;
        if (failure !== undefined) throw failure;
        if (name === 'console-image-v1') {
          imageDeleteUrls.push(requestUrl(request));
        }
        return store?.delete(requestUrl(request)) ?? false;
      }),
    };
    cacheEntries.set(name, cacheEntry);
    if (name === pinCacheName) {
      pinCache = cacheEntry;
    }
    return cacheEntry;
  });
  const clientsMatchAll = jest.fn(async () => []);
  const networkFetch = jest.fn();
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (
        type: string,
        listener: (event: ServiceWorkerEvent) => void,
      ) => {
        listeners[type] = listener;
      },
      clients: { matchAll: clientsMatchAll },
    },
    caches: { open },
    fetch: networkFetch,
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
    get pinCache() {
      if (pinCache === undefined) {
        throw new Error('pin cache has not been opened');
      }
      return pinCache;
    },
    waitUntilPromises,
    clientsMatchAll,
    networkFetch,
    imageDeleteUrls,
  };
};

const sendClientProtection = async (
  harness: Harness,
  clientId: string,
  sources: string[],
): Promise<void> => {
  const waitUntil = jest.fn((promise: Promise<unknown>) => {
    harness.waitUntilPromises.push(promise);
  });
  harness.listeners.message({
    data: {
      type: 'console-image-protect',
      imageProxyUrls: sources.map(proxyUrl),
    },
    source: { id: clientId },
    waitUntil,
  });
  await Promise.allSettled(harness.waitUntilPromises.splice(0));
};

const sendImageFetch = async (
  harness: Harness,
  source: string,
): Promise<void> => {
  harness.networkFetch.mockResolvedValueOnce(
    new UndiciResponse('image', {
      headers: { 'content-type': 'image/png' },
    }),
  );
  const waitUntilPromises: Promise<unknown>[] = [];
  const event: FetchEventShape = {
    request: {
      url: proxyUrl(source),
      method: 'GET',
      headers: { get: () => null },
    },
    respondWith: (promise) => {
      void promise;
    },
    waitUntil: (promise) => {
      waitUntilPromises.push(promise);
    },
  };
  let responsePromise: Promise<unknown> | undefined;
  event.respondWith = (promise) => {
    responsePromise = promise;
  };
  harness.listeners.fetch(event);
  await responsePromise;
  await Promise.all(waitUntilPromises);
};

const sendBoardProtection = async (
  harness: Harness,
  boardGroups: MessageEventShape['data']['boardGroups'],
  sourceId?: string,
): Promise<void> => {
  const waitUntil = jest.fn((promise: Promise<unknown>) => {
    harness.waitUntilPromises.push(promise);
  });
  harness.listeners.message({
    data: {
      type: 'console-image-protect',
      imageProxyUrls: [],
      boardGroups,
    },
    source: sourceId === undefined ? undefined : { id: sourceId },
    waitUntil,
  });
  await Promise.allSettled(harness.waitUntilPromises.splice(0));
};

const sendBoardProtectionWithReply = async (
  harness: Harness,
  boardGroups: MessageEventShape['data']['boardGroups'],
): Promise<boolean | undefined> => {
  const channel = new MessageChannel();
  const reply = new Promise<boolean | undefined>((resolve) => {
    channel.port1.on('message', (message: { written?: boolean }) => {
      resolve(message.written);
    });
  });
  const waitUntil = jest.fn((promise: Promise<unknown>) => {
    harness.waitUntilPromises.push(promise);
  });
  harness.listeners.message({
    data: { type: 'console-image-protect', imageProxyUrls: [], boardGroups },
    ports: [channel.port2],
    waitUntil,
  });
  await Promise.allSettled(harness.waitUntilPromises.splice(0));
  return Promise.race([
    reply,
    new Promise<undefined>((resolve) => setTimeout(resolve, 50)),
  ]);
};

const boardGroup = (
  boardKey: string,
  sources: string[],
  releasedSources: string[] = [],
) => ({
  boardKey,
  imageProxyUrls: sources.map(proxyUrl),
  releasedImageProxyUrls: releasedSources.map(proxyUrl),
});

describe('service worker board image pins', () => {
  it('stores, releases, preserves, and deduplicates board pins', async () => {
    const harness = createHarness();
    const first = imageUrl('first');
    const second = imageUrl('second');
    const released = imageUrl('released');
    const other = imageUrl('other');

    await sendBoardProtection(harness, [
      boardGroup('board-a', [first, second, released]),
      boardGroup('board-b', [other]),
    ]);
    const pins = harness.stores.get(pinCacheName);
    expect(pins).toEqual(
      new Map([
        [pinKey('board-a', first), expect.any(UndiciResponse)],
        [pinKey('board-a', second), expect.any(UndiciResponse)],
        [pinKey('board-a', released), expect.any(UndiciResponse)],
        [pinKey('board-b', other), expect.any(UndiciResponse)],
      ]),
    );

    const pinPutCount = pins === undefined ? 0 : pins.size;
    await sendBoardProtection(harness, [
      boardGroup('board-a', [first, second, released], [released]),
    ]);
    expect(harness.stores.get(pinCacheName)?.size).toBe(pinPutCount);

    await sendBoardProtection(harness, [
      boardGroup('board-a', [first, second], [released]),
    ]);
    expect(harness.stores.get(pinCacheName)).toEqual(
      new Map([
        [pinKey('board-a', first), expect.any(UndiciResponse)],
        [pinKey('board-a', second), expect.any(UndiciResponse)],
        [pinKey('board-b', other), expect.any(UndiciResponse)],
      ]),
    );
  });

  it('honours pins from an earlier service worker instance after restart', async () => {
    const stores = new Map<string, CacheStore>();
    const source = imageUrl('existing');
    const firstHarness = createHarness(stores);
    await sendBoardProtection(firstHarness, [boardGroup('board-a', [source])]);
    const storedPins = stores.get(pinCacheName);
    expect(storedPins?.size).toBe(1);

    const restartedHarness = createHarness(stores);
    await sendBoardProtection(restartedHarness, [
      boardGroup('board-a', [source]),
    ]);
    expect(stores.get(pinCacheName)?.size).toBe(1);

    await sendBoardProtection(restartedHarness, [
      boardGroup('board-a', [], [source]),
    ]);
    expect(stores.get(pinCacheName)?.size).toBe(0);
  });

  it('retries a failed pin write on a later message', async () => {
    const harness = createHarness(new Map<string, CacheStore>(), [
      new Error('pin write failed'),
    ]);
    const source = imageUrl('retry');

    await sendBoardProtection(harness, [boardGroup('board-a', [source])]);
    await sendBoardProtection(harness, [boardGroup('board-a', [source])]);

    expect(
      harness.stores.get(pinCacheName)?.has(pinKey('board-a', source)),
    ).toBe(true);
  });

  it('reports a failed write and repairs it after a worker restart', async () => {
    const stores = new Map<string, CacheStore>();
    const source = imageUrl('restart-retry');
    const firstHarness = createHarness(stores, [new Error('pin write failed')]);

    await expect(
      sendBoardProtectionWithReply(firstHarness, [
        boardGroup('board-a', [source]),
      ]),
    ).resolves.toBe(false);
    expect(stores.get(pinCacheName)?.has(pinKey('board-a', source))).toBe(
      false,
    );

    const restartedHarness = createHarness(stores);
    await expect(
      sendBoardProtectionWithReply(restartedHarness, [
        boardGroup('board-a', [source]),
      ]),
    ).resolves.toBe(true);
    expect(stores.get(pinCacheName)?.has(pinKey('board-a', source))).toBe(true);
  });

  it('warns when a board pin write fails and replies with written false', async () => {
    const error = new Error('pin write failed');
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const harness = createHarness(new Map<string, CacheStore>(), [error]);
    const source = imageUrl('warn-on-failure');

    try {
      await expect(
        sendBoardProtectionWithReply(harness, [
          boardGroup('board-a', [source]),
        ]),
      ).resolves.toBe(false);
      expect(warn).toHaveBeenCalledWith(
        'Failed to write console board image pins:',
        error,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('does not write a failed pin again once the board released it', async () => {
    const harness = createHarness(new Map<string, CacheStore>(), [
      new Error('pin write failed'),
    ]);
    const source = imageUrl('retry-released');

    await sendBoardProtection(harness, [boardGroup('board-a', [source])]);
    await sendBoardProtection(harness, [boardGroup('board-a', [], [source])]);
    await sendBoardProtection(harness, []);

    expect(
      harness.stores.get(pinCacheName)?.has(pinKey('board-a', source)),
    ).toBe(false);
  });

  it('releases a pin after a failed delete on a later message', async () => {
    const harness = createHarness(
      new Map<string, CacheStore>(),
      [],
      [new Error('pin delete failed')],
    );
    const source = imageUrl('delete-retry');

    await sendBoardProtection(harness, [boardGroup('board-a', [source])]);
    await sendBoardProtection(harness, [boardGroup('board-a', [], [source])]);
    expect(
      harness.stores.get(pinCacheName)?.has(pinKey('board-a', source)),
    ).toBe(true);

    await sendBoardProtection(harness, [boardGroup('board-a', [], [source])]);
    expect(
      harness.stores.get(pinCacheName)?.has(pinKey('board-a', source)),
    ).toBe(false);
  });

  it('shares one board state between tabs with different event source ids', async () => {
    const harness = createHarness();
    const first = imageUrl('tab-first');
    const second = imageUrl('tab-second');

    await sendBoardProtection(
      harness,
      [boardGroup('board-a', [first])],
      'tab-first',
    );
    await sendBoardProtection(
      harness,
      [boardGroup('board-a', [second], [first])],
      'tab-second',
    );

    expect(harness.stores.get(pinCacheName)).toEqual(
      new Map([[pinKey('board-a', second), expect.any(UndiciResponse)]]),
    );
  });

  it('preserves pins written by an older service worker instance', async () => {
    const stores = new Map<string, CacheStore>();
    const newerHarness = createHarness(stores);
    const olderHarness = createHarness(stores);
    const existing = imageUrl('older-instance');
    const added = imageUrl('newer-instance');

    await sendBoardProtection(olderHarness, [
      boardGroup('board-a', [existing]),
    ]);
    await sendBoardProtection(newerHarness, [
      boardGroup('board-a', [existing, added]),
    ]);

    expect(stores.get(pinCacheName)).toEqual(
      new Map([
        [pinKey('board-a', existing), expect.any(UndiciResponse)],
        [pinKey('board-a', added), expect.any(UndiciResponse)],
      ]),
    );
  });

  it('lists the pins cache at most once across many board messages', async () => {
    const harness = createHarness();
    const boardSources = Array.from({ length: 12 }, (_, index) =>
      imageUrl(`board-${index}`),
    );

    for (let index = 0; index < boardSources.length; index += 1) {
      await sendBoardProtection(harness, [
        boardGroup(`board-${index}`, [boardSources[index]]),
      ]);
    }

    const pins = harness.stores.get(pinCacheName);
    expect(pins?.size).toBe(boardSources.length);
    expect(harness.pinCache.keys).toHaveBeenCalledTimes(1);
    expect([...(pins?.keys() ?? [])].sort()).toEqual(
      boardSources
        .map((source, index) => pinKey(`board-${index}`, source))
        .sort(),
    );
  });

  it('evicts unprotected images in insertion order while keeping board pins', async () => {
    const harness = createHarness();
    const sources = Array.from({ length: 304 }, (_, index) =>
      imageUrl(`trim-board-${index}`),
    );
    const protectedSources = [sources[0], sources[2]];

    await sendBoardProtection(harness, [
      boardGroup('board-a', protectedSources),
    ]);
    harness.clientsMatchAll.mockClear();
    for (const source of sources) {
      await sendImageFetch(harness, source);
    }

    const imageCache = harness.stores.get('console-image-v1');
    expect([...(imageCache?.keys() ?? [])]).toEqual(
      sources
        .filter((source) => ![sources[1], sources[3]].includes(source))
        .map(imageKey),
    );
    expect(
      harness.stores.get('console-image-v1')?.has(imageKey(sources[0])),
    ).toBe(true);
    expect(
      harness.stores.get('console-image-v1')?.has(imageKey(sources[2])),
    ).toBe(true);
    expect(
      harness.stores.get('console-image-v1')?.has(imageKey(sources[1])),
    ).toBe(false);
    expect(
      harness.stores.get('console-image-v1')?.has(imageKey(sources[3])),
    ).toBe(false);
    expect(harness.imageDeleteUrls).toEqual([
      imageKey(sources[1]),
      imageKey(sources[3]),
    ]);
  });

  it('evicts departed client images while keeping live client images', async () => {
    const harness = createHarness();
    const sources = Array.from({ length: 302 }, (_, index) =>
      imageUrl(`trim-client-${index}`),
    );
    const departedClientId = 'departed-client';
    const liveClientId = 'live-client';

    await sendClientProtection(harness, departedClientId, [sources[0]]);
    await sendClientProtection(harness, liveClientId, [sources[1]]);
    harness.clientsMatchAll.mockResolvedValue([{ id: liveClientId }]);
    for (const source of sources) {
      await sendImageFetch(harness, source);
    }

    const imageCache = harness.stores.get('console-image-v1');
    expect([...(imageCache?.keys() ?? [])]).toEqual(
      sources.filter((source) => source !== sources[0]).map(imageKey),
    );
    expect(imageCache?.has(imageKey(sources[0]))).toBe(false);
    expect(imageCache?.has(imageKey(sources[1]))).toBe(true);
    expect(harness.clientsMatchAll).toHaveBeenCalled();
    expect(harness.imageDeleteUrls).toEqual([imageKey(sources[0])]);
    expect(harness.stores.get('console-image-v1')?.size).toBe(301);
  });

  it('consults clients only while hydrating when only board pin groups protect over-limit images', async () => {
    const harness = createHarness();
    const sources = Array.from({ length: 304 }, (_, index) =>
      imageUrl(`trim-board-only-${index}`),
    );
    const protectedSources = [sources[0], sources[2]];

    await sendBoardProtection(harness, [
      boardGroup('board-only', protectedSources),
    ]);
    harness.clientsMatchAll.mockClear();
    for (const source of sources) {
      await sendImageFetch(harness, source);
    }

    expect(harness.clientsMatchAll).toHaveBeenCalledTimes(1);
    const imageCache = harness.stores.get('console-image-v1');
    expect([...(imageCache?.keys() ?? [])]).toEqual(
      sources
        .filter((source) => ![sources[1], sources[3]].includes(source))
        .map(imageKey),
    );
  });
});
