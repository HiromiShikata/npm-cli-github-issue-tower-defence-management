import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type Listener = (event: any) => void;

const swSource = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf8',
);

(globalThis as any).MessagePort = MessagePort;
(globalThis as any).MessageChannel = MessageChannel;

const { Response: UndiciResponse } = require('undici') as {
  Response: typeof globalThis.Response;
};

const origin = 'http://localhost';
const itemUrl = 'https://owner/repo/issues/1'.replace('https://owner', 'https://github.com/owner');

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
      put: jest.fn(async (request: any, response: unknown) => {
        store?.set(typeof request === 'string' ? request : request.url, response);
      }),
      match: jest.fn(async (request: any) =>
        store?.get(typeof request === 'string' ? request : request.url),
      ),
      delete: jest.fn(async (request: any) =>
        store?.delete(typeof request === 'string' ? request : request.url),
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
      clients: { matchAll: jest.fn(async () => clientIds.map((id) => ({ id }))) },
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
    data: { type: 'console-image-protect', imageProxyUrls: sources.map(proxyUrl) },
    source: { id: clientId },
    waitUntil,
  });
  await Promise.all(harness.waitUntilPromises.splice(0));
};

const fetchImage = async (
  harness: ReturnType<typeof createHarness>,
  source: string,
): Promise<void> => {
  const event = {
    request: { method: 'GET', mode: 'cors', url: proxyUrl(source) },
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  harness.listeners.fetch(event);
  await expect(event.respondWith.mock.calls[0][0]).resolves.toBeDefined();
};

describe('offline image cache retention', () => {
  it('evicts only unprotected images and keeps protection from every client', async () => {
    const harness = createHarness(['tab-a', 'tab-b']);
    const imageCache = new Map<string, unknown>();
    for (let index = 0; index < 301; index += 1) {
      imageCache.set(cacheKey(imageUrl('user-images.githubusercontent.com', `unprotected-${index}`)), new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }));
    }
    const protectedA = imageUrl('user-images.githubusercontent.com', 'protected-a');
    const protectedB = imageUrl('user-images.githubusercontent.com', 'protected-b');
    imageCache.set(cacheKey(protectedA), new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }));
    imageCache.set(cacheKey(protectedB), new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }));
    const store = harness.stores;
    store.set('console-image-v1', imageCache);
    await sendProtection(harness, 'tab-a', [protectedA]);
    await sendProtection(harness, 'tab-b', [protectedB]);
    const added = imageUrl('user-images.githubusercontent.com', 'added');
    harness.mockFetch.mockResolvedValue(new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }));
    await fetchImage(harness, added);
    expect(imageCache.has(cacheKey(protectedA))).toBe(true);
    expect(imageCache.has(cacheKey(protectedB))).toBe(true);
    expect(
      [...imageCache.keys()].filter((key) => key.startsWith(`${origin}/api/img`)),
    ).toHaveLength(302);
  });

  it.each([
    'https://team.githubusercontent.com/assets/accepted',
    'https://private-user-images.githubusercontent.com/assets/accepted',
  ])('stores and serves %s using the page request cache key', async (source) => {
    const harness = createHarness([]);
    const response = new UndiciResponse('image', { headers: { 'content-type': 'image/png' } });
    harness.mockFetch.mockResolvedValueOnce(response);
    await fetchImage(harness, source);
    const imageCache = harness.stores.get('console-image-v1');
    expect(imageCache?.has(cacheKey(source))).toBe(true);
    harness.mockFetch.mockClear();
    await fetchImage(harness, source);
    expect(harness.mockFetch).not.toHaveBeenCalled();
  });
});
