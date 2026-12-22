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
    onEventRejected?: (event: ClientDiagnosticEvent, cause: unknown) => void;
  } = {},
) => {
  const memory = memoryStorage(options.initial);
  const sent: string[][] = [];
  const storageErrors: string[] = [];
  const sendErrors: unknown[] = [];
  const rejected: Array<{ event: ClientDiagnosticEvent; cause: unknown }> = [];
  let idCounter = 0;
  const send =
    options.send ??
    (async (events: ClientDiagnosticEvent[]) => {
      sent.push(events.map((item) => item.id));
    });
  const recorderOptions = {
    storage: options.storage ?? memory.storage,
    send,
    createId: () => `id-${++idCounter}`,
    onStorageError: (operation) => {
      storageErrors.push(operation);
    },
    onSendError: (cause) => {
      sendErrors.push(cause);
    },
    onEventRejected: (event: ClientDiagnosticEvent, cause: unknown) => {
      rejected.push({ event, cause });
      options.onEventRejected?.(event, cause);
    },
  } as Parameters<typeof createClientDiagnosticsRecorder>[0];
  const recorder = createClientDiagnosticsRecorder(recorderOptions);
  return { recorder, memory, sent, storageErrors, sendErrors, rejected };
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
  test('drops a permanently rejected head event and delivers later events', async () => {
    const attempts: string[][] = [];
    const rejection = Object.assign(new Error('HTTP 400'), { status: 400 });
    const { recorder, rejected } = setup({
      send: async (events) => {
        attempts.push(events.map((item) => item.id));
        if (events.some((item) => item.id === 'head')) throw rejection;
      },
    });
    recorder.record(event('head'));
    recorder.record(event('later'));
    await recorder.flush();
    expect(attempts).toContainEqual(['later']);
    expect(rejected).toEqual([{ event: event('head'), cause: rejection }]);
    expect(recorder.buffered()).toEqual([]);
  });

  test('bisects a rejected batch and reports only the rejected event', async () => {
    const rejection = Object.assign(new Error('HTTP 400'), { status: 400 });
    const { recorder, sent, rejected } = setup({
      send: async (events) => {
        if (events.some((item) => item.id === 'bad')) throw rejection;
        sent.push(events.map((item) => item.id));
      },
    });
    for (let index = 0; index < 50; index += 1) {
      recorder.record(event(index === 25 ? 'bad' : `event-${index}`));
    }

    await recorder.flush();

    expect(sent.flat()).toHaveLength(49);
    expect(sent.flat()).not.toContain('bad');
    expect(rejected).toEqual([{ event: event('bad'), cause: rejection }]);
    expect(recorder.buffered()).toEqual([]);
  });

  test.each([
    ['plain Error', new Error('offline')],
    ['HTTP 408', Object.assign(new Error('HTTP 408'), { status: 408 })],
    ['HTTP 429', Object.assign(new Error('HTTP 429'), { status: 429 })],
    ['HTTP 500', Object.assign(new Error('HTTP 500'), { status: 500 })],
    ['HTTP 503', Object.assign(new Error('HTTP 503'), { status: 503 })],
  ])('keeps every event for a transient %s failure', async (_name, failure) => {
    const { recorder, memory, sendErrors, rejected } = setup({
      send: () => Promise.reject(failure),
    });
    recorder.record(event('a'));
    recorder.record(event('b'));

    await recorder.flush();

    expect(sendErrors).toContain(failure);
    expect(rejected).toEqual([]);
    expect(storedIds(memory.values)).toEqual(['a', 'b']);
  });

  test.each([
    ['HTTP 401', Object.assign(new Error('HTTP 401'), { status: 401 })],
    ['HTTP 403', Object.assign(new Error('HTTP 403'), { status: 403 })],
  ])(
    'keeps the whole buffered batch for a transient %s failure',
    async (_name, failure) => {
      const attempts: string[][] = [];
      const { recorder, memory, sendErrors, rejected } = setup({
        send: async (events) => {
          attempts.push(events.map((item) => item.id));
          throw failure;
        },
      });
      recorder.record(event('a'));
      recorder.record(event('b'));

      await recorder.flush();

      expect(attempts.length).toBeGreaterThan(0);
      expect(attempts.every((batch) => batch.join() === 'a,b')).toBe(true);
      expect(sendErrors.length).toBeGreaterThan(0);
      expect(sendErrors.every((cause) => cause === failure)).toBe(true);
      expect(rejected).toEqual([]);
      expect(recorder.buffered().map((item) => item.id)).toEqual(['a', 'b']);
      expect(storedIds(memory.values)).toEqual(['a', 'b']);
    },
  );

  test('drops a single event rejected with HTTP 413', async () => {
    const rejection = Object.assign(new Error('HTTP 413'), { status: 413 });
    const { recorder, memory, rejected } = setup({
      send: () => Promise.reject(rejection),
    });
    recorder.record(event('too-large'));

    await recorder.flush();

    expect(rejected).toEqual([{ event: event('too-large'), cause: rejection }]);
    expect(recorder.buffered()).toEqual([]);
    expect(storedIds(memory.values)).toEqual([]);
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
