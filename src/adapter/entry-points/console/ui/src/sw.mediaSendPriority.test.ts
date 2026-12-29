import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { Response } from 'undici';

Object.assign(globalThis, { MessageChannel, MessagePort });

type RequestHeaders = { get: (name: string) => string | null };
type FetchRequest = {
  method: string;
  mode: string;
  url: string;
  headers: RequestHeaders;
};
type FetchEvent = {
  request: FetchRequest;
  respondWith: jest.Mock;
  waitUntil: jest.Mock;
};

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
const origin = 'http://localhost';

const requestFor = (endpoint: '/api/img' | '/api/media', id?: string): FetchRequest => ({
  method: 'GET',
  mode: 'cors',
  url: `${origin}${endpoint}?url=${encodeURIComponent('https://github.com/user-attachments/assets/slow')}&itemUrl=${encodeURIComponent('https://github.com/owner/repo/issues/1')}`,
  headers: {
    get: (name: string) =>
      name.toLowerCase() === 'x-console-prefetch-id' ? (id ?? null) : null,
  },
});

const createHarness = () => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const fetchMock = jest.fn(() => new Promise<Response>(() => undefined));
  const context = vm.createContext({
    self: {
      location: { origin },
      addEventListener: (name: string, listener: (event: unknown) => void) => {
        listeners[name] = listener;
      },
    },
    caches: {
      open: jest.fn(async () => ({
        match: jest.fn(async () => undefined),
        put: jest.fn(async () => undefined),
        delete: jest.fn(async () => true),
        keys: jest.fn(async () => []),
      })),
    },
    fetch: fetchMock,
    URL,
    Response,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source, context);
  return { listeners, fetchMock };
};

const dispatch = (harness: ReturnType<typeof createHarness>, request: FetchRequest): FetchEvent => {
  const event: FetchEvent = {
    request,
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  harness.listeners.fetch?.(event);
  return event;
};

describe('service worker media send priority', () => {
  it('starts no more than four media network fetches and starts the next after a body is consumed', async () => {
    const harness = createHarness();
    const responses = Array.from({ length: 5 }, () => new Response('media'));
    harness.fetchMock.mockImplementation(
      () => Promise.resolve(responses.shift() as Response),
    );

    const events = Array.from({ length: 5 }, (_, index) =>
      dispatch(harness, requestFor('/api/media', `prefetch-${index}`)),
    );
    await Promise.resolve();

    expect(harness.fetchMock).toHaveBeenCalledTimes(4);
    await events[0]?.respondWith.mock.calls[0]?.[0];
    await Promise.resolve();
    expect(harness.fetchMock).toHaveBeenCalledTimes(5);
  });

  it('starts an unmarked media request before queued prefetch requests', async () => {
    const harness = createHarness();
    const responses = Array.from({ length: 6 }, () => new Response('media'));
    harness.fetchMock.mockImplementation(
      () => Promise.resolve(responses.shift() as Response),
    );

    for (let index = 0; index < 4; index += 1) {
      dispatch(harness, requestFor('/api/img', `prefetch-${index}`));
    }
    dispatch(harness, requestFor('/api/img', 'prefetch-queued'));
    dispatch(harness, requestFor('/api/img'));
    await Promise.resolve();

    expect(harness.fetchMock.mock.calls[4]?.[0]).toMatchObject({
      url: expect.stringContaining('/api/img'),
    });
    expect(harness.fetchMock.mock.calls[4]?.[0]).toMatchObject({
      headers: expect.objectContaining({
        get: expect.any(Function),
      }),
    });
    expect(
      harness.fetchMock.mock.calls[4]?.[0]?.headers.get('x-console-prefetch-id'),
    ).toBeNull();
  });

  it('rejects a queued prefetch when its abort message arrives', async () => {
    const harness = createHarness();
    const responses = Array.from({ length: 4 }, () => new Response('media'));
    harness.fetchMock.mockImplementation(
      () => Promise.resolve(responses.shift() as Response),
    );
    for (let index = 0; index < 4; index += 1) {
      dispatch(harness, requestFor('/api/media', `prefetch-${index}`));
    }
    const queued = dispatch(harness, requestFor('/api/media', 'queued'));
    const queuedResponse = queued.respondWith.mock.calls[0]?.[0] as Promise<unknown>;

    harness.listeners.message?.({
      data: { type: 'abort-console-prefetch', id: 'queued' },
      waitUntil: jest.fn(),
    });

    await expect(queuedResponse).rejects.toThrow();
    expect(harness.fetchMock).toHaveBeenCalledTimes(4);
  });
});
