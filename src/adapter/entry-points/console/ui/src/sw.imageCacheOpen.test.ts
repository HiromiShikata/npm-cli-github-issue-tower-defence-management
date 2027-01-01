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

const createHarness = (
  rejectFirstOpen = false,
  rejectFirstPinsOpen = false,
) => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const store = new Map<string, unknown>();
  let shouldRejectOpen = rejectFirstOpen;
  let shouldRejectPinsOpen = rejectFirstPinsOpen;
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
    if (name === 'console-image-pins-v1' && shouldRejectPinsOpen) {
      shouldRejectPinsOpen = false;
      throw new Error('pins cache open failed');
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

const sendProtectionMessage = async (
  harness: ReturnType<typeof createHarness>,
  data: unknown,
  sourceId?: string,
): Promise<void> => {
  const waitUntilPromises: Promise<unknown>[] = [];
  harness.listeners.message({
    data,
    source: sourceId === undefined ? undefined : { id: sourceId },
    waitUntil: (promise: Promise<unknown>) => {
      waitUntilPromises.push(promise);
    },
  });
  await Promise.all(waitUntilPromises);
};

const pinKey = (source: string): string =>
  proxyUrl('/api/img', source).replace(
    '&itemUrl=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1',
    '&repo=o%2Fr',
  );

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

  it('opens the pins cache once across client and board protection messages', async () => {
    const harness = createHarness();
    const firstSource = imageSource('one');
    const secondSource = imageSource('two');
    const thirdSource = imageSource('three');

    await sendProtectionMessage(harness, {
      type: 'console-image-protect',
      imageProxyUrls: [proxyUrl('/api/img', firstSource)],
    });
    await sendProtectionMessage(harness, {
      type: 'console-image-protect',
      boardGroups: [
        {
          boardKey: 'board-one',
          imageProxyUrls: [proxyUrl('/api/img', secondSource)],
          releasedImageProxyUrls: [],
        },
      ],
    });
    await sendProtectionMessage(harness, {
      type: 'console-image-protect',
      imageProxyUrls: [proxyUrl('/api/img', thirdSource)],
    });

    expect(
      harness.open.mock.calls.filter(
        ([name]) => name === 'console-image-pins-v1',
      ),
    ).toHaveLength(1);
    expect([...harness.store.keys()]).toEqual(
      expect.arrayContaining([
        pinKey(firstSource),
        `${pinKey(secondSource)}&pinClient=board%3Aboard-one`,
        pinKey(thirdSource),
      ]),
    );
    expect(harness.store.size).toBe(3);
  });

  it('reopens the pins cache after the first opening fails', async () => {
    const harness = createHarness(false, true);
    const source = imageSource('retry');
    const message = {
      type: 'console-image-protect',
      imageProxyUrls: [proxyUrl('/api/img', source)],
    };

    await expect(sendProtectionMessage(harness, message)).rejects.toThrow(
      'pins cache open failed',
    );
    await sendProtectionMessage(harness, message);

    expect(
      harness.open.mock.calls.filter(
        ([name]) => name === 'console-image-pins-v1',
      ),
    ).toHaveLength(2);
    expect([...harness.store.keys()]).toEqual([pinKey(source)]);
  });
});
