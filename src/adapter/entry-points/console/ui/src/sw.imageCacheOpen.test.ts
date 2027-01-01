import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { MessagePort?: unknown }).MessagePort = MessagePort;
(globalThis as { MessageChannel?: unknown }).MessageChannel = MessageChannel;

const {
  Response: UndiciResponse,
}: { Response: typeof globalThis.Response } = require('undici');

const swSource = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf8',
);

const origin = 'http://localhost';
const itemUrl = 'https://github.com/o/r/issues/1';
const imageSource = (name: string): string =>
  `https://github.com/user-attachments/assets/${name}`;
const proxyUrl = (endpoint: string, source: string): string =>
  `${origin}${endpoint}?url=${encodeURIComponent(source)}&itemUrl=${encodeURIComponent(itemUrl)}`;

type CacheRequest = string | { url: string };

const cacheRequestUrl = (request: CacheRequest): string =>
  typeof request === 'string' ? request : request.url;

const createHarness = (rejectFirstOpen = false) => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const store = new Map<string, unknown>();
  let shouldRejectOpen = rejectFirstOpen;
  const imageCache = {
    put: jest.fn(async (request: CacheRequest, response: unknown) => {
      store.set(cacheRequestUrl(request), response);
    }),
    match: jest.fn(async (request: CacheRequest) =>
      store.get(cacheRequestUrl(request)),
    ),
    delete: jest.fn(async (request: CacheRequest) =>
      store.delete(cacheRequestUrl(request)),
    ),
    keys: jest.fn(async () => [...store.keys()].map((url) => ({ url }))),
  };
  const open = jest.fn(async (name: string) => {
    if (name === 'console-image-v1' && shouldRejectOpen) {
      shouldRejectOpen = false;
      throw new Error('cache open failed');
    }
    return imageCache;
  });
  const mockFetch = jest.fn(
    async () =>
      new UndiciResponse('network', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
  );
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        listeners[type] = listener;
      },
      clients: { matchAll: jest.fn(async () => []) },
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
  return { listeners, open, mockFetch, imageCache, store };
};

const fetchThroughServiceWorker = async (
  harness: ReturnType<typeof createHarness>,
  endpoint: string,
  source: string,
): Promise<Response> => {
  const waitUntilPromises: Promise<unknown>[] = [];
  const event = {
    request: {
      method: 'GET',
      mode: 'cors',
      url: proxyUrl(endpoint, source),
      headers: { get: () => null },
    },
    respondWith: jest.fn(),
    waitUntil: jest.fn((promise: Promise<unknown>) => {
      waitUntilPromises.push(promise);
    }),
  };
  harness.listeners.fetch(event);
  const response = (await event.respondWith.mock.calls[0][0]) as Response;
  await Promise.all(waitUntilPromises);
  return response;
};

describe('service worker image cache opening', () => {
  it('opens the image cache once for multiple image and media requests', async () => {
    const harness = createHarness();

    await fetchThroughServiceWorker(harness, '/api/img', imageSource('one'));
    await fetchThroughServiceWorker(harness, '/api/img', imageSource('two'));
    await fetchThroughServiceWorker(harness, '/api/img', imageSource('three'));
    await fetchThroughServiceWorker(
      harness,
      '/api/media',
      imageSource('media'),
    );

    expect(
      harness.open.mock.calls.filter(([name]) => name === 'console-image-v1'),
    ).toHaveLength(1);
    expect(harness.mockFetch).toHaveBeenCalledTimes(4);
    expect(harness.store.size).toBe(3);
  });

  it('reopens the image cache after the first opening fails', async () => {
    const harness = createHarness(true);
    const source = imageSource('cached');
    const key = proxyUrl('/api/img', source).replace(
      '&itemUrl=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1',
      '&repo=o%2Fr',
    );
    const cachedResponse = new UndiciResponse('cached', {
      status: 200,
      headers: { 'content-type': 'image/png' },
    });
    harness.store.set(key, cachedResponse);

    await expect(
      fetchThroughServiceWorker(harness, '/api/img', source),
    ).rejects.toThrow('cache open failed');
    const response = await fetchThroughServiceWorker(
      harness,
      '/api/img',
      source,
    );

    expect(await response.text()).toBe('cached');
    expect(
      harness.open.mock.calls.filter(([name]) => name === 'console-image-v1'),
    ).toHaveLength(2);
    expect(harness.mockFetch).not.toHaveBeenCalled();
  });
});
