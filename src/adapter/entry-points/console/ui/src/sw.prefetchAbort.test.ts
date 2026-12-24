import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type GlobalWithMessaging = {
  MessagePort?: unknown;
  MessageChannel?: unknown;
};

(globalThis as GlobalWithMessaging).MessagePort = MessagePort;
(globalThis as GlobalWithMessaging).MessageChannel = MessageChannel;

import { Response as UndiciResponse } from 'undici';

const swSourceCode = fs.readFileSync(
  path.join(__dirname, '../public/sw.js'),
  'utf-8',
);

type RequestHeaders = {
  get: (name: string) => string | null;
};

type FakeFetchRequest = {
  method: string;
  url: string;
  mode: string;
  headers: RequestHeaders;
};

type FetchListenerEvent = {
  request: FakeFetchRequest;
  respondWith: jest.Mock;
  waitUntil: jest.Mock;
};

type ServiceWorkerListeners = Partial<
  Record<'fetch' | 'message', (event: unknown) => void>
>;

type SwHarness = {
  listeners: ServiceWorkerListeners;
  mockFetch: jest.Mock;
};

const createHeaders = (id?: string): RequestHeaders => ({
  get: (name: string) =>
    name.toLowerCase() === 'x-console-prefetch-id' ? (id ?? null) : null,
});

const createSwHarness = (): SwHarness => {
  const listeners: ServiceWorkerListeners = {};
  const mockSelf = {
    addEventListener: (
      eventName: 'fetch' | 'message',
      handler: (event: unknown) => void,
    ) => {
      listeners[eventName] = handler;
    },
    location: { origin: 'http://localhost' },
    clients: { claim: jest.fn() },
    skipWaiting: jest.fn(),
  };
  const mockFetch = jest.fn();
  const sandbox = vm.createContext({
    self: mockSelf,
    caches: {
      open: jest.fn(async () => ({ match: jest.fn(async () => undefined) })),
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
  return { listeners, mockFetch };
};

const createFetchRequest = (
  endpoint: '/api/img' | '/api/media',
  id?: string,
): FakeFetchRequest => ({
  method: 'GET',
  url: `http://localhost${endpoint}?url=${encodeURIComponent('https://github.com/user-attachments/assets/fixture')}&itemUrl=${encodeURIComponent('https://github.com/owner/repo/issues/1')}`,
  mode: 'cors',
  headers: createHeaders(id),
});

const dispatchFetch = (
  harness: SwHarness,
  request: FakeFetchRequest,
): FetchListenerEvent => {
  const event: FetchListenerEvent = {
    request,
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  const listener = harness.listeners.fetch;
  if (listener === undefined) throw new Error('missing fetch listener');
  listener(event);
  return event;
};

const flushMicrotasks = async (): Promise<void> => {
  for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
};

describe('console prefetch abort messages', () => {
  it.each(['/api/img', '/api/media'] as const)(
    'aborts the upstream %s request for a matching id',
    async (endpoint) => {
      const harness = createSwHarness();
      harness.mockFetch.mockReturnValue(new Promise(() => undefined));
      dispatchFetch(harness, createFetchRequest(endpoint, 'prefetch-a'));
      await flushMicrotasks();

      const signal = harness.mockFetch.mock.calls[0]?.[1]
        ?.signal as AbortSignal;
      harness.listeners.message?.({
        data: { type: 'abort-console-prefetch', id: 'prefetch-a' },
        waitUntil: jest.fn(),
      });

      expect(signal.aborted).toBe(true);
    },
  );

  it('does not abort a request for another id', async () => {
    const harness = createSwHarness();
    harness.mockFetch.mockReturnValue(new Promise(() => undefined));
    dispatchFetch(harness, createFetchRequest('/api/img', 'prefetch-a'));
    await flushMicrotasks();

    const signal = harness.mockFetch.mock.calls[0]?.[1]?.signal as AbortSignal;
    harness.listeners.message?.({
      data: { type: 'abort-console-prefetch', id: 'prefetch-b' },
      waitUntil: jest.fn(),
    });

    expect(signal.aborted).toBe(false);
  });

  it('leaves requests without a prefetch id unaffected', async () => {
    const harness = createSwHarness();
    harness.mockFetch.mockReturnValue(new Promise(() => undefined));
    dispatchFetch(harness, createFetchRequest('/api/media'));
    await flushMicrotasks();

    const signal = harness.mockFetch.mock.calls[0]?.[1]?.signal as AbortSignal;
    harness.listeners.message?.({
      data: { type: 'abort-console-prefetch', id: 'prefetch-a' },
      waitUntil: jest.fn(),
    });

    expect(signal.aborted).toBe(false);
  });
});
