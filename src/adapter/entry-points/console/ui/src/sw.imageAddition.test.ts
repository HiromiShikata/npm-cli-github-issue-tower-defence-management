import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type GlobalWithMessaging = { MessagePort?: unknown; MessageChannel?: unknown };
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

type CacheEntry = {
  store: Map<string, unknown>;
  put: jest.Mock;
  match: jest.Mock;
  keys: jest.Mock;
  delete: jest.Mock;
};

function createHarness() {
  const listeners: Record<string, (event: unknown) => void> = {};
  const cachesByName = new Map<string, CacheEntry>();
  const getCache = (name: string): CacheEntry => {
    const existing = cachesByName.get(name);
    if (existing !== undefined) return existing;
    const store = new Map<string, unknown>();
    const entry: CacheEntry = {
      store,
      put: jest.fn(async (key: string, response: unknown) =>
        store.set(key, response),
      ),
      match: jest.fn(async (key: string) => store.get(key)),
      keys: jest.fn(async () => Array.from(store.keys(), (url) => ({ url }))),
      delete: jest.fn(async (key: string) => store.delete(key)),
    };
    cachesByName.set(name, entry);
    return entry;
  };
  const mockFetch = jest.fn(() =>
    Promise.resolve(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    ),
  );
  const sandbox = vm.createContext({
    self: {
      addEventListener: (name: string, handler: (event: unknown) => void) => {
        listeners[name] = handler;
      },
      location: { origin: 'http://localhost' },
      clients: {
        claim: jest.fn(),
        matchAll: jest.fn(() => Promise.resolve([{ id: 'client-1' }])),
      },
      skipWaiting: jest.fn(),
    },
    caches: {
      open: jest.fn((name: string) => Promise.resolve(getCache(name))),
    },
    fetch: mockFetch,
    URL,
    Response: UndiciResponse,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSourceCode, sandbox);
  return { listeners, getCache };
}

const proxyUrl = (name: string): string =>
  `/api/img?url=${encodeURIComponent(`https://github.com/user-attachments/assets/${name}`)}&itemUrl=${encodeURIComponent('https://github.com/acme/repo/issues/1')}`;
const cacheKey = (name: string): string =>
  `http://localhost/api/img?url=${encodeURIComponent(`https://github.com/user-attachments/assets/${name}`)}&repo=acme%2Frepo`;

describe('sw.js additive image protection', () => {
  it('unions additions and preserves both protected images during trim', async () => {
    const harness = createHarness();
    const imageCache = harness.getCache('console-image-v1');
    imageCache.store.set(cacheKey('K1'), new UndiciResponse('k1'));
    imageCache.store.set(cacheKey('K2'), new UndiciResponse('k2'));
    for (let index = 0; index < 330; index += 1) {
      imageCache.store.set(
        `http://localhost/api/img?url=old-${index}`,
        new UndiciResponse('old'),
      );
    }
    const message = harness.listeners.message;
    const initial = {
      data: { type: 'console-image-protect', imageProxyUrls: [proxyUrl('K1')] },
      source: { id: 'client-1' },
      waitUntil: jest.fn(),
    };
    message(initial);
    await initial.waitUntil.mock.calls[0][0];
    const addition = {
      data: {
        type: 'console-image-protect',
        addedImageProxyUrls: [proxyUrl('K2')],
      },
      source: { id: 'client-1' },
      waitUntil: jest.fn(),
    };
    message(addition);
    await addition.waitUntil.mock.calls[0][0];

    const cache = imageCache;
    const request = (name: string) => ({
      method: 'GET',
      url: `http://localhost${proxyUrl(name)}`,
      mode: 'cors',
    });
    const fetchListener = harness.listeners.fetch;
    for (const name of ['X1']) {
      const event = {
        request: request(name),
        respondWith: jest.fn(),
        waitUntil: jest.fn(),
      };
      fetchListener(event);
      await event.respondWith.mock.calls[0][0];
      await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
    }
    expect(cache.store.has(cacheKey('K1'))).toBe(true);
    expect(cache.store.has(cacheKey('K2'))).toBe(true);
    expect(
      Array.from({ length: 31 }, (_, index) =>
        cache.store.has(`http://localhost/api/img?url=old-${index}`),
      ),
    ).toEqual(Array(31).fill(false));
    expect(
      Array.from({ length: 299 }, (_, index) =>
        cache.store.has(`http://localhost/api/img?url=old-${index + 31}`),
      ),
    ).toEqual(Array(299).fill(true));
  });
});
