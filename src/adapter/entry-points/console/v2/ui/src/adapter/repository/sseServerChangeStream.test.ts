import { describe, expect, it } from 'vitest';
import { createSseServerChangeStream } from './sseServerChangeStream';

type FakeSource = {
  addEventListener: (
    type: string,
    listener: (event?: { lastEventId?: string }) => void,
  ) => void;
  close: () => void;
  onerror: (() => void) | null;
  emit: (type: string, event?: { lastEventId?: string }) => void;
  closed: boolean;
};
const createSource = (): FakeSource => {
  const listeners = new Map<
    string,
    (event?: { lastEventId?: string }) => void
  >();
  const source: FakeSource = {
    onerror: null,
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

  it('reopens after an error at the last patch revision and uses the initial cursor when no patch was seen', () => {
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
      'https://console.test/v2/api/projects/P/stream?cursor=9',
    ]);
    second.onerror?.();
    expect(urls.at(-1)).toBe(
      'https://console.test/v2/api/projects/P/stream?cursor=9',
    );
  });

  it('does not reopen after resync until a new subscription', () => {
    const first = createSource();
    const second = createSource();
    const sources = [first, second];
    let opens = 0;
    const stream = createSseServerChangeStream({
      baseUrl: 'https://console.test',
      readCursorRevision: () => 2,
      createEventSource: () => {
        opens += 1;
        const source = sources.shift();
        if (source === undefined) throw new Error('fake EventSource exhausted');
        return source;
      },
    });
    stream.subscribe('P', {
      onPatch: () => undefined,
      onResync: () => undefined,
    });
    first.emit('resync');
    first.onerror?.();
    expect(first.closed).toBe(true);
    expect(opens).toBe(1);
    stream.subscribe('P', {
      onPatch: () => undefined,
      onResync: () => undefined,
    });
    expect(opens).toBe(2);
  });
});
