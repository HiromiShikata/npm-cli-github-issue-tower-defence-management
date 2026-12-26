import { describe, expect, it, vi } from 'vitest';
import { createSseServerChangeStream } from './sseServerChangeStream';

type FakeSource = {
  addEventListener: (
    type: string,
    listener: (event?: { data?: string; lastEventId?: string }) => void,
  ) => void;
  close: () => void;
  onerror: (() => void) | null;
  readyState: number;
  emit: (type: string, event?: { data?: string; lastEventId?: string }) => void;
  closed: boolean;
};
const createSource = (): FakeSource => {
  const listeners = new Map<
    string,
    (event?: { lastEventId?: string }) => void
  >();
  const source: FakeSource = {
    onerror: null,
    readyState: 1,
    closed: false,
    addEventListener: (type, listener) => listeners.set(type, listener),
    close: () => {
      source.closed = true;
    },
    emit: (type, event) => listeners.get(type)?.(event),
  };
  return source;
};

describe('createSseServerChangeStream', () => {
  it('opens from the stored cursor and dispatches patch and resync events', () => {
    const source = createSource();
    let openedUrl = '';
    let patches = 0;
    let resyncs = 0;
    const stream = createSseServerChangeStream({
      baseUrl: 'https://console.test',
      readCursorRevision: () => 8,
      createEventSource: (url) => {
        openedUrl = String(url);
        return source;
      },
    });
    const unsubscribe = stream.subscribe('P 1', {
      onPatch: () => {
        patches += 1;
      },
      onResync: () => {
        resyncs += 1;
      },
    });
    expect(openedUrl).toBe(
      'https://console.test/v2/api/projects/P%201/stream?cursor=8',
    );
    source.emit('patch');
    source.emit('patch');
    source.emit('resync');
    expect(patches).toBe(2);
    expect(resyncs).toBe(1);
    unsubscribe();
    expect(source.closed).toBe(true);
    source.emit('patch');
    source.emit('resync');
    expect(patches).toBe(2);
    expect(resyncs).toBe(1);
  });

  it('leaves the browser reconnect alone when an open source errors', () => {
    const first = createSource();
    const second = createSource();
    const third = createSource();
    const urls: string[] = [];
    const sources = [first, second, third];
    const stream = createSseServerChangeStream({
      baseUrl: 'https://console.test',
      readCursorRevision: () => 4,
      createEventSource: (url) => {
        urls.push(String(url));
        const source = sources.shift();
        if (source === undefined) throw new Error('fake EventSource exhausted');
        return source;
      },
    });
    stream.subscribe('P', {
      onPatch: () => undefined,
      onResync: () => undefined,
    });
    first.emit('patch', { lastEventId: '9' });
    first.onerror?.();
    expect(urls).toEqual([
      'https://console.test/v2/api/projects/P/stream?cursor=4',
    ]);
    second.onerror?.();
    expect(urls).toHaveLength(1);
  });

  it('schedules one delayed reopen for a closed source and cancels it on unsubscribe', () => {
    const first = createSource();
    const second = createSource();
    first.readyState = 2;
    const urls: string[] = [];
    let scheduledDelay: number | null = null;
    let scheduledCallback: (() => void) | null = null;
    let cancelled = false;
    const stream = createSseServerChangeStream({
      baseUrl: 'https://console.test',
      readCursorRevision: () => 4,
      createEventSource: (url) => {
        urls.push(String(url));
        return urls.length === 1 ? first : second;
      },
      scheduleReconnect: (delayMilliseconds: number, callback: () => void) => {
        scheduledDelay = delayMilliseconds;
        scheduledCallback = callback;
        return () => {
          cancelled = true;
        };
      },
    });
    const unsubscribe = stream.subscribe('P', {
      onPatch: () => undefined,
      onResync: () => undefined,
    });
    first.emit('patch', { lastEventId: '9' });
    first.onerror?.();
    expect(scheduledDelay).toBe(5000);
    expect(urls).toHaveLength(1);
    const callback = scheduledCallback as (() => void) | null;
    callback?.();
    expect(urls).toEqual([
      'https://console.test/v2/api/projects/P/stream?cursor=4',
      'https://console.test/v2/api/projects/P/stream?cursor=9',
    ]);
    second.readyState = 2;
    second.onerror?.();
    unsubscribe();
    expect(cancelled).toBe(true);
  });

  it('reopens at each resync revision and dispatches patches on reopened sources', () => {
    const first = createSource();
    const second = createSource();
    const third = createSource();
    const sources = [first, second, third];
    const urls: string[] = [];
    let resyncs = 0;
    let patches = 0;
    const stream = createSseServerChangeStream({
      baseUrl: 'https://console.test',
      readCursorRevision: () => 2,
      createEventSource: (url) => {
        urls.push(String(url));
        const source = sources.shift();
        if (source === undefined) throw new Error('fake EventSource exhausted');
        return source;
      },
    });
    stream.subscribe('P', {
      onPatch: () => {
        patches += 1;
      },
      onResync: () => {
        resyncs += 1;
      },
    });

    first.emit('resync', {
      data: '{"latestRevision":42,"reason":"cursorOlderThanRetainedRange"}',
    });
    expect(first.closed).toBe(true);
    expect(resyncs).toBe(1);
    expect(urls.at(-1)).toMatch(/cursor=42$/);

    second.emit('patch', { lastEventId: '43' });
    expect(patches).toBe(1);

    second.emit('resync', {
      data: '{"latestRevision":57,"reason":"cursorOlderThanRetainedRange"}',
    });
    expect(second.closed).toBe(true);
    expect(resyncs).toBe(2);
    expect(urls.at(-1)).toMatch(/cursor=57$/);
  });

  it('does not reopen after an invalid resync and logs the error', () => {
    const source = createSource();
    const urls: string[] = [];
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const stream = createSseServerChangeStream({
      baseUrl: 'https://console.test',
      readCursorRevision: () => 2,
      createEventSource: (url) => {
        urls.push(String(url));
        return source;
      },
    });
    stream.subscribe('P', {
      onPatch: () => undefined,
      onResync: () => undefined,
    });

    source.emit('resync', { data: '{"latestRevision":"invalid"}' });

    expect(source.closed).toBe(true);
    expect(urls).toEqual([
      'https://console.test/v2/api/projects/P/stream?cursor=2',
    ]);
    expect(error).toHaveBeenCalledWith(
      'Invalid SSE resync latestRevision',
      '{"latestRevision":"invalid"}',
    );
    error.mockRestore();
  });
});
