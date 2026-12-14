import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type MessageEventShape = {
  data: { type: string; imageProxyUrls: string[] };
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

const imageUrl = (host: string, name: string): string =>
  `https://${host}/assets/${name}`;

const proxyUrl = (source: string): string =>
  `${origin}/api/img?url=${encodeURIComponent(source)}&itemUrl=${encodeURIComponent(itemUrl)}`;

const cacheKey = (source: string): string =>
  `${origin}/api/img?url=${encodeURIComponent(source)}&repo=owner%2Frepo`;

const createHarness = (clientIds: string[]) => {
  const listeners: Record<string, Listener> = {};
  const stores = new Map<string, Map<string, unknown>>();
  const open = jest.fn(async (name: string) => {
    let store = stores.get(name);
    if (store === undefined) {
      store = new Map();
      stores.set(name, store);
    }
    return {
      put: jest.fn(async (request: CacheRequest, response: unknown) => {
        store?.set(getRequestUrl(request), response);
      }),
      match: jest.fn(async (request: CacheRequest) =>
        store?.get(getRequestUrl(request)),
      ),
      delete: jest.fn(async (request: CacheRequest) =>
        store?.delete(getRequestUrl(request)),
      ),
      keys: jest.fn(async () =>
        [...(store?.keys() ?? [])].map((url) => ({ url })),
      ),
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
  });
  vm.runInContext(swSource, context);
  return { listeners, stores, mockFetch, waitUntilPromises };
};

const sendProtection = async (
  harness: ReturnType<typeof createHarness>,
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
  await Promise.all(harness.waitUntilPromises.splice(0));
};

const fetchImage = async (
  harness: ReturnType<typeof createHarness>,
  source: string,
): Promise<unknown> => {
  const event = {
    request: { method: 'GET', mode: 'cors', url: proxyUrl(source) },
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  harness.listeners.fetch(event);
  return event.respondWith.mock.calls[0][0];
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

  it('caches only content-addressed GitHub image hosts using the page request cache key', async () => {
    const cases = [
      { host: 'user-images.githubusercontent.com', isContentAddressed: true },
      {
        host: 'private-user-images.githubusercontent.com',
        isContentAddressed: true,
      },
      { host: 'raw.githubusercontent.com', isContentAddressed: false },
      { host: 'avatars.githubusercontent.com', isContentAddressed: false },
    ];

    for (const testCase of cases) {
      const harness = createHarness([]);
      const source = imageUrl(testCase.host, 'asset');
      const response = new UndiciResponse(testCase.host, {
        headers: { 'content-type': 'image/png' },
      });
      harness.mockFetch.mockResolvedValueOnce(response);

      await expect(fetchImage(harness, source)).resolves.toBe(response);
      const imageCache = harness.stores.get('console-image-v1');
      expect(imageCache?.has(cacheKey(source)) ?? false).toBe(
        testCase.isContentAddressed,
      );

      if (testCase.isContentAddressed) {
        harness.mockFetch.mockClear();
        await expect(fetchImage(harness, source)).resolves.toBeDefined();
        expect(harness.mockFetch).not.toHaveBeenCalled();
      } else {
        expect(harness.mockFetch).toHaveBeenCalledTimes(1);
      }
    }
  });
});
