import {
  CLIENT_DIAGNOSTICS_BATCH_LIMIT,
  CLIENT_DIAGNOSTICS_BUFFER_LIMIT,
  CLIENT_DIAGNOSTICS_STORAGE_KEY,
  type ClientDiagnosticEvent,
  type ClientDiagnosticsKeyValueStorage,
  createClientDiagnosticsRecorder,
} from './clientDiagnosticsRecorder';

const memoryStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  const storage: ClientDiagnosticsKeyValueStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  return { storage, values };
};

const event = (id: string): ClientDiagnosticEvent => ({
  id,
  type: 'submit_persisted',
  at: '2026-11-30T02:00:00.000Z',
  pageLoadId: 'page-1',
  bundleVersion: 'v1',
});

const setup = (
  options: {
    initial?: Record<string, string>;
    send?: (events: ClientDiagnosticEvent[]) => Promise<void>;
    storage?: ClientDiagnosticsKeyValueStorage;
  } = {},
) => {
  const memory = memoryStorage(options.initial);
  const sent: string[][] = [];
  const storageErrors: string[] = [];
  const sendErrors: unknown[] = [];
  let idCounter = 0;
  const send =
    options.send ??
    (async (events: ClientDiagnosticEvent[]) => {
      sent.push(events.map((item) => item.id));
    });
  const recorder = createClientDiagnosticsRecorder({
    storage: options.storage ?? memory.storage,
    send,
    createId: () => `id-${++idCounter}`,
    onStorageError: (operation) => {
      storageErrors.push(operation);
    },
    onSendError: (cause) => {
      sendErrors.push(cause);
    },
  });
  return { recorder, memory, sent, storageErrors, sendErrors };
};

const storedIds = (values: Map<string, string>): string[] =>
  (
    JSON.parse(
      values.get(CLIENT_DIAGNOSTICS_STORAGE_KEY) ?? '[]',
    ) as ClientDiagnosticEvent[]
  ).map((item) => item.id);

describe('clientDiagnosticsRecorder', () => {
  test('keeps a recorded event in its own storage key before any send completes', () => {
    const { recorder, memory } = setup({
      send: () => new Promise<void>(() => undefined),
    });
    recorder.record(event('a'));
    expect(storedIds(memory.values)).toEqual(['a']);
    expect(recorder.buffered().map((item) => item.id)).toEqual(['a']);
  });

  test('sends buffered events and drops them only after the send resolves', async () => {
    const { recorder, memory, sent } = setup();
    recorder.record(event('a'));
    recorder.record(event('b'));
    await recorder.flush();
    expect(sent.flat()).toEqual(['a', 'b']);
    expect(recorder.buffered()).toEqual([]);
    expect(storedIds(memory.values)).toEqual([]);
  });

  test('keeps the events when the send fails and reports the cause', async () => {
    const failure = new Error('HTTP 503');
    const { recorder, memory, sendErrors } = setup({
      send: () => Promise.reject(failure),
    });
    recorder.record(event('a'));
    await recorder.flush();
    expect(sendErrors.length).toBeGreaterThan(0);
    expect(sendErrors.every((cause) => cause === failure)).toBe(true);
    expect(storedIds(memory.values)).toEqual(['a']);
  });

  test('sends a later flush after an earlier failure and then drops the events', async () => {
    let fail = true;
    const { recorder, memory, sent } = setup({
      send: async (events) => {
        if (fail) throw new Error('offline');
        sent.push(events.map((item) => item.id));
      },
    });
    recorder.record(event('a'));
    await recorder.flush();
    fail = false;
    await recorder.flush();
    expect(sent).toEqual([['a']]);
    expect(storedIds(memory.values)).toEqual([]);
  });

  test('bounds the buffer by dropping the oldest events', () => {
    const { recorder } = setup({
      send: () => new Promise<void>(() => undefined),
    });
    const total = CLIENT_DIAGNOSTICS_BUFFER_LIMIT + 5;
    for (let index = 0; index < total; index += 1)
      recorder.record(event(`e${index}`));
    const ids = recorder.buffered().map((item) => item.id);
    expect(ids).toHaveLength(CLIENT_DIAGNOSTICS_BUFFER_LIMIT);
    expect(ids[0]).toBe('e5');
    expect(ids[ids.length - 1]).toBe(`e${total - 1}`);
  });

  test('sends at most one batch limit per request', async () => {
    const requests: number[] = [];
    const { recorder } = setup({
      send: async (events) => {
        requests.push(events.length);
      },
    });
    for (
      let index = 0;
      index < CLIENT_DIAGNOSTICS_BATCH_LIMIT + 3;
      index += 1
    ) {
      recorder.record(event(`e${index}`));
    }
    await recorder.flush();
    expect(Math.max(...requests)).toBeLessThanOrEqual(
      CLIENT_DIAGNOSTICS_BATCH_LIMIT,
    );
    expect(requests.reduce((sum, count) => sum + count, 0)).toBe(
      CLIENT_DIAGNOSTICS_BATCH_LIMIT + 3,
    );
  });

  test('caps each request by its UTF-8 size so a batch of long multi-byte events is still accepted', async () => {
    const sizes: number[] = [];
    const { recorder } = setup({
      send: async (events) => {
        sizes.push(new TextEncoder().encode(JSON.stringify({ events })).length);
      },
    });
    const longText = 'あ'.repeat(300);
    for (let index = 0; index < 40; index += 1) {
      recorder.record({
        ...event(`e${index}`),
        errorMessage: longText,
        reason: 'い'.repeat(200),
      });
    }
    await recorder.flush();
    expect(Math.max(...sizes)).toBeLessThanOrEqual(64 * 1024);
    expect(sizes.length).toBeGreaterThan(1);
    expect(recorder.buffered()).toEqual([]);
  });

  test('reloads the events stored by an earlier page load', () => {
    const stored = JSON.stringify([event('from-earlier-load')]);
    const { recorder } = setup({
      initial: { [CLIENT_DIAGNOSTICS_STORAGE_KEY]: stored },
      send: () => new Promise<void>(() => undefined),
    });
    expect(recorder.buffered().map((item) => item.id)).toEqual([
      'from-earlier-load',
    ]);
  });

  test.each([
    ['a stored value that is not JSON', 'not json'],
    ['a stored value that is not a list', '{"events":[]}'],
  ])('reports %s as a load error and starts empty', (_name, raw) => {
    const { recorder, storageErrors } = setup({
      initial: { [CLIENT_DIAGNOSTICS_STORAGE_KEY]: raw },
      send: () => new Promise<void>(() => undefined),
    });
    expect(storageErrors).toEqual(['load']);
    expect(recorder.buffered()).toEqual([]);
  });

  test('reports a failed write without losing the in-memory buffer', () => {
    const throwing: ClientDiagnosticsKeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const { recorder, storageErrors } = setup({
      storage: throwing,
      send: () => new Promise<void>(() => undefined),
    });
    recorder.record(event('a'));
    expect(storageErrors).toEqual(['save']);
    expect(recorder.buffered().map((item) => item.id)).toEqual(['a']);
  });
});

describe('client diagnostics recorder delivery rules', () => {
  test('a batch rejected on every attempt keeps its head event, holds later events, and evicts the head at the buffer limit', async () => {
    const attempts: string[][] = [];
    const { recorder } = setup({
      send: async (events) => {
        attempts.push(events.map((item) => item.id));
        throw new Error('HTTP 400');
      },
    });
    recorder.record(event('head'));
    for (let index = 0; index < CLIENT_DIAGNOSTICS_BUFFER_LIMIT; index += 1) {
      recorder.record(event(`later-${index}`));
    }
    await recorder.flush();
    expect(
      attempts
        .filter((batch) => batch.includes('head'))
        .every((batch) => batch[0] === 'head'),
    ).toBe(true);
    expect(attempts.at(-1)?.[0]).toBe('later-0');
    expect(recorder.buffered().map((item) => item.id)).toEqual(
      Array.from(
        { length: CLIENT_DIAGNOSTICS_BUFFER_LIMIT },
        (_, index) => `later-${index}`,
      ),
    );
  });

  test('recording an event sends it without an explicit flush', async () => {
    const { recorder, sent } = setup();
    recorder.record(event('solo'));
    for (let attempt = 0; attempt < 50 && sent.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(sent).toEqual([['solo']]);
    expect(recorder.buffered()).toEqual([]);
  });
});
