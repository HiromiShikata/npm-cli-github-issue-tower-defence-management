import {
  createImageUrlMemo,
  type ImageUrlMemoEntries,
  type ImageUrlMemoStore,
} from './consoleImageUrlMemo';

const createMemoryStore = (
  initial: ImageUrlMemoEntries = {},
): ImageUrlMemoStore & { loads: number; saves: ImageUrlMemoEntries[] } => {
  let entries = { ...initial };
  const store = {
    loads: 0,
    saves: [] as ImageUrlMemoEntries[],
    load: async (): Promise<ImageUrlMemoEntries> => {
      store.loads += 1;
      return { ...entries };
    },
    save: async (next: ImageUrlMemoEntries): Promise<void> => {
      entries = { ...next };
      store.saves.push({ ...next });
    },
  };
  return store;
};

describe('createImageUrlMemo', () => {
  it('extracts each distinct Markdown body once and persists only new bodies', async () => {
    const extract = jest.fn((markdown: string): string[] => [
      `url:${markdown.length}`,
    ]);
    const store = createMemoryStore();
    const memo = createImageUrlMemo({ extract, store });

    await memo.hydrate();
    expect(memo.imageUrls('same body')).toEqual(['url:9']);
    expect(memo.imageUrls('same body')).toEqual(['url:9']);
    expect(memo.imageUrls('different body')).toEqual(['url:14']);
    await memo.persist();
    await memo.persist();

    expect(extract).toHaveBeenCalledTimes(2);
    expect(store.loads).toBe(1);
    expect(store.saves).toHaveLength(1);
    expect(Object.keys(store.saves[0])).toHaveLength(2);
    expect(Object.keys(store.saves[0])).not.toContain('same body');
  });

  it('hydrates a new memo from the persisted entries without extracting unchanged content', async () => {
    const store = createMemoryStore();
    const firstExtract = jest.fn((_markdown: string): string[] => ['one']);
    const firstMemo = createImageUrlMemo({ extract: firstExtract, store });

    await firstMemo.hydrate();
    firstMemo.imageUrls('unchanged markdown');
    await firstMemo.persist();

    const secondExtract = jest.fn((_markdown: string): string[] => ['two']);
    const secondMemo = createImageUrlMemo({ extract: secondExtract, store });
    await secondMemo.hydrate();
    await secondMemo.hydrate();

    expect(secondMemo.imageUrls('unchanged markdown')).toEqual(['one']);
    expect(secondExtract).not.toHaveBeenCalled();
    expect(store.loads).toBe(2);
  });

  it('logs storage failures and continues extracting and persisting', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const extract = jest.fn((_markdown: string): string[] => ['url']);
    const store: ImageUrlMemoStore = {
      load: jest.fn().mockRejectedValue(new Error('load failed')),
      save: jest.fn().mockRejectedValue(new Error('save failed')),
    };
    const memo = createImageUrlMemo({ extract, store });

    await memo.hydrate();
    expect(memo.imageUrls('body')).toEqual(['url']);
    await expect(memo.persist()).resolves.toBeUndefined();
    expect(extract).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(2);
    warning.mockRestore();
  });

  it('persists entries extracted while an earlier save is pending', async () => {
    let resolveSave: (() => void) | undefined;
    let storedEntries: ImageUrlMemoEntries = {};
    let saveCount = 0;
    const store: ImageUrlMemoStore = {
      load: async () => storedEntries,
      save: async (entries) => {
        storedEntries = JSON.parse(
          JSON.stringify(entries),
        ) as ImageUrlMemoEntries;
        saveCount += 1;
        if (saveCount === 1) {
          await new Promise<void>((resolve) => {
            resolveSave = resolve;
          });
        }
      },
    };
    const memo = createImageUrlMemo({
      extract: (markdown) => [`url:${markdown}`],
      store,
    });

    memo.imageUrls('first');
    const persist = memo.persist();
    await Promise.resolve();
    memo.imageUrls('second');
    resolveSave?.();

    await persist;
    expect(Object.keys(storedEntries)).toHaveLength(2);
    expect(saveCount).toBe(2);
  });

  it('bounds persisted entries while retaining recently used hydrated entries', async () => {
    const store = createMemoryStore();
    const seedMemo = createImageUrlMemo({
      extract: (markdown) => [`url:${markdown}`],
      store,
    });
    seedMemo.imageUrls('old');
    seedMemo.imageUrls('keep');
    seedMemo.imageUrls('evict');
    await seedMemo.persist();

    const extract = jest.fn((markdown: string): string[] => [
      `new:${markdown}`,
    ]);
    const options: Parameters<typeof createImageUrlMemo>[0] & {
      maxEntries: number;
    } = { extract, store, maxEntries: 2 };
    const memo = createImageUrlMemo(options);
    await memo.hydrate();
    memo.imageUrls('old');
    memo.imageUrls('new');
    await memo.persist();

    expect(store.saves.at(-1)).toBeDefined();
    expect(Object.keys(store.saves.at(-1) ?? {})).toHaveLength(2);

    const reloadedExtract = jest.fn((markdown: string): string[] => [
      `reloaded:${markdown}`,
    ]);
    const reloadedOptions: Parameters<typeof createImageUrlMemo>[0] & {
      maxEntries: number;
    } = {
      extract: reloadedExtract,
      store,
      maxEntries: 2,
    };
    const reloaded = createImageUrlMemo(reloadedOptions);
    await reloaded.hydrate();
    expect(reloaded.imageUrls('old')).toEqual(['url:old']);
    expect(reloaded.imageUrls('new')).toEqual(['new:new']);
    reloaded.imageUrls('keep');
    expect(reloadedExtract).toHaveBeenCalledTimes(1);
  });
});
