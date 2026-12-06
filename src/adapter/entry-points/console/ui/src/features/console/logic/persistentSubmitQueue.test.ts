import {
  createPersistentSubmitQueue,
  type PersistentSubmitEntry,
  type PersistentSubmitQueueOptions,
} from './persistentSubmitQueue';

type TestEntry = PersistentSubmitEntry & { label: string };

class NetworkDownError extends Error {}
class ServerRejectedError extends Error {}

const isNetworkFailure = (cause: unknown): boolean =>
  cause instanceof NetworkDownError;
const describeFailure = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const createSharedStorage = () => {
  let raw: string | null = null;
  return {
    read: (): string | null => raw,
    write: (value: string): void => {
      raw = value;
    },
  };
};

const createStore = (storage: ReturnType<typeof createSharedStorage>) => ({
  load: (): TestEntry[] => {
    const raw = storage.read();
    return raw === null ? [] : (JSON.parse(raw) as TestEntry[]);
  },
  save: (entries: TestEntry[]): void => {
    storage.write(JSON.stringify(entries));
  },
});

const entry = (id: string): TestEntry => ({ id, label: `label-${id}` });

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const createQueue = (
  storage: ReturnType<typeof createSharedStorage>,
  deliver: (entryToSend: TestEntry) => Promise<void>,
) => {
  const options: PersistentSubmitQueueOptions<TestEntry> = {
    store: createStore(storage),
    deliver,
    isNetworkFailure,
    describeFailure,
  };
  return createPersistentSubmitQueue(options);
};

describe('persistentSubmitQueue', () => {
  it('delivers pending entries one at a time in enqueue order and drains the store', async () => {
    const storage = createSharedStorage();
    const delivered: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const queue = createQueue(storage, async (sent) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await tick();
      inFlight -= 1;
      delivered.push(sent.id);
    });

    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));
    queue.enqueue(entry('c'));

    expect(await queue.flush()).toBe('drained');
    expect({ delivered, maxInFlight, remaining: queue.snapshot() }).toEqual({
      delivered: ['a', 'b', 'c'],
      maxInFlight: 1,
      remaining: [],
    });
  });

  it('persists an entry at enqueue time, before any delivery is attempted', () => {
    const storage = createSharedStorage();
    const queue = createQueue(storage, async () => {
      throw new Error('must not be called by enqueue');
    });

    queue.enqueue(entry('a'));

    expect(JSON.parse(storage.read() ?? '[]')).toEqual([entry('a')]);
  });

  it('stops the flush at a network failure, keeps that entry and every later entry pending, and reports offline', async () => {
    const storage = createSharedStorage();
    const attempted: string[] = [];
    const queue = createQueue(storage, async (sent) => {
      attempted.push(sent.id);
      if (sent.id === 'b') throw new NetworkDownError('offline');
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));
    queue.enqueue(entry('c'));

    expect(await queue.flush()).toBe('offline');
    expect({ attempted, pending: queue.snapshot() }).toEqual({
      attempted: ['a', 'b'],
      pending: [entry('b'), entry('c')],
    });
  });

  it('marks a server-rejected entry failed with its reason and continues with the next entry', async () => {
    const storage = createSharedStorage();
    const queue = createQueue(storage, async (sent) => {
      if (sent.id === 'b') throw new ServerRejectedError('item is closed');
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));
    queue.enqueue(entry('c'));

    expect(await queue.flush()).toBe('drained');
    expect(queue.snapshot()).toEqual([
      { ...entry('b'), failedReason: 'item is closed' },
    ]);
  });

  it('does not retry an entry already marked failed, while a new entry is still delivered', async () => {
    const storage = createSharedStorage();
    const attempted: string[] = [];
    const queue = createQueue(storage, async (sent) => {
      attempted.push(sent.id);
      if (sent.id === 'b') throw new ServerRejectedError('rejected');
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));
    await queue.flush();
    attempted.length = 0;

    queue.enqueue(entry('d'));
    expect(await queue.flush()).toBe('drained');
    expect({ attempted, remaining: queue.snapshot() }).toEqual({
      attempted: ['d'],
      remaining: [{ ...entry('b'), failedReason: 'rejected' }],
    });
  });

  it('keeps an entry appended while offline behind the earlier pending entry and never sends it ahead', async () => {
    const storage = createSharedStorage();
    let networkUp = false;
    const attempted: string[] = [];
    const queue = createQueue(storage, async (sent) => {
      attempted.push(sent.id);
      if (!networkUp) throw new NetworkDownError('offline');
    });
    queue.enqueue(entry('a'));
    expect(await queue.flush()).toBe('offline');

    queue.enqueue(entry('b'));
    expect(await queue.flush()).toBe('offline');
    expect(attempted).toEqual(['a', 'a']);

    networkUp = true;
    expect(await queue.flush()).toBe('drained');
    expect(attempted).toEqual(['a', 'a', 'a', 'b']);
  });

  it('delivers an entry enqueued during an active flush after the entries that were already waiting', async () => {
    const storage = createSharedStorage();
    const delivered: string[] = [];
    let enqueuedDuringFlush = false;
    const queue = createQueue(storage, async (sent) => {
      delivered.push(sent.id);
      if (sent.id === 'a' && !enqueuedDuringFlush) {
        enqueuedDuringFlush = true;
        queue.enqueue(entry('c'));
      }
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));

    expect(await queue.flush()).toBe('drained');
    expect(delivered).toEqual(['a', 'b', 'c']);
  });

  it('restores persisted entries in order on a new instance and does not resend entries delivered before the reload', async () => {
    const storage = createSharedStorage();
    const firstPage = createQueue(storage, async () => undefined);
    firstPage.enqueue(entry('x'));
    firstPage.enqueue(entry('a'));
    firstPage.enqueue(entry('b'));
    await firstPage.flush();

    const delivered: string[] = [];
    const reloadedPage = createQueue(storage, async (sent) => {
      delivered.push(sent.id);
    });
    expect(reloadedPage.snapshot()).toEqual([]);
    expect(await reloadedPage.flush()).toBe('drained');
    expect(delivered).toEqual([]);

    const crashPage = createQueue(storage, async () => undefined);
    crashPage.enqueue(entry('p'));
    crashPage.enqueue(entry('q'));
    const restored = createQueue(storage, async (sent) => {
      delivered.push(sent.id);
    });
    expect(await restored.flush()).toBe('drained');
    expect(delivered).toEqual(['p', 'q']);
  });

  it('resends an entry whose send was interrupted by a browser kill, with the same id, and no other entry', async () => {
    const storage = createSharedStorage();
    const interruptedPage = createQueue(
      storage,
      () => new Promise(() => undefined),
    );
    interruptedPage.enqueue(entry('a'));
    interruptedPage.enqueue(entry('b'));
    void interruptedPage.flush();
    await tick();

    const sentIds: string[] = [];
    const reloadedPage = createQueue(storage, async (sent) => {
      sentIds.push(sent.id);
    });
    expect(await reloadedPage.flush()).toBe('drained');
    expect(sentIds).toEqual(['a', 'b']);
  });

  it('reports each failure to the flush listener with its kind, in order', async () => {
    const storage = createSharedStorage();
    const queue = createQueue(storage, async (sent) => {
      if (sent.id === 'b') throw new ServerRejectedError('nope');
      if (sent.id === 'c') throw new NetworkDownError('down');
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));
    queue.enqueue(entry('c'));
    const reports: string[] = [];

    const outcome = await queue.flush({
      onFailed: (sent, _cause, kind) => {
        reports.push(`${sent.id}:${kind}`);
      },
    });
    expect({ outcome, reports }).toEqual({
      outcome: 'offline',
      reports: ['b:rejected', 'c:network'],
    });
  });

  it('delivers an entry that lands while a run is finishing when a second flush was requested during that run', async () => {
    const storage = createSharedStorage();
    const baseStore = createStore(storage);
    let armed = false;
    let injected = false;
    const delivered: string[] = [];
    const queue = createPersistentSubmitQueue<TestEntry>({
      store: {
        load: () => {
          const entries = baseStore.load();
          if (armed && !injected && entries.length === 0) {
            injected = true;
            queue.enqueue(entry('b'));
          }
          return entries;
        },
        save: baseStore.save,
      },
      deliver: async (sent) => {
        delivered.push(sent.id);
      },
      isNetworkFailure,
      describeFailure,
    });
    queue.enqueue(entry('a'));
    armed = true;

    const first = queue.flush();
    const second = queue.flush();

    expect([await first, await second]).toEqual(['drained', 'drained']);
    expect(delivered).toEqual(['a', 'b']);
  });

  it('shares one run between overlapping flush calls so each entry is delivered once', async () => {
    const storage = createSharedStorage();
    const delivered: string[] = [];
    const queue = createQueue(storage, async (sent) => {
      await tick();
      delivered.push(sent.id);
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));

    const [first, second] = await Promise.all([queue.flush(), queue.flush()]);
    expect({ first, second, delivered }).toEqual({
      first: 'drained',
      second: 'drained',
      delivered: ['a', 'b'],
    });
  });

  it('marks a rejected entry as a definitive refusal only when the classifier says so', async () => {
    class RefusedError extends Error {}
    const storage = createSharedStorage();
    const queue = createPersistentSubmitQueue<TestEntry>({
      store: createStore(storage),
      deliver: async (entryToSend) => {
        throw entryToSend.id === 'refused'
          ? new RefusedError('HTTP 422')
          : new ServerRejectedError('HTTP 500');
      },
      isNetworkFailure,
      describeFailure,
      isDefinitiveRefusal: (cause) => cause instanceof RefusedError,
    });
    queue.enqueue(entry('refused'));
    queue.enqueue(entry('transient'));
    await queue.flush();
    expect(
      JSON.parse(storage.read() ?? '[]').map((stored: TestEntry) => [
        stored.id,
        stored.failedReason,
        stored.definitiveRefusal,
      ]),
    ).toEqual([
      ['refused', 'HTTP 422', true],
      ['transient', 'HTTP 500', undefined],
    ]);
  });
});
