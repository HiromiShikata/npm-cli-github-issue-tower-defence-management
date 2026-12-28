import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

Object.assign(globalThis, { MessagePort, MessageChannel });
const { Headers, Response } = require('undici') as typeof import('undici');

type FetchEvent = {
  request: {
    method: string;
    mode: string;
    url: string;
    headers: { get: (name: string) => string | null };
  };
  respondWith: jest.Mock;
  waitUntil: jest.Mock;
};

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
const origin = 'http://localhost';
const mediaSource = (name: string): string =>
  `https://github.com/user-attachments/assets/${name}`;
const proxyUrl = (sourceUrl: string, repository: string): string =>
  `${origin}/api/media?url=${encodeURIComponent(sourceUrl)}&itemUrl=${encodeURIComponent(`https://github.com/${repository}/issues/1`)}`;
const cacheKey = (sourceUrl: string, repository: string): string =>
  `${origin}/api/media?url=${encodeURIComponent(sourceUrl)}&repo=${encodeURIComponent(repository)}`;

const createHarness = (body: Uint8Array) => {
  const listeners: Record<string, (event: FetchEvent) => void> = {};
  const stores = new Map<string, Map<string, Response>>();
  let rangeChunkPutCount = 0;
  const openCache = jest.fn(async (name: string) => {
    const entries = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, entries);
    return {
      keys: jest.fn(async () => [...entries.keys()].map((url) => ({ url }))),
      match: jest.fn(async (request: string | { url: string }) => {
        const response = entries.get(
          typeof request === 'string' ? request : request.url,
        );
        return response?.clone();
      }),
      put: jest.fn(
        async (request: string | { url: string }, response: Response) => {
          if (name === 'console-video-range-v1') rangeChunkPutCount += 1;
          entries.set(
            typeof request === 'string' ? request : request.url,
            response,
          );
        },
      ),
      delete: jest.fn(async (request: string | { url: string }) =>
        entries.delete(typeof request === 'string' ? request : request.url),
      ),
    };
  });
  const context = vm.createContext({
    self: {
      location: { origin },
      clients: { matchAll: jest.fn(async () => []) },
      addEventListener: (
        name: string,
        listener: (event: FetchEvent) => void,
      ) => {
        listeners[name] = listener;
      },
    },
    caches: { open: openCache },
    fetch: jest.fn(
      async () =>
        new Response(body, {
          headers: {
            'content-type': 'video/mp4',
            'content-length': String(body.byteLength),
          },
        }),
    ),
    URL,
    Headers,
    Response,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(source, context);
  return { listeners, stores, rangeChunkPutCount: () => rangeChunkPutCount };
};

const dispatch = async (
  harness: ReturnType<typeof createHarness>,
  url: string,
  range?: string,
  awaitBackground = true,
): Promise<Response> => {
  const event: FetchEvent = {
    request: {
      method: 'GET',
      mode: 'cors',
      url,
      headers: new Headers(
        range === undefined ? {} : { Range: range },
      ) as unknown as {
        get: (name: string) => string | null;
      },
    },
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  harness.listeners.fetch(event);
  const response = await event.respondWith.mock.calls[0][0];
  if (awaitBackground) {
    await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
  }
  return response;
};

describe('service worker cached video range chunks', () => {
  it('returns exact ranges and isolates chunk keys for repositories with shared prefixes', async () => {
    const body = Uint8Array.from({ length: 4096 }, (_, index) => index % 251);
    const harness = createHarness(body);
    const firstSource = mediaSource('shared-prefix-first');
    const secondSource = mediaSource('shared-prefix-second');
    await dispatch(harness, proxyUrl(firstSource, 'o/r'));
    await dispatch(harness, proxyUrl(secondSource, 'o/rx'));
    const firstResponse = await dispatch(
      harness,
      proxyUrl(firstSource, 'o/r'),
      'bytes=0-127',
    );
    const secondResponse = await dispatch(
      harness,
      proxyUrl(secondSource, 'o/rx'),
      'bytes=2048-2175',
    );

    expect(firstResponse.status).toBe(206);
    expect(firstResponse.headers.get('content-range')).toBe('bytes 0-127/4096');
    expect(new Uint8Array(await firstResponse.arrayBuffer())).toEqual(
      body.slice(0, 128),
    );
    expect(secondResponse.headers.get('content-range')).toBe(
      'bytes 2048-2175/4096',
    );
    expect(new Uint8Array(await secondResponse.arrayBuffer())).toEqual(
      body.slice(2048, 2176),
    );
    const rangeEntries = [
      ...(harness.stores.get('console-video-range-v1') ?? new Map()).keys(),
    ];
    expect(
      rangeEntries.filter((entry) =>
        entry.includes(encodeURIComponent(cacheKey(firstSource, 'o/r'))),
      ),
    ).toHaveLength(1);
    expect(
      rangeEntries.filter((entry) =>
        entry.includes(encodeURIComponent(cacheKey(secondSource, 'o/rx'))),
      ),
    ).toHaveLength(1);
  });

  it('converts a whole-only cached video once for repeated Range requests', async () => {
    const body = Uint8Array.from({ length: 4096 }, (_, index) => index % 251);
    const harness = createHarness(body);
    const sourceUrl = mediaSource('parallel-whole-only');
    const repository = 'owner/repository';
    const wholeStore = new Map<string, Response>();
    harness.stores.set('console-image-v1', wholeStore);
    wholeStore.set(
      cacheKey(sourceUrl, repository),
      new Response(body, {
        headers: {
          'content-type': 'video/mp4',
          'content-length': String(body.byteLength),
        },
      }) as unknown as Response,
    );

    await dispatch(harness, proxyUrl(sourceUrl, repository), 'bytes=0-127');
    await dispatch(harness, proxyUrl(sourceUrl, repository), 'bytes=2048-2175');

    expect(harness.rangeChunkPutCount()).toBe(1);
  });

  it('returns the requested bytes from a cached video delivered in multiple reads', async () => {
    const body = Uint8Array.from({ length: 524288 }, (_, index) => index % 251);
    const harness = createHarness(body);
    const sourceUrl = mediaSource('multi-read-range');
    const repository = 'owner/repository';
    const wholeStore = new Map<string, Response>();
    harness.stores.set('console-image-v1', wholeStore);
    const createMultiReadResponse = (): InstanceType<typeof Response> => {
      const response = new Response(
        new ReadableStream({
          start(controller) {
            for (let offset = 0; offset < body.byteLength; offset += 65536) {
              controller.enqueue(body.slice(offset, offset + 65536));
            }
            controller.close();
          },
        }),
        {
          headers: {
            'content-type': 'video/mp4',
            'content-length': String(body.byteLength),
          },
        },
      );
      Object.defineProperty(response, 'clone', {
        value: createMultiReadResponse,
      });
      return response;
    };
    wholeStore.set(
      cacheKey(sourceUrl, repository),
      createMultiReadResponse() as unknown as globalThis.Response,
    );

    const response = await dispatch(
      harness,
      proxyUrl(sourceUrl, repository),
      'bytes=262144-524287',
      false,
    );
    const range = body.slice(262144, 524288);
    const responseBody = new Uint8Array(await response.arrayBuffer());

    expect(response.status).toBe(206);
    expect(response.headers.get('content-length')).toBe('262144');
    expect(response.headers.get('content-range')).toBe(
      'bytes 262144-524287/524288',
    );
    expect(responseBody).toHaveLength(range.byteLength);
    expect(responseBody).toEqual(range);
  });
});
