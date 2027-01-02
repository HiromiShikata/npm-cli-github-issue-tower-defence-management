import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

Object.assign(globalThis, { MessageChannel, MessagePort });
import { Response as UndiciResponse } from 'undici';

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
const origin = 'http://localhost';
const imageUrl = 'https://github.com/user-attachments/assets/navigation-image';
const itemUrl = 'https://github.com/example/repository/issues/1';
const requestUrl = `${origin}/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`;

type FakeFetchRequest = {
  headers: { get: (name: string) => string | null };
  method: string;
  mode: string;
  url: string;
};

const createHarness = (stored?: UndiciResponse) => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const cache = {
    match: jest.fn(async () => stored),
    put: jest.fn(async () => undefined),
    delete: jest.fn(async () => true),
    keys: jest.fn(async () => []),
  };
  const caches = { open: jest.fn(async () => cache) };
  const fetch = jest.fn(() => Promise.resolve(new UndiciResponse('network')));
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (name: string, listener: (event: unknown) => void) => {
        listeners[name] = listener;
      },
    },
    caches,
    fetch,
    URL,
    Response: UndiciResponse,
    ReadableStream,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source, context);
  return { listeners, cache, fetch };
};

const dispatch = (
  harness: ReturnType<typeof createHarness>,
  request: FakeFetchRequest,
) => {
  const event = {
    request,
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  harness.listeners.fetch(event);
  return event;
};

describe('service worker image navigation', () => {
  it('uses network first without an options argument and never writes navigation responses', async () => {
    const harness = createHarness();
    const request: FakeFetchRequest = {
      headers: { get: () => null },
      method: 'GET',
      mode: 'navigate',
      url: requestUrl,
    };
    const event = dispatch(harness, request);
    await expect(event.respondWith.mock.calls[0]?.[0]).resolves.toBeInstanceOf(
      UndiciResponse,
    );
    expect(harness.fetch).toHaveBeenCalledWith(request);
    expect(harness.fetch.mock.calls[0]).toHaveLength(1);
    expect(harness.cache.put).not.toHaveBeenCalled();
  });

  it('returns the stored raster image when navigation fetch rejects', async () => {
    const stored = new UndiciResponse('stored', {
      headers: { 'content-type': 'image/png' },
    });
    const harness = createHarness(stored);
    harness.fetch.mockRejectedValue(new Error('offline'));
    const event = dispatch(
      harness,
      {
        headers: { get: () => null },
        method: 'GET',
        mode: 'navigate',
        url: requestUrl,
      },
    );
    await expect(event.respondWith.mock.calls[0]?.[0]).resolves.toBe(stored);
    expect(harness.cache.put).not.toHaveBeenCalled();
  });

  it('keeps an immutable stored image without refetching for a non-navigation request', async () => {
    const stored = new UndiciResponse('stored', {
      headers: { 'content-type': 'image/png' },
    });
    const harness = createHarness(stored);
    const event = dispatch(harness, {
      headers: { get: () => null },
      method: 'GET',
      mode: 'cors',
      url: requestUrl,
    });
    await expect(event.respondWith.mock.calls[0]?.[0]).resolves.toBe(stored);
    expect(harness.fetch).not.toHaveBeenCalled();
  });
});
