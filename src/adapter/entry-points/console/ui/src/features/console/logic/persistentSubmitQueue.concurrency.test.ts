import {
  createPersistentSubmitQueue,
  type PersistentSubmitEntry,
} from './persistentSubmitQueue';

type TestEntry = PersistentSubmitEntry & { projectItemId: string };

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

    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const whileFirstIsPending = [...started];
    release.get('item-a-first')?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const afterSecondItemRelease = [...started];
    release.get('item-b')?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.get('item-a-second')?.();
    await expect(flushing).resolves.toBe('drained');
    expect(whileFirstIsPending).toEqual(['item-a-first', 'item-b']);
    expect(afterSecondItemRelease).toEqual(['item-a-first', 'item-b']);
    expect(started).toEqual(['item-a-first', 'item-b', 'item-a-second']);
  });
});
