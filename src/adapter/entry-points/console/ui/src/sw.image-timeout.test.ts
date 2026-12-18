import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

jest.mock('node:zlib', () => {
  const zlib = jest.requireActual<typeof import('node:zlib')>('node:zlib');
  return {
    ...zlib,
    createZstdDecompress: zlib.createBrotliDecompress,
    constants: { ...zlib.constants, ZSTD_d_windowLogMax: 0 },
  };
});

type FetchEvent = {
  request: { method: string; mode: string; url: string };
  respondWith: (promise: Promise<unknown>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
};

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
Object.assign(globalThis, { MessagePort, MessageChannel });
const { Response: UndiciResponse } = require(
  path.join(
    process.cwd(),
    'node_modules/@actions/http-client/node_modules/undici',
  ),
) as {
  Response: typeof globalThis.Response;
};
const origin = 'http://localhost';
const image = 'https://github.com/user-attachments/assets/diagram.png';
const item = 'https://github.com/owner/repo/issues/1';
const proxy = `${origin}/api/img?url=${encodeURIComponent(image)}&itemUrl=${encodeURIComponent(item)}`;

const createHarness = (
  options: { cached?: boolean; hangingPut?: boolean } = {},
) => {
  const listeners: Record<string, (event: FetchEvent) => void> = {};
  const store = new Map<string, unknown>();
  let cachedResponse: InstanceType<typeof UndiciResponse> | undefined;
  if (options.cached) {
    cachedResponse = new UndiciResponse('cached', {
      headers: { 'content-type': 'image/png' },
    });
    store.set(
      `${origin}/api/img?url=${encodeURIComponent(image)}&repo=owner%2Frepo`,
      cachedResponse,
    );
  }
  const open = jest.fn(async () => ({
    match: jest.fn(async (request: string | { url: string }) =>
      store.get(typeof request === 'string' ? request : request.url),
    ),
    put: jest.fn(async (request: { url: string }, response: unknown) => {
      if (options.hangingPut) await new Promise<void>(() => {});
      store.set(request.url, response);
    }),
    delete: jest.fn(async () => true),
    keys: jest.fn(async () => []),
  }));
  const mockFetch = jest.fn(() => new Promise<unknown>(() => {}));
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (
        type: string,
        listener: (event: FetchEvent) => void,
      ) => {
        listeners[type] = listener;
      },
    },
    caches: { open },
    fetch: mockFetch,
    URL,
    Response: UndiciResponse,
    console,
    setTimeout: setTimeout.bind(globalThis),
    clearTimeout: clearTimeout.bind(globalThis),
    AbortController,
  });
  vm.runInContext(source, context);
  return { listeners, mockFetch, cachedResponse };
};

const invokeImageFetch = (
  harness: ReturnType<typeof createHarness>,
): Promise<unknown> => {
  const event: FetchEvent = {
    request: { method: 'GET', mode: 'cors', url: proxy },
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  harness.listeners.fetch(event);
  return (event.respondWith as jest.Mock).mock.calls[0][0] as Promise<unknown>;
};

describe('service worker image request timeout', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    ['without a cached response', {}],
    ['with a cached response', { cached: true }],
  ])('settles a never-settling network request %s', async (_name, options) => {
    const promise = invokeImageFetch(createHarness(options));
    let settled = false;
    void promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(settled).toBe(true);
  });

  it('returns the fetched response without waiting for cache put', async () => {
    const harness = createHarness({ hangingPut: true });
    harness.mockFetch.mockResolvedValue(
      new UndiciResponse('image', { headers: { 'content-type': 'image/png' } }),
    );
    const promise = invokeImageFetch(harness);
    const response = await Promise.race([
      promise,
      jest.advanceTimersByTimeAsync(60_000).then(() => 'timed-out'),
    ]);
    expect(response).not.toBe('timed-out');
    expect(response).toBeInstanceOf(UndiciResponse);
  });

  it('returns a cached response without fetching the network', async () => {
    const harness = createHarness({ cached: true });
    const response = await invokeImageFetch(harness);

    expect(harness.mockFetch).not.toHaveBeenCalled();
    expect(response).toBe(harness.cachedResponse);
  });
});
