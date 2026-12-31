import {
  createPersistentSubmitQueue,
  type PersistentSubmitEntry,
} from './persistentSubmitQueue';

type TestEntry = PersistentSubmitEntry & {
  projectItemId?: string;
  apiPath?: string;
  url?: string;
  requestBody?: unknown;
};

const flushMicrotasks = async (): Promise<void> => {
  for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
};

const createStore = () => {
  let entries: TestEntry[] = [];
  return {
    load: () => [...entries],
    save: (next: TestEntry[]) => {
      entries = [...next];
    },
  };
};

const entry = (id: string, projectItemId: string): TestEntry => ({
  id,
  projectItemId,
});

const storyEntry = (id: string): TestEntry => ({ id });

const urlEntry = (id: string, url: string): TestEntry => ({
  id,
  apiPath: '/api/comment',
  url,
});

describe('persistent submit queue concurrency', () => {
  it('delivers different items concurrently while preserving order for one item', async () => {
    const store = createStore();
    const started: string[] = [];
    const release = new Map<string, () => void>();
    const queue = createPersistentSubmitQueue<TestEntry>({
      store,
      deliver: async (next) => {
        started.push(next.id);
        await new Promise<void>((resolve) => release.set(next.id, resolve));
      },
      isNetworkFailure: () => false,
      describeFailure: (cause) => String(cause),
    });

    queue.enqueue(entry('item-a-first', 'item-a'));
    queue.enqueue(entry('item-b', 'item-b'));
    queue.enqueue(entry('item-a-second', 'item-a'));
    const flushing = queue.flush();

    await flushMicrotasks();
    const whileFirstIsPending = [...started];
    release.get('item-a-first')?.();
    await flushMicrotasks();
    const afterSecondItemRelease = [...started];
    release.get('item-b')?.();
    release.get('item-a-second')?.();
    await expect(flushing).resolves.toBe('drained');
    expect(whileFirstIsPending).toEqual(['item-a-first', 'item-b']);
    expect(afterSecondItemRelease).toEqual([
      'item-a-first',
      'item-b',
      'item-a-second',
    ]);
    expect(started).toEqual(['item-a-first', 'item-b', 'item-a-second']);
  });

  it('serializes actions identified only by URL while sending another URL concurrently', async () => {
    const store = createStore();
    const started: string[] = [];
    const release = new Map<string, () => void>();
    const queue = createPersistentSubmitQueue<TestEntry>({
      store,
      deliver: async (next) => {
        started.push(next.id);
        await new Promise<void>((resolve) => release.set(next.id, resolve));
      },
      isNetworkFailure: () => false,
      describeFailure: (cause) => String(cause),
    });

    queue.enqueue(
      urlEntry('same-url-first', 'https://github.com/acme/repo/issues/1'),
    );
    queue.enqueue(
      urlEntry('same-url-second', 'https://github.com/acme/repo/issues/1'),
    );
    queue.enqueue(
      urlEntry('other-url', 'https://github.com/acme/repo/issues/2'),
    );
    const flushing = queue.flush();

    await flushMicrotasks();
    expect(started).toEqual(['same-url-first', 'other-url']);
    release.get('same-url-first')?.();
    await flushMicrotasks();
    expect(started).toEqual(['same-url-first', 'other-url', 'same-url-second']);
    release.get('same-url-second')?.();
    release.get('other-url')?.();
    await expect(flushing).resolves.toBe('drained');
  });

  it('does not let a held entry for one item block another item', async () => {
    const store = createStore();
    const started: string[] = [];
    const release = new Map<string, () => void>();
    const heldIds = new Set(['item-a-held']);
    const queue = createPersistentSubmitQueue<TestEntry>({
      store: {
        load: () => store.load().filter((next) => !heldIds.has(next.id)),
        save: (next) => store.save(next),
      },
      deliver: async (next) => {
        started.push(next.id);
        await new Promise<void>((resolve) => release.set(next.id, resolve));
      },
      isNetworkFailure: () => false,
      describeFailure: (cause) => String(cause),
    });

    queue.enqueue(entry('item-a-held', 'item-a'));
    queue.enqueue(entry('item-a-after-held', 'item-a'));
    queue.enqueue(entry('item-b', 'item-b'));
    const flushing = queue.flush();
    await flushMicrotasks();

    expect(started).toEqual(['item-a-after-held', 'item-b']);
    release.get('item-a-after-held')?.();
    release.get('item-b')?.();
    await expect(flushing).resolves.toBe('drained');
  });

  it('starts an item enqueued after flushing begins while an earlier item is pending', async () => {
    const store = createStore();
    const started: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const queue = createPersistentSubmitQueue<TestEntry>({
      store,
      deliver: async (next) => {
        started.push(next.id);
        if (next.id === 'item-a') {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
      isNetworkFailure: () => false,
      describeFailure: (cause) => String(cause),
    });

    queue.enqueue(entry('item-a', 'item-a'));
    const flushing = queue.flush();
    await flushMicrotasks();
    queue.enqueue(entry('item-b', 'item-b'));
    await flushMicrotasks();

    expect(started).toEqual(['item-a', 'item-b']);
    releaseFirst();
    await expect(flushing).resolves.toBe('drained');
  });

  it('delivers story operations one after another in press order', async () => {
    const store = createStore();
    const started: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const queue = createPersistentSubmitQueue<TestEntry>({
      store,
      deliver: async (next) => {
        started.push(next.id);
        if (next.id === 'story-first') {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
      isNetworkFailure: () => false,
      describeFailure: (cause) => String(cause),
    });

    queue.enqueue(storyEntry('story-first'));
    queue.enqueue(storyEntry('story-second'));
    const flushing = queue.flush();
    await flushMicrotasks();

    expect(started).toEqual(['story-first']);
    releaseFirst();
    await expect(flushing).resolves.toBe('drained');
    expect(started).toEqual(['story-first', 'story-second']);
  });

  it('delivers a story colour change while a story reorder is pending, and keeps reorders in press order', async () => {
    const store = createStore();
    const started: string[] = [];
    const release = new Map<string, () => void>();
    const queue = createPersistentSubmitQueue<TestEntry>({
      store,
      deliver: async (next) => {
        started.push(next.id);
        await new Promise<void>((resolve) => release.set(next.id, resolve));
      },
      isNetworkFailure: () => false,
      describeFailure: (cause) => String(cause),
    });
    const storyOperationEntry = (id: string, apiPath: string): TestEntry => ({
      id,
      apiPath,
      requestBody: { pjcode: 'acme' },
    });

    queue.enqueue(storyOperationEntry('reorder-first', '/api/reorderstory'));
    queue.enqueue(storyOperationEntry('reorder-second', '/api/reorderstory'));
    queue.enqueue(storyOperationEntry('colour', '/api/storycolor'));
    const flushing = queue.flush();
    await flushMicrotasks();

    expect(started).toEqual(['reorder-first', 'colour']);
    release.get('colour')?.();
    release.get('reorder-first')?.();
    await flushMicrotasks();
    expect(started).toEqual(['reorder-first', 'colour', 'reorder-second']);
    release.get('reorder-second')?.();
    await expect(flushing).resolves.toBe('drained');
  });

  it('resolves offline after a network failure and delivers the pending entry on a later flush', async () => {
    const store = createStore();
    let shouldFail = true;
    const delivered: string[] = [];
    const queue = createPersistentSubmitQueue<TestEntry>({
      store,
      deliver: async (next) => {
        if (shouldFail) throw new TypeError('network unavailable');
        delivered.push(next.id);
      },
      isNetworkFailure: (cause) => cause instanceof TypeError,
      describeFailure: (cause) => String(cause),
    });

    queue.enqueue(entry('retry-after-network-failure', 'item-a'));

    await expect(queue.flush()).resolves.toBe('offline');
    expect(queue.snapshot()).toEqual([
      expect.objectContaining({ id: 'retry-after-network-failure' }),
    ]);

    shouldFail = false;
    await expect(queue.flush()).resolves.toBe('drained');
    expect(delivered).toEqual(['retry-after-network-failure']);
    expect(queue.snapshot()).toEqual([]);
  });
});
