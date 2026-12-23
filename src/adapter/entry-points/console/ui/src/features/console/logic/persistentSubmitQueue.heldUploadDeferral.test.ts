import {
  createPersistentSubmitQueue,
  type PersistentSubmitEntry,
} from './persistentSubmitQueue';

type TestEntry = PersistentSubmitEntry & { label: string };

class NetworkDownError extends Error {}
class HeldUploadWaitError extends NetworkDownError {}

const createSharedStorage = () => {
  let raw: string | null = null;
  return {
    read: (): string | null => raw,
    write: (value: string): void => {
      raw = value;
    },
  };
};

const createQueue = (
  storage: ReturnType<typeof createSharedStorage>,
  deliver: (entryToSend: TestEntry) => Promise<void>,
) =>
  createPersistentSubmitQueue<TestEntry>({
    store: {
      load: (): TestEntry[] => {
        const raw = storage.read();
        return raw === null ? [] : (JSON.parse(raw) as TestEntry[]);
      },
      save: (entries: TestEntry[]): void => {
        storage.write(JSON.stringify(entries));
      },
    },
    deliver,
    isNetworkFailure: (cause: unknown): boolean =>
      cause instanceof NetworkDownError,
    isDeferral: (cause: unknown): boolean =>
      cause instanceof HeldUploadWaitError,
    describeFailure: (cause: unknown): string =>
      cause instanceof Error ? cause.message : String(cause),
  });

const entry = (id: string): TestEntry => ({ id, label: `label-${id}` });

describe('persistentSubmitQueue held upload deferral', () => {
  it('keeps a deferred entry pending, delivers the independent entries behind it, and drains', async () => {
    const storage = createSharedStorage();
    const delivered: string[] = [];
    const queue = createQueue(storage, async (sent) => {
      if (sent.id === 'a') throw new HeldUploadWaitError('held a waits');
      delivered.push(sent.id);
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));
    queue.enqueue(entry('c'));

    const outcome = await queue.flush();

    expect({
      outcome,
      delivered,
      remaining: queue.snapshot().map((remaining) => remaining.id),
    }).toEqual({ outcome: 'drained', delivered: ['b', 'c'], remaining: ['a'] });
  });

  it('reports the deferred entry through onDeferred and not through onFailed', async () => {
    const storage = createSharedStorage();
    const deferred: string[] = [];
    const failed: string[] = [];
    const queue = createQueue(storage, async () => {
      throw new HeldUploadWaitError('held a waits');
    });
    queue.enqueue(entry('a'));

    await queue.flush({
      onDeferred: (entryToDefer) => deferred.push(entryToDefer.id),
      onFailed: (entryToFail) => failed.push(entryToFail.id),
    });

    expect({ deferred, failed }).toEqual({ deferred: ['a'], failed: [] });
  });

  it('delivers a deferred entry on a later flush once its wait has ended', async () => {
    const storage = createSharedStorage();
    const delivered: string[] = [];
    let waiting = true;
    const queue = createQueue(storage, async (sent) => {
      if (sent.id === 'a' && waiting)
        throw new HeldUploadWaitError('held a waits');
      delivered.push(sent.id);
    });
    queue.enqueue(entry('a'));
    await queue.flush();
    waiting = false;

    const outcome = await queue.flush();

    expect({
      outcome,
      delivered,
      remaining: queue.snapshot(),
    }).toEqual({ outcome: 'drained', delivered: ['a'], remaining: [] });
  });

  it('still stops at an ordinary network failure and reports offline', async () => {
    const storage = createSharedStorage();
    const attempted: string[] = [];
    const queue = createQueue(storage, async (sent) => {
      attempted.push(sent.id);
      throw new NetworkDownError('offline');
    });
    queue.enqueue(entry('a'));
    queue.enqueue(entry('b'));

    expect({
      outcome: await queue.flush(),
      attempted,
    }).toEqual({ outcome: 'offline', attempted: ['a'] });
  });
});
