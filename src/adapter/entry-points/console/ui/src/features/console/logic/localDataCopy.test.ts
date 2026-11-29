import {
  createLocalDataCopy,
  type LocalDataCopyKeyValueStore,
} from './localDataCopy';

const createMemoryKeyValueStore = (): LocalDataCopyKeyValueStore & {
  entries: Map<string, string>;
} => {
  const entries = new Map<string, string>();
  return {
    entries,
    get: (key) => entries.get(key) ?? null,
    set: (key, value) => {
      entries.set(key, value);
    },
  };
};

const FIXED_NOW = new Date('2026-11-29T01:02:03.000Z');

const createCopy = (store: LocalDataCopyKeyValueStore) =>
  createLocalDataCopy({ store, now: () => FIXED_NOW });

describe('localDataCopy', () => {
  it('returns null when no copy has been saved for the key', () => {
    expect(createCopy(createMemoryKeyValueStore()).read('tabs')).toBeNull();
  });

  it('saves a successful refresh and reads it back with the UTC time it was saved', async () => {
    const store = createMemoryKeyValueStore();
    const copy = createCopy(store);

    const value = await copy.refresh('tabs', async () => ({ items: [1, 2] }));

    expect({ value, read: copy.read('tabs') }).toEqual({
      value: { items: [1, 2] },
      read: { value: { items: [1, 2] }, savedAt: '2026-11-29T01:02:03.000Z' },
    });
  });

  it('keeps the previous good copy when the refresh fetch fails, and rethrows the cause', async () => {
    const store = createMemoryKeyValueStore();
    const copy = createCopy(store);
    await copy.refresh('tabs', async () => 'previous');
    const networkCause = new TypeError('Failed to fetch');

    await expect(
      copy.refresh('tabs', () => Promise.reject(networkCause)),
    ).rejects.toBe(networkCause);
    expect(copy.read('tabs')?.value).toBe('previous');
  });

  it('keeps the previous good copy while a refresh is still pending or was interrupted before it completed', async () => {
    const store = createMemoryKeyValueStore();
    const copy = createCopy(store);
    await copy.refresh('detail:1', async () => 'previous');

    void copy.refresh('detail:1', () => new Promise(() => undefined));

    expect(copy.read('detail:1')?.value).toBe('previous');
  });

  it('keeps the previous good copy when the new value cannot be serialised', async () => {
    const store = createMemoryKeyValueStore();
    const copy = createCopy(store);
    await copy.refresh('detail:1', async () => 'previous');
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    await expect(
      copy.refresh('detail:1', async () => circular),
    ).rejects.toThrow();
    expect(copy.read('detail:1')?.value).toBe('previous');
  });

  it('replaces the copy only when a later refresh succeeds', async () => {
    const copy = createCopy(createMemoryKeyValueStore());
    await copy.refresh('tabs', async () => 'first');
    await copy.refresh('tabs', async () => 'second');

    expect(copy.read('tabs')?.value).toBe('second');
  });

  it('keeps each key independent', async () => {
    const copy = createCopy(createMemoryKeyValueStore());
    await copy.refresh('tabs', async () => 'tab-list');
    await copy.refresh('detail:7', async () => 'item-7');

    expect({
      tabs: copy.read('tabs')?.value,
      detail: copy.read('detail:7')?.value,
    }).toEqual({ tabs: 'tab-list', detail: 'item-7' });
  });

  it('reports a corrupted stored copy as an error instead of returning it as data', () => {
    const store = createMemoryKeyValueStore();
    store.set('tabs', '{not json');

    expect(() => createCopy(store).read('tabs')).toThrow(/tabs/);
  });
});
