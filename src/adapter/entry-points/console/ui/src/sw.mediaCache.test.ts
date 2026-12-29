import { Blob as NodeBlob } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type FetchEventShape = {
  request: {
    method: string;
    mode: string;
    url: string;
    headers: { get: (name: string) => string | null };
  };
  respondWith: (promise: Promise<Response>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
};

type Listener = (event: FetchEventShape) => void;

const swSource = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf8',
);

Object.assign(globalThis, { MessagePort, MessageChannel, Blob: NodeBlob });

const {
  Response: UndiciResponse,
}: { Response: typeof globalThis.Response } = require('undici');

const origin = 'http://localhost';
const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';
const videoBytes = 'abcdefghij';
const mediaProxyUrl = `${origin}/api/media?url=${encodeURIComponent(videoSource)}&itemUrl=${encodeURIComponent(itemUrl)}`;
const mediaCacheKey = `${origin}/api/media?url=${encodeURIComponent(videoSource)}&repo=${encodeURIComponent('owner/repo')}`;

const createHarness = (
  seeded: Array<[string, Response]> = [],
  networkResponse: () => Response = () =>
    new UndiciResponse(videoBytes, {
      status: 200,
      headers: { 'content-type': 'video/mp4' },
    }),
  cacheReadBytes?: { value: number },
) => {
  const listeners: Record<string, Listener> = {};
  const store = new Map<string, Response>(seeded);
  const stores = new Map<string, Map<string, Response>>([
    ['console-image-v1', store],
  ]);
  const cacheBodies = new Map<string, Buffer>();
  const countCacheReads = cacheReadBytes ?? null;
  const mockFetch = jest.fn(async () => networkResponse());
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (type: string, listener: Listener) => {
        listeners[type] = listener;
      },
      clients: { matchAll: jest.fn(async () => []) },
    },
    caches: {
      open: jest.fn(async (name: string) => {
        const cacheStore = stores.get(name) ?? new Map<string, Response>();
        stores.set(name, cacheStore);
        return {
          put: jest.fn(async (request: unknown, response: Response) => {
            const key =
              typeof request === 'string'
                ? request
                : (request as { url: string }).url;
            cacheStore.set(key, response);
            countCacheReads !== null &&
              cacheBodies.set(
                key,
                Buffer.from(await response.clone().arrayBuffer()),
              );
          }),
          match: jest.fn(async (request: unknown) => {
            const key =
              typeof request === 'string'
                ? request
                : (request as { url: string }).url;
            const response = cacheStore.get(key);
            const body = cacheBodies.get(key);
            if (
              response === undefined ||
              body === undefined ||
              countCacheReads === null
            )
              return response;
            const bodyArrayBuffer = new ArrayBuffer(body.length);
            new Uint8Array(bodyArrayBuffer).set(body);
            const countedResponse = new UndiciResponse(bodyArrayBuffer, {
              status: response.status,
              headers: Object.fromEntries(response.headers.entries()),
            });
            Object.defineProperties(countedResponse, {
              blob: {
                value: async () => {
                  countCacheReads.value += body.length;
                  return new NodeBlob([bodyArrayBuffer], {
                    type: response.headers.get('content-type') ?? '',
                  });
                },
              },
              arrayBuffer: {
                value: async () => {
                  countCacheReads.value += body.length;
                  return bodyArrayBuffer.slice(0);
                },
              },
              text: {
                value: async () => {
                  countCacheReads.value += body.length;
                  return body.toString();
                },
              },
            });
            return countedResponse;
          }),
          delete: jest.fn(async () => false),
          keys: jest.fn(async () =>
            [...cacheStore.keys()].map((url) => ({ url })),
          ),
        };
      }),
      match: jest.fn(async () => undefined),
    },
    fetch: mockFetch,
    URL,
    Response: UndiciResponse,
    Blob: NodeBlob,
    ReadableStream,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSource, context);
  return { listeners, store, mockFetch };
};

const dispatchGet = async (
  harness: ReturnType<typeof createHarness>,
  url: string,
  range: string | null,
): Promise<{ response: Response; waitUntilSettled: Promise<unknown>[] }> => {
  const headers = new Map<string, string>();
  if (range !== null) headers.set('range', range);
  const waitUntilPromises: Promise<unknown>[] = [];
  let responsePromise: Promise<Response> | undefined;
  harness.listeners.fetch({
    request: {
      method: 'GET',
      mode: 'no-cors',
      url,
      headers: {
        get: (name: string) => headers.get(name.toLowerCase()) ?? null,
      },
    },
    respondWith: (promise) => {
      responsePromise = promise;
    },
    waitUntil: (promise) => {
      waitUntilPromises.push(promise);
    },
  });
  if (responsePromise === undefined) {
    throw new Error('the service worker did not answer the request');
  }
  const response = await responsePromise;
  return { response, waitUntilSettled: waitUntilPromises };
};

const cachedVideo = (): Response =>
  new UndiciResponse(videoBytes, {
    status: 200,
    headers: { 'content-type': 'video/mp4' },
  });

describe('service worker media cache', () => {
  it('answers a Range request from the cached full video without the network', async () => {
    const harness = createHarness([[mediaCacheKey, cachedVideo()]]);

    const { response } = await dispatchGet(harness, mediaProxyUrl, 'bytes=2-5');

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(response.headers.get('content-length')).toBe('4');
    expect(await response.text()).toBe('cdef');
    expect(harness.mockFetch).not.toHaveBeenCalled();
  });

  it('answers an open-ended Range request from the cached full video', async () => {
    const harness = createHarness([[mediaCacheKey, cachedVideo()]]);

    const { response } = await dispatchGet(harness, mediaProxyUrl, 'bytes=7-');

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 7-9/10');
    expect(await response.text()).toBe('hij');
    expect(harness.mockFetch).not.toHaveBeenCalled();
  });

  it('answers an unsatisfiable Range request from the cache with 416', async () => {
    const harness = createHarness([[mediaCacheKey, cachedVideo()]]);

    const { response } = await dispatchGet(
      harness,
      mediaProxyUrl,
      'bytes=20-30',
    );

    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */10');
    expect(harness.mockFetch).not.toHaveBeenCalled();
  });

  it('passes a Range request to the network when the video is not cached', async () => {
    const harness = createHarness();

    const { response } = await dispatchGet(harness, mediaProxyUrl, 'bytes=0-');

    expect(response.status).toBe(200);
    expect(harness.mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not serve a cached non-video entry as media', async () => {
    const harness = createHarness([
      [
        mediaCacheKey,
        new UndiciResponse('png', {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
      ],
    ]);

    const { response } = await dispatchGet(harness, mediaProxyUrl, 'bytes=0-');

    expect(response.status).toBe(200);
    expect(harness.mockFetch).toHaveBeenCalledTimes(1);
  });

  it('stores the full video on a plain GET so that later Range requests are local', async () => {
    const harness = createHarness();

    const first = await dispatchGet(harness, mediaProxyUrl, null);
    expect(first.response.status).toBe(200);
    expect(await first.response.text()).toBe(videoBytes);
    await Promise.all(first.waitUntilSettled);
    expect(harness.store.has(mediaCacheKey)).toBe(true);

    const ranged = await dispatchGet(harness, mediaProxyUrl, 'bytes=0-3');

    expect(ranged.response.status).toBe(206);
    expect(await ranged.response.text()).toBe('abcd');
    expect(harness.mockFetch).toHaveBeenCalledTimes(1);
  });

  it('leaves a plain GET for a non-immutable media URL to the network', () => {
    const harness = createHarness();
    const foreignMediaUrl = `${origin}/api/media?url=${encodeURIComponent('https://example.com/clip.mp4')}&itemUrl=${encodeURIComponent(itemUrl)}`;
    const respondWith = jest.fn();

    harness.listeners.fetch({
      request: {
        method: 'GET',
        mode: 'no-cors',
        url: foreignMediaUrl,
        headers: { get: () => null },
      },
      respondWith,
      waitUntil: jest.fn(),
    });

    expect(respondWith).not.toHaveBeenCalled();
    expect(harness.store.size).toBe(0);
  });

  it('answers production-size cached video ranges without reading the full video', async () => {
    const productionVideoBytes = fs.readFileSync(
      path.join(__dirname, '../e2e/fixtures/production-size-cached-video.mp4'),
    );
    const cacheReadBytes = { value: 0 };
    const harness = createHarness(
      [],
      () =>
        new UndiciResponse(productionVideoBytes, {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        }),
      cacheReadBytes,
    );

    const seeded = await dispatchGet(harness, mediaProxyUrl, null);
    await Promise.all(seeded.waitUntilSettled);
    expect(seeded.response.status).toBe(200);
    expect(harness.store.has(mediaCacheKey)).toBe(true);

    const rangeStarts = [0, productionVideoBytes.length - 1024];
    for (const rangeStart of rangeStarts) {
      cacheReadBytes.value = 0;
      const range = `bytes=${rangeStart}-`;
      const ranged = await dispatchGet(harness, mediaProxyUrl, range);
      const body = Buffer.from(await ranged.response.arrayBuffer());
      const contentRange = ranged.response.headers.get('content-range');
      const contentLength = ranged.response.headers.get('content-length');
      const match = contentRange?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
      expect(ranged.response.status).toBe(206);
      expect(match).not.toBeNull();
      expect(Number(match?.[1])).toBe(rangeStart);
      expect(Number(match?.[2])).toBeLessThan(productionVideoBytes.length);
      expect(Number(match?.[3])).toBe(productionVideoBytes.length);
      expect(Number(contentLength)).toBe(body.length);
      expect(body).toEqual(
        productionVideoBytes.subarray(rangeStart, Number(match?.[2]) + 1),
      );
      console.log(
        JSON.stringify({
          range,
          cacheReadBytes: cacheReadBytes.value,
          contentRange,
          contentLength,
        }),
      );
      expect(cacheReadBytes.value).toBeLessThan(2 * 1024 * 1024);
    }
  });
});
