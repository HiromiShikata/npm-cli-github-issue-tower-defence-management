import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { createConsoleRequestPriorityGate } from './features/console/lib/consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './features/console/lib/consoleVideoPrefetch';

Object.assign(globalThis, { MessageChannel, MessagePort });
const {
  Headers,
  Request,
  Response: UndiciResponse,
} = jest.requireActual<typeof import('undici')>('undici');
const Response = UndiciResponse as unknown as typeof globalThis.Response;

type RequestHeaders = InstanceType<typeof Headers>;
type FetchRequest = {
  method: string;
  mode: string;
  url: string;
  headers: RequestHeaders;
  destination: string;
};
type FetchOptions = {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  mode?: string;
};
type FetchEvent = {
  request: FetchRequest;
  respondWith: jest.Mock;
  waitUntil: jest.Mock;
};

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
const origin = 'http://localhost';

const requestFor = (
  endpoint: '/api/img' | '/api/media' | '/api/other',
  id?: string,
  range?: string,
  destination = '',
): FetchRequest => ({
  method: 'GET',
  mode: 'cors',
  url: `${origin}${endpoint}?url=${encodeURIComponent('https://github.com/user-attachments/assets/slow')}&itemUrl=${encodeURIComponent('https://github.com/owner/repo/issues/1')}`,
  headers: new Headers({
    ...(id === undefined ? {} : { 'x-console-prefetch-id': id }),
    ...(range === undefined ? {} : { Range: range }),
  }),
  destination,
});

const createHarness = (timers = { setTimeout, clearTimeout }) => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const fetchMock = jest.fn<Promise<Response>, [FetchRequest, FetchOptions?]>(
    () => new Promise<Response>(() => undefined),
  );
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
    Headers,
    Request,
    ReadableStream,
    console,
    AbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });
  vm.runInContext(source, context);
  return { listeners, fetchMock };
};

const macrotask = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const controlledResponse = (): {
  response: Response;
  close: () => void;
} => {
  let closeStream!: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1]));
      closeStream = () => controller.close();
    },
  });
  return { response: new Response(stream), close: closeStream };
};

const responseWithStream = (
  status: number,
  headers: Record<string, string>,
  chunks: Uint8Array[],
  errorAfterChunks = false,
): Response => {
  let chunkIndex = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[chunkIndex];
      chunkIndex += 1;
      if (chunk !== undefined) {
        controller.enqueue(chunk);
        return;
      }
      if (errorAfterChunks) {
        controller.error(new Error('simulated interrupted media response'));
        return;
      }
      controller.close();
    },
  });
  return new Response(stream, { status, headers });
};

const responseWithReader = (
  status: number,
  headers: Record<string, string>,
  chunks: Uint8Array[],
  errorAfterChunks = false,
): Response => {
  let chunkIndex = 0;
  const reader = {
    read: async (): Promise<
      { done: false; value: Uint8Array } | { done: true; value: undefined }
    > => {
      const chunk = chunks[chunkIndex];
      chunkIndex += 1;
      if (chunk !== undefined) return { done: false, value: chunk };
      if (errorAfterChunks)
        throw new Error('simulated interrupted media response');
      return { done: true, value: undefined };
    },
  };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    body: { getReader: () => reader },
  } as unknown as Response;
};

const dispatch = (
  harness: ReturnType<typeof createHarness>,
  request: FetchRequest,
): FetchEvent => {
  const event: FetchEvent = {
    request,
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  harness.listeners.fetch?.(event);
  return event;
};

describe('service worker media send priority', () => {
  it('starts no more than five media network fetches and starts the next after a body is consumed', async () => {
    const harness = createHarness();
    const controls = Array.from({ length: 6 }, controlledResponse);
    const pending = [...controls];
    harness.fetchMock.mockImplementation(() =>
      Promise.resolve(pending.shift()?.response as Response),
    );

    const events = Array.from({ length: 6 }, (_, index) =>
      dispatch(harness, requestFor('/api/media', `prefetch-${index}`)),
    );
    await macrotask();

    expect(harness.fetchMock).toHaveBeenCalledTimes(5);
    controls[0]?.close();
    const firstResponse = (await events[0]?.respondWith.mock
      .calls[0]?.[0]) as Response;
    const firstBody = firstResponse.body?.getReader();
    await firstBody?.read();
    await firstBody?.read();
    await macrotask();
    expect(harness.fetchMock).toHaveBeenCalledTimes(6);
  });

  it('releases a media slot when the page cancels the response body', async () => {
    const harness = createHarness();
    const sourceCancelled = jest.fn();
    const controls = Array.from({ length: 6 }, () => {
      const pageStream = new ReadableStream<Uint8Array>({
        pull() {},
      });
      const networkStream = new ReadableStream<Uint8Array>({
        pull() {},
        cancel: sourceCancelled,
      });
      return {
        response: {
          body: pageStream,
          clone: () => ({ body: networkStream }),
        } as unknown as Response,
      };
    });
    const pending = [...controls];
    const signals: AbortSignal[] = [];
    harness.fetchMock.mockImplementation((_request, options) => {
      if (options?.signal !== undefined) signals.push(options.signal);
      return Promise.resolve(pending.shift()?.response as Response);
    });

    const events = Array.from({ length: 6 }, (_, index) =>
      dispatch(harness, requestFor('/api/media', `prefetch-${index}`)),
    );
    await macrotask();
    expect(harness.fetchMock).toHaveBeenCalledTimes(5);

    const firstResponse = (await events[0]?.respondWith.mock
      .calls[0]?.[0]) as Response;
    await firstResponse.body?.cancel();
    await macrotask();

    expect(harness.fetchMock).toHaveBeenCalledTimes(6);
    expect(signals[0]?.aborted || sourceCancelled.mock.calls.length > 0).toBe(
      true,
    );
  });

  it('delivers every byte when the page reads a media response normally', async () => {
    const harness = createHarness();
    let closeStream!: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
        closeStream = () => controller.close();
      },
    });
    harness.fetchMock.mockResolvedValue(new Response(stream));

    const event = dispatch(harness, requestFor('/api/media'));
    await macrotask();
    const response = (await event.respondWith.mock.calls[0]?.[0]) as Response;
    closeStream();

    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
  });

  it('starts an unmarked media request before a queued prefetch', async () => {
    const harness = createHarness();
    const bodies = Array.from({ length: 7 }, controlledResponse);
    const pending = [...bodies];
    harness.fetchMock.mockImplementation(() =>
      Promise.resolve(pending.shift()?.response as Response),
    );

    for (let index = 0; index < 5; index += 1) {
      dispatch(harness, requestFor('/api/img', `prefetch-${index}`));
    }
    dispatch(harness, requestFor('/api/img', 'prefetch-queued'));
    dispatch(harness, requestFor('/api/img'));
    await macrotask();
    expect(harness.fetchMock).toHaveBeenCalledTimes(5);
    bodies[0]?.close();
    await macrotask();

    expect(harness.fetchMock).toHaveBeenCalledTimes(6);
    const foregroundRequest = harness.fetchMock.mock.calls[5]?.[0];
    expect(foregroundRequest).toMatchObject({
      url: expect.stringContaining('/api/img'),
    });
    expect(foregroundRequest?.headers.get('x-console-prefetch-id')).toBeNull();
    bodies[5]?.close();
    await macrotask();
    expect(harness.fetchMock).toHaveBeenCalledTimes(7);
    expect(
      harness.fetchMock.mock.calls[6]?.[0].headers.get('x-console-prefetch-id'),
    ).toBe('prefetch-queued');
  });

  it('starts a queued prefetch in the next free slot after unmarked media requests', async () => {
    const harness = createHarness();
    const bodies = Array.from({ length: 6 }, controlledResponse);
    const pending = [...bodies];
    harness.fetchMock.mockImplementation(() =>
      Promise.resolve(pending.shift()?.response as Response),
    );

    const events = Array.from({ length: 5 }, () =>
      dispatch(harness, requestFor('/api/img')),
    );
    dispatch(harness, requestFor('/api/img', 'prefetch-queued'));
    await macrotask();

    expect(harness.fetchMock).toHaveBeenCalledTimes(5);
    bodies[0]?.close();
    const response = (await events[0]?.respondWith.mock
      .calls[0]?.[0]) as Response;
    const reader = response.body?.getReader();
    await reader?.read();
    await reader?.read();
    await macrotask();

    expect(harness.fetchMock).toHaveBeenCalledTimes(6);
    expect(
      harness.fetchMock.mock.calls[5]?.[0].headers.get('x-console-prefetch-id'),
    ).toBe('prefetch-queued');
  });

  it('rejects a queued prefetch when its abort message arrives', async () => {
    const harness = createHarness();
    const bodies = Array.from({ length: 5 }, controlledResponse);
    harness.fetchMock.mockImplementation(() =>
      Promise.resolve(bodies.shift()?.response as Response),
    );
    for (let index = 0; index < 5; index += 1) {
      dispatch(harness, requestFor('/api/media', `prefetch-${index}`));
    }
    const queued = dispatch(harness, requestFor('/api/media', 'queued'));
    const queuedResponse = queued.respondWith.mock
      .calls[0]?.[0] as Promise<unknown>;
    const rejection = expect(queuedResponse).rejects.toThrow();
    await macrotask();

    harness.listeners.message?.({
      data: { type: 'abort-console-prefetch', id: 'queued' },
      waitUntil: jest.fn(),
    });

    await rejection;
    expect(harness.fetchMock).toHaveBeenCalledTimes(5);
  });

  it('starts the network timeout at the start of an admitted request', async () => {
    jest.useFakeTimers();
    try {
      const harness = createHarness({ setTimeout, clearTimeout });
      const signals: AbortSignal[] = [];
      harness.fetchMock.mockImplementation((_request, options) => {
        if (options?.signal !== undefined) signals.push(options.signal);
        return new Promise<Response>(() => undefined);
      });
      for (let index = 0; index < 5; index += 1) {
        const event = dispatch(
          harness,
          requestFor('/api/media', `prefetch-${index}`),
        );
        void Promise.resolve(event.respondWith.mock.calls[0]?.[0]).catch(
          () => undefined,
        );
      }

      await jest.advanceTimersByTimeAsync(19_999);
      expect(signals).toHaveLength(5);
      expect(signals.every((signal) => !signal.aborted)).toBe(true);
      await jest.advanceTimersByTimeAsync(1);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(signals).toHaveLength(5);
    } finally {
      jest.useRealTimers();
    }
  });

  it('forwards an open-ended page fetch range without a bound', async () => {
    const harness = createHarness();
    const body = controlledResponse();
    harness.fetchMock.mockResolvedValue(body.response);
    dispatch(harness, requestFor('/api/media', undefined, 'bytes=0-'));
    await macrotask();
    const forwardedInit = harness.fetchMock.mock.calls[0]?.[1];
    expect(forwardedInit?.headers).toEqual({ Range: 'bytes=0-' });
    expect(forwardedInit?.mode).toBe('same-origin');
    body.close();
  });

  it('bounds an open-ended media range before forwarding it', async () => {
    const harness = createHarness();
    const body = controlledResponse();
    harness.fetchMock.mockResolvedValue(body.response);
    dispatch(harness, requestFor('/api/media', undefined, 'bytes=0-', 'video'));
    await macrotask();
    const forwardedInit = harness.fetchMock.mock.calls[0]?.[1];
    expect(forwardedInit?.headers).toEqual({ Range: 'bytes=0-2097151' });
    expect(forwardedInit?.mode).toBe('same-origin');
    body.close();
  });

  it.each(['video', 'audio'])(
    'bounds an open-ended %s playback range to 2 MiB',
    async (destination) => {
      const harness = createHarness();
      const body = controlledResponse();
      harness.fetchMock.mockResolvedValue(body.response);
      dispatch(
        harness,
        requestFor('/api/media', undefined, 'bytes=1048576-', destination),
      );
      await macrotask();
      const forwardedInit = harness.fetchMock.mock.calls[0]?.[1];
      expect(forwardedInit?.headers).toEqual({
        Range: 'bytes=1048576-3145727',
      });
      expect(forwardedInit?.mode).toBe('same-origin');
      body.close();
    },
  );

  it('bounds a closed playback range larger than 2 MiB', async () => {
    const harness = createHarness();
    const body = controlledResponse();
    harness.fetchMock.mockResolvedValue(body.response);
    dispatch(
      harness,
      requestFor('/api/media', undefined, 'bytes=0-3145727', 'video'),
    );
    await macrotask();
    const forwardedInit = harness.fetchMock.mock.calls[0]?.[1];
    expect(forwardedInit?.headers).toEqual({ Range: 'bytes=0-2097151' });
    body.close();
  });

  it.each(['video', 'audio'])(
    'returns the network response object unchanged for %s playback',
    async (destination) => {
      const harness = createHarness();
      const body = controlledResponse();
      harness.fetchMock.mockResolvedValue(body.response);
      const event = dispatch(
        harness,
        requestFor('/api/media', undefined, 'bytes=0-', destination),
      );
      await macrotask();

      await expect(event.respondWith.mock.calls[0]?.[0]).resolves.toBe(
        body.response,
      );
      body.close();
    },
  );

  it.each(['video', 'audio'])(
    'releases the %s playback slot when response headers arrive',
    async (destination) => {
      const harness = createHarness();
      const controls = Array.from({ length: 6 }, controlledResponse);
      const pending = [...controls];
      harness.fetchMock.mockImplementation(() =>
        Promise.resolve(pending.shift()?.response as Response),
      );

      const events = Array.from({ length: 6 }, () =>
        dispatch(
          harness,
          requestFor('/api/media', undefined, 'bytes=0-', destination),
        ),
      );
      await macrotask();

      expect(harness.fetchMock).toHaveBeenCalledTimes(6);
      expect(events[5]?.respondWith).toHaveBeenCalled();
    },
  );

  it('does not queue a non-media request behind media slots', async () => {
    const harness = createHarness();
    const bodies = Array.from({ length: 4 }, controlledResponse);
    harness.fetchMock.mockImplementation(() =>
      Promise.resolve(bodies.shift()?.response as Response),
    );
    for (let index = 0; index < 4; index += 1) {
      dispatch(harness, requestFor('/api/media', `prefetch-${index}`));
    }
    dispatch(harness, requestFor('/api/other'));
    await macrotask();
    expect(harness.fetchMock).toHaveBeenCalledTimes(4);
  });

  it('keeps the Range header of a short media range request', async () => {
    const harness = createHarness();
    const body = controlledResponse();
    harness.fetchMock.mockResolvedValue(body.response);
    dispatch(harness, requestFor('/api/media', undefined, 'bytes=100-200'));
    await macrotask();
    const forwardedInit = harness.fetchMock.mock.calls[0]?.[1];
    expect(forwardedInit?.headers).toEqual({ Range: 'bytes=100-200' });
    expect(forwardedInit?.mode).toBe('same-origin');
    body.close();
  });

  it('leaves a non-bytes playback range untouched', async () => {
    const harness = createHarness();
    const body = controlledResponse();
    harness.fetchMock.mockResolvedValue(body.response);
    const request = requestFor('/api/media', undefined, 'items=0-', 'video');
    dispatch(harness, request);
    await macrotask();
    const forwardedRequest = harness.fetchMock.mock.calls[0]?.[0];
    const forwardedInit = harness.fetchMock.mock.calls[0]?.[1];
    expect(forwardedRequest).toBe(request);
    expect(forwardedInit?.headers).toBeUndefined();
    expect(forwardedRequest.headers.get('Range')).toBe('items=0-');
    body.close();
  });

  it('completes a resumed video save when the service worker forwards the unbounded range', async () => {
    const harness = createHarness();
    const firstChunk = new Uint8Array(2 * 1024 * 1024 + 1);
    const secondChunk = new Uint8Array(2 * 1024 * 1024 + 1);
    const mediaRanges: string[] = [];
    harness.fetchMock.mockImplementation(async (_request, init) => {
      const range = init?.headers?.Range;
      if (range !== undefined) mediaRanges.push(range);
      if (range === undefined) {
        return responseWithStream(
          200,
          {
            'content-type': 'video/mp4',
            'content-length': String(
              firstChunk.byteLength + secondChunk.byteLength,
            ),
          },
          [firstChunk],
          true,
        );
      }
      if (range !== 'bytes=2097153-') {
        return new Response(null, { status: 416 });
      }
      return responseWithStream(
        206,
        {
          'content-type': 'video/mp4',
          'content-range': `bytes 2097153-4194305/4194306`,
        },
        [secondChunk],
      );
    });
    const fetchUrl: ConsoleMediaFetch = async (url, _signal, headers) => {
      if (url.startsWith('/api/attachment-kind')) {
        return new Response(JSON.stringify({ kind: 'video' }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (headers === undefined) {
        return responseWithReader(
          200,
          {
            'content-type': 'video/mp4',
            'content-length': String(
              firstChunk.byteLength + secondChunk.byteLength,
            ),
          },
          [firstChunk],
          true,
        );
      }
      const request = requestFor('/api/media', undefined, headers?.Range, '');
      request.url = new URL(url, origin).toString();
      request.headers = new Headers(headers);
      const event = dispatch(harness, request);
      return (await event.respondWith.mock.calls[0]?.[0]) as Response;
    };
    const stored: Uint8Array[][] = [];

    await prefetchAttachmentVideos(
      'https://github.com/owner/repo/issues/1',
      ['https://github.com/user-attachments/assets/clip-1'],
      fetchUrl,
      createConsoleRequestPriorityGate({ backgroundLimit: 1 }),
      {
        storeAssembledVideo: async (_cacheKey, chunks) => {
          stored.push(chunks);
        },
      },
    );

    expect(mediaRanges).toEqual(['bytes=2097153-']);
    expect(stored).toHaveLength(1);
  });
});
