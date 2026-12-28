import {
  CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY,
  CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX,
  type ClientDiagnosticEvent,
  type ClientDiagnosticsKeyValueStorage,
  createClientDiagnosticsRecorder,
  createOrphanedClientDiagnosticsRecovery,
} from './clientDiagnosticsRecorder';

const createSharedStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  const storage: ClientDiagnosticsKeyValueStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    listKeys: () => [...values.keys()],
  };
  return { storage, values };
};

const eventOf = (id: string): ClientDiagnosticEvent => ({
  id,
  type: 'submit_removed',
  at: '2026-12-27T10:00:00.000Z',
  pageLoadId: 'page',
  bundleVersion: 'bundle',
  actionId: id,
});

const transientFailure = (): Error & { status: number } =>
  Object.assign(new Error('unavailable'), { status: 503 });

const permanentFailure = (): Error & { status: number } =>
  Object.assign(new Error('bad request'), { status: 400 });

const ownKeyOf = (pageLoadId: string): string =>
  `${CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX}${pageLoadId}`;

const recoverAbandonedKey = async (
  _key: string,
  recover: () => Promise<void>,
): Promise<void> => recover();

describe('client diagnostics per-page buffers', () => {
  it('keeps the unsent events of another page load when a later page load starts', async () => {
    const { storage, values } = createSharedStorage();
    const earlier = createClientDiagnosticsRecorder({
      storage,
      ownStorageKey: ownKeyOf('earlier'),
      send: async () => {
        throw transientFailure();
      },
      createId: () => 'unused',
      onStorageError: () => undefined,
      onSendError: () => undefined,
    });
    earlier.record(eventOf('earlier-1'));
    await earlier.flush();

    const later = createClientDiagnosticsRecorder({
      storage,
      ownStorageKey: ownKeyOf('later'),
      send: async () => undefined,
      createId: () => 'unused',
      onStorageError: () => undefined,
      onSendError: () => undefined,
    });
    await later.flush();

    expect(JSON.parse(values.get(ownKeyOf('earlier')) ?? '[]')).toEqual([
      eventOf('earlier-1'),
    ]);
    expect(later.buffered()).toEqual([]);
  });

  it('removes its own key once every buffered event is delivered', async () => {
    const { storage, values } = createSharedStorage();
    const sent: string[] = [];
    const recorder = createClientDiagnosticsRecorder({
      storage,
      ownStorageKey: ownKeyOf('page'),
      send: async (events) => {
        sent.push(...events.map((event) => event.id));
      },
      createId: () => 'unused',
      onStorageError: () => undefined,
      onSendError: () => undefined,
    });
    recorder.record(eventOf('one'));
    await recorder.flush();

    expect(sent).toEqual(['one']);
    expect(values.has(ownKeyOf('page'))).toBe(false);
  });

  it('sends the events left by other page loads and the legacy key, and removes their keys', async () => {
    const { storage, values } = createSharedStorage({
      [ownKeyOf('a')]: JSON.stringify([eventOf('a-1')]),
      [CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY]: JSON.stringify([
        eventOf('legacy-1'),
      ]),
      [ownKeyOf('own')]: JSON.stringify([eventOf('own-1')]),
    });
    const sent: string[] = [];
    const recover = createOrphanedClientDiagnosticsRecovery({
      storage,
      ownStorageKey: ownKeyOf('own'),
      send: async (events) => {
        sent.push(...events.map((event) => event.id));
      },
      withAbandonedKey: recoverAbandonedKey,
      onStorageError: () => undefined,
      onSendError: () => undefined,
    });
    await recover();

    expect(sent.sort()).toEqual(['a-1', 'legacy-1']);
    expect(values.has(ownKeyOf('a'))).toBe(false);
    expect(values.has(CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY)).toBe(false);
    expect(JSON.parse(values.get(ownKeyOf('own')) ?? '[]')).toEqual([
      eventOf('own-1'),
    ]);
  });

  it.each([
    ['a', 'delivered', false],
    ['a', 'partly failed', true],
    [CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY, 'delivered', false],
    [CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY, 'partly failed', true],
  ] as const)(
    'keeps events written during %s recovery when delivery is %s',
    async (keyName, _delivery, shouldFail) => {
      const key = keyName === 'a' ? ownKeyOf(keyName) : keyName;
      const { storage, values } = createSharedStorage({
        [key]: JSON.stringify([eventOf('before')]),
      });
      const recover = createOrphanedClientDiagnosticsRecovery({
        storage,
        ownStorageKey: ownKeyOf('own'),
        send: async () => {
          values.set(key, JSON.stringify([eventOf('during')]));
          if (shouldFail) throw transientFailure();
        },
        withAbandonedKey: recoverAbandonedKey,
        onStorageError: () => undefined,
        onSendError: () => undefined,
      });

      await recover();

      expect(JSON.parse(values.get(key) ?? 'null')).toEqual([
        eventOf('during'),
      ]);
    },
  );

  it('keeps an orphaned key whose delivery fails, for the next attempt', async () => {
    const { storage, values } = createSharedStorage({
      [ownKeyOf('a')]: JSON.stringify([eventOf('a-1')]),
    });
    const sendErrors: unknown[] = [];
    const recover = createOrphanedClientDiagnosticsRecovery({
      storage,
      ownStorageKey: ownKeyOf('own'),
      send: async () => {
        throw transientFailure();
      },
      withAbandonedKey: recoverAbandonedKey,
      onStorageError: () => undefined,
      onSendError: (cause) => sendErrors.push(cause),
    });
    await recover();

    expect(sendErrors).toHaveLength(1);
    expect(JSON.parse(values.get(ownKeyOf('a')) ?? '[]')).toEqual([
      eventOf('a-1'),
    ]);
  });

  it('reports and drops orphaned events the server rejects permanently', async () => {
    const { storage, values } = createSharedStorage({
      [ownKeyOf('a')]: JSON.stringify([eventOf('a-1')]),
    });
    const rejected: string[] = [];
    const recover = createOrphanedClientDiagnosticsRecovery({
      storage,
      ownStorageKey: ownKeyOf('own'),
      send: async () => {
        throw permanentFailure();
      },
      withAbandonedKey: recoverAbandonedKey,
      onStorageError: () => undefined,
      onSendError: () => undefined,
      onEventRejected: (event) => rejected.push(event.id),
    });
    await recover();

    expect(rejected).toEqual(['a-1']);
    expect(values.has(ownKeyOf('a'))).toBe(false);
  });

  it('recovers only keys whose page has been abandoned', async () => {
    const { storage, values } = createSharedStorage({
      [ownKeyOf('live')]: JSON.stringify([eventOf('live-1')]),
      [ownKeyOf('abandoned')]: JSON.stringify([eventOf('abandoned-1')]),
    });
    const sent: string[] = [];
    const recover = createOrphanedClientDiagnosticsRecovery({
      storage,
      ownStorageKey: ownKeyOf('current'),
      send: async (events) => {
        sent.push(...events.map((event) => event.id));
      },
      withAbandonedKey: async (
        key: string,
        recoverKey: () => Promise<void>,
      ) => {
        if (key === ownKeyOf('abandoned')) await recoverKey();
      },
      onStorageError: () => undefined,
      onSendError: () => undefined,
    });

    await recover();

    expect(sent).toEqual(['abandoned-1']);
    expect(values.has(ownKeyOf('live'))).toBe(true);
    expect(values.has(ownKeyOf('abandoned'))).toBe(false);
  });

  it('keeps malformed orphan keys while continuing with valid orphan keys', async () => {
    const { storage, values } = createSharedStorage({
      [ownKeyOf('malformed-json')]: '{',
      [ownKeyOf('malformed-list')]: JSON.stringify({ event: eventOf('bad') }),
      [ownKeyOf('valid')]: JSON.stringify([eventOf('valid-1')]),
    });
    const sent: string[] = [];
    const storageErrors: Array<'load' | 'save'> = [];
    const recover = createOrphanedClientDiagnosticsRecovery({
      storage,
      ownStorageKey: ownKeyOf('current'),
      send: async (events) => {
        sent.push(...events.map((event) => event.id));
      },
      withAbandonedKey: recoverAbandonedKey,
      onStorageError: (operation) => storageErrors.push(operation),
      onSendError: () => undefined,
    });

    await recover();

    expect(storageErrors).toEqual(['load', 'load']);
    expect(sent).toEqual(['valid-1']);
    expect(values.get(ownKeyOf('malformed-json'))).toBe('{');
    expect(values.get(ownKeyOf('malformed-list'))).toBe(
      JSON.stringify({ event: eventOf('bad') }),
    );
    expect(values.has(ownKeyOf('valid'))).toBe(false);
  });
});
