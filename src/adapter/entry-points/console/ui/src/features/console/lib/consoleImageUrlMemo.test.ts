import {
  createCacheImageUrlMemoStore,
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

type StoredResponse = { body: string; json: () => Promise<unknown> };

const createCacheApi = (): {
  cache: {
    match: (key: string) => Promise<StoredResponse | undefined>;
    put: (key: string, response: StoredResponse) => Promise<void>;
    delete: (key: string) => Promise<boolean>;
    keys: () => Promise<string[]>;
  };
  responses: Map<string, StoredResponse>;
  puts: string[];
  deletes: string[];
} => {
  const responses = new Map<string, StoredResponse>();
  const puts: string[] = [];
  const deletes: string[] = [];
  const cache = {
    match: async (key: string): Promise<StoredResponse | undefined> =>
      responses.get(key),
    put: async (key: string, response: StoredResponse): Promise<void> => {
      puts.push(key);
      responses.set(key, response);
    },
    delete: async (key: string): Promise<boolean> => {
      deletes.push(key);
      return responses.delete(key);
    },
    keys: async (): Promise<string[]> => [...responses.keys()],
  };
  return { cache, responses, puts, deletes };
};

const installCacheApi = (cache: ReturnType<typeof createCacheApi>['cache']) => {
  const previousCaches = globalThis.caches;
  const previousResponse = globalThis.Response;
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: async () => cache },
  });
  Object.defineProperty(globalThis, 'Response', {
    configurable: true,
    value: class {
      readonly body: string;

      constructor(body: string) {
        this.body = body;
      }

      async json(): Promise<unknown> {
        return JSON.parse(this.body) as unknown;
      }
    },
  });
  return () => {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: previousCaches,
    });
    Object.defineProperty(globalThis, 'Response', {
      configurable: true,
      value: previousResponse,
    });
  };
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
    expect(Object.keys(store.saves[0])).toEqual(
      expect.arrayContaining(['same body', 'different body']),
    );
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

  it('keeps colliding Markdown bodies separate before and after persistence', async () => {
    const firstMarkdown = '![first](https://example.test/Ab)';
    const secondMarkdown = '![second](https://example.test/BA)';
    const store = createMemoryStore();
    const extract = jest.fn((markdown: string): string[] => [
      `url:${markdown.slice(-3, -1)}`,
    ]);
    const memo = createImageUrlMemo({
      extract,
      store,
    });

    expect(memo.imageUrls(firstMarkdown)).toEqual(['url:Ab']);
    expect(memo.imageUrls(secondMarkdown)).toEqual(['url:BA']);
    await memo.persist();

    const reloadedExtract = jest.fn((markdown: string): string[] => [
      `reloaded:${markdown}`,
    ]);
    const reloaded = createImageUrlMemo({
      extract: reloadedExtract,
      store,
    });
    await reloaded.hydrate();

    expect(reloaded.imageUrls(firstMarkdown)).toEqual(['url:Ab']);
    expect(reloaded.imageUrls(secondMarkdown)).toEqual(['url:BA']);
    expect(reloadedExtract).not.toHaveBeenCalled();
    expect(store.saves[0]).toEqual({
      [firstMarkdown]: ['url:Ab'],
      [secondMarkdown]: ['url:BA'],
    });
  });

  it('yields repeatedly while hydrating many entries with a fake clock', async () => {
    let currentTime = 0;
    let yieldCount = 0;
    const store = createMemoryStore(
      Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [
          `markdown-${index}`,
          [`url-${index}`],
        ]),
      ),
    );
    const memo = createImageUrlMemo({
      extract: () => [],
      store,
      now: () => {
        currentTime += 17;
        return currentTime;
      },
      yieldToMainThread: async () => {
        yieldCount += 1;
      },
    });

    await memo.hydrate();

    expect(yieldCount).toBeGreaterThan(1);
  });

  it('yields while persist prepares entries and retains entries added during preparation', async () => {
    let currentTime = 0;
    let yieldCount = 0;
    let memo: ReturnType<typeof createImageUrlMemo>;
    const store = createMemoryStore();
    memo = createImageUrlMemo({
      extract: (markdown) => [`url:${markdown}`],
      store,
      now: () => {
        currentTime += 17;
        return currentTime;
      },
      yieldToMainThread: async () => {
        yieldCount += 1;
        if (yieldCount === 1) memo.imageUrls('added during persist');
      },
    });
    memo.imageUrls('initial');

    await memo.persist();

    expect(yieldCount).toBeGreaterThan(0);
    expect(store.saves.at(-1)).toEqual({
      initial: ['url:initial'],
      'added during persist': ['url:added during persist'],
    });
  });

  it('waits for hydrate before saving the complete entry set', async () => {
    let releaseLoad: ((entries: ImageUrlMemoEntries) => void) | undefined;
    const store = createMemoryStore();
    store.load = () =>
      new Promise<ImageUrlMemoEntries>((resolve) => {
        releaseLoad = resolve;
      });
    const memo = createImageUrlMemo({
      extract: (markdown) => [`url:${markdown}`],
      store,
    });

    const hydration = memo.hydrate();
    memo.imageUrls('added before hydrate completes');
    const persistence = memo.persist();
    await Promise.resolve();
    const savesBeforeHydrateRelease = store.saves.length;

    releaseLoad?.({ stored: ['url:stored'] });
    await Promise.all([hydration, persistence]);

    expect(savesBeforeHydrateRelease).toBe(0);
    expect(store.saves.at(-1)).toEqual({
      stored: ['url:stored'],
      'added before hydrate completes': ['url:added before hydrate completes'],
    });
  });

  it('yields with default store options during hydration and shard preparation', async () => {
    const { cache, responses } = createCacheApi();
    const restoreCacheApi = installCacheApi(cache);
    let currentTime = 0;
    const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => {
      currentTime += 17;
      return currentTime;
    });
    const globalScope = globalThis as typeof globalThis & {
      scheduler?: { yield?: () => Promise<void> };
    };
    const previousScheduler = globalScope.scheduler;
    let yieldCount = 0;
    Object.defineProperty(globalScope, 'scheduler', {
      configurable: true,
      value: {
        yield: async () => {
          yieldCount += 1;
        },
      },
    });
    try {
      const entries = Object.fromEntries(
        Array.from({ length: 20 }, (_, index) => [
          `content-${index}-${'x'.repeat(index % 17)}`,
          [`url-${index}`],
        ]),
      );
      const seedStore = createCacheImageUrlMemoStore({
        yieldToMainThread: async () => {},
        now: () => 0,
      });
      await seedStore.save(entries);

      const store = createCacheImageUrlMemoStore();
      await store.load();
      const beforeDefaultStoreSave = yieldCount;
      await store.save(entries);
      const defaultStoreYields = yieldCount - beforeDefaultStoreSave;

      const memo = createImageUrlMemo({
        extract: (markdown) => [`url:${markdown}`],
        store,
      });
      const beforeHydrate = yieldCount;
      await memo.hydrate();
      const hydrateYields = yieldCount - beforeHydrate;

      const beforePersist = yieldCount;
      for (let index = 0; index < 10; index += 1) {
        memo.imageUrls(`new-content-${index}`);
      }
      await memo.persist();
      const persistYields = yieldCount - beforePersist;

      expect(defaultStoreYields).toBeGreaterThan(1);
      expect(hydrateYields).toBeGreaterThan(1);
      expect(persistYields).toBeGreaterThan(1);
      expect(responses.size).toBeGreaterThan(1);
    } finally {
      Object.defineProperty(globalScope, 'scheduler', {
        configurable: true,
        value: previousScheduler,
      });
      nowSpy.mockRestore();
      restoreCacheApi();
    }
  });

  it('spreads five thousand extracted content signatures across cache shards', async () => {
    const { cache, responses } = createCacheApi();
    const restoreCacheApi = installCacheApi(cache);
    try {
      let currentTime = 0;
      let yieldCount = 0;
      const store = createCacheImageUrlMemoStore({
        now: () => {
          currentTime += 17;
          return currentTime;
        },
        yieldToMainThread: async () => {
          yieldCount += 1;
        },
      });
      const memo = createImageUrlMemo({
        extract: (markdown) => [`url:${markdown}`],
        store,
      });

      for (let index = 0; index < 5000; index += 1) {
        memo.imageUrls(`content-${index}-${'x'.repeat(index % 17)}`);
      }
      await memo.persist();

      const shardSizes = [...responses.values()].map(
        (response) => Object.keys(JSON.parse(response.body) as object).length,
      );
      expect(shardSizes.length).toBeGreaterThan(1);
      expect(Math.max(...shardSizes)).toBeLessThanOrEqual(200);
      expect(yieldCount).toBeGreaterThan(1);
    } finally {
      restoreCacheApi();
    }
  });

  it('yields to a queued task while the default cache store saves shards', async () => {
    const { cache } = createCacheApi();
    const restoreCacheApi = installCacheApi(cache);
    try {
      const store = createCacheImageUrlMemoStore();
      const seedStore = createMemoryStore();
      const seedMemo = createImageUrlMemo({
        extract: (markdown) => [`url:${markdown}`],
        store: seedStore,
      });
      for (let index = 0; index < 5000; index += 1) {
        seedMemo.imageUrls(`content-${index}-${'x'.repeat(index % 17)}`);
      }
      const entries = await seedStore.load();
      let saveResolved = false;
      let ranBeforeSaveResolved = false;
      setTimeout(() => {
        ranBeforeSaveResolved = !saveResolved;
      }, 0);

      const save = store.save(entries);
      await save;
      saveResolved = true;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(ranBeforeSaveResolved).toBe(true);
    } finally {
      restoreCacheApi();
    }
  });

  it('yields repeatedly while saving one large changed shard and reloads it exactly', async () => {
    const { cache, responses } = createCacheApi();
    const restoreCacheApi = installCacheApi(cache);
    const globalScope = globalThis as typeof globalThis & {
      scheduler?: { yield?: () => Promise<void> };
    };
    const previousScheduler = globalScope.scheduler;
    let yieldCount = 0;
    let nowCalls = 0;
    let noYieldCallLimit = Number.MAX_SAFE_INTEGER;
    const nowSpy = jest
      .spyOn(performance, 'now')
      .mockImplementation(() => (nowCalls++ < noYieldCallLimit ? 0 : 17));
    Object.defineProperty(globalScope, 'scheduler', {
      configurable: true,
      value: {
        yield: async () => {
          yieldCount += 1;
        },
      },
    });
    try {
      const entries: ImageUrlMemoEntries = {};
      const largeMarkdownBody = 'x'.repeat(16_000);
      const shardOf = (value: string): number => {
        let hash = 5381 ^ value.length;
        const sampleCount = Math.min(8, value.length);
        for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
          const characterIndex = Math.floor(
            (sampleIndex * (value.length - 1)) / Math.max(sampleCount - 1, 1),
          );
          hash = ((hash << 5) + hash + value.charCodeAt(characterIndex)) >>> 0;
        }
        return hash % 64;
      };
      const markdownsByShard = new Map<number, string[]>();
      let selectedMarkdowns: string[] | undefined;
      for (let index = 0; index < 100_000; index += 1) {
        const markdown = `![image-${index}](https://example.test/${index})\n${largeMarkdownBody}`;
        const shard = shardOf(markdown);
        const shardMarkdowns = markdownsByShard.get(shard) ?? [];
        shardMarkdowns.push(markdown);
        markdownsByShard.set(shard, shardMarkdowns);
        if (shardMarkdowns.length >= 64) {
          selectedMarkdowns = shardMarkdowns.slice(0, 64);
          break;
        }
      }
      if (selectedMarkdowns === undefined) {
        throw new Error('Could not find a shard with enough large entries');
      }
      selectedMarkdowns.forEach((markdown, index) => {
        entries[markdown] = [`https://example.test/image-${index}`];
      });
      noYieldCallLimit = Object.keys(entries).length + 67;

      const firstEntry = Object.entries(entries)[0];
      if (firstEntry === undefined)
        throw new Error('Entries should not be empty');
      const [firstMarkdown, firstUrls] = firstEntry;
      const originalStringify = JSON.stringify.bind(JSON);
      const oneEntryLength = originalStringify({
        [firstMarkdown]: firstUrls,
      }).length;
      const stringifyLengths: number[] = [];
      const stringifyYieldCounts: number[] = [];
      const stringifySpy = jest
        .spyOn(JSON, 'stringify')
        .mockImplementation((value, replacer, space) => {
          const result = originalStringify(value, replacer, space);
          stringifyLengths.push(result.length);
          stringifyYieldCounts.push(yieldCount);
          return result;
        });
      const store = createCacheImageUrlMemoStore();
      try {
        await store.save(entries);
      } finally {
        stringifySpy.mockRestore();
      }

      expect(responses.size).toBe(1);
      expect(stringifyLengths.length).toBeGreaterThan(1);
      expect(
        stringifyLengths.every((length) => length <= oneEntryLength * 2),
      ).toBe(true);
      expect(
        stringifyYieldCounts
          .slice(1)
          .every((count, index) => count > stringifyYieldCounts[index]),
      ).toBe(true);

      const reloadedStore = createCacheImageUrlMemoStore();
      await expect(reloadedStore.load()).resolves.toEqual(entries);
    } finally {
      Object.defineProperty(globalScope, 'scheduler', {
        configurable: true,
        value: previousScheduler,
      });
      nowSpy.mockRestore();
      restoreCacheApi();
    }
  });

  it('stores changed cache shards, yields between writes, removes deleted shards, and reloads them', async () => {
    const { cache, responses, puts, deletes } = createCacheApi();
    const restoreCacheApi = installCacheApi(cache);
    try {
      const yields: number[] = [];
      const store = createCacheImageUrlMemoStore({
        yieldToMainThread: async () => {
          yields.push(responses.size);
        },
      });
      const seedStore = createMemoryStore();
      const seedMemo = createImageUrlMemo({
        extract: (markdown) => [`url:${markdown}`],
        store: seedStore,
      });
      for (let index = 0; index < 256; index += 1) {
        seedMemo.imageUrls(`content-${index}`);
      }
      await seedMemo.persist();
      const entries = await seedStore.load();

      await store.save(entries);
      const initialKeys = await cache.keys();
      expect(initialKeys.length).toBeGreaterThan(1);
      expect(initialKeys.length).toBeLessThanOrEqual(64);
      expect(yields.length).toBe(initialKeys.length - 1);
      const initialPutCount = puts.length;
      expect(
        [...responses.values()].reduce(
          (total, response) =>
            total + Object.keys(JSON.parse(response.body) as object).length,
          0,
        ),
      ).toBe(Object.keys(entries).length);

      const changedEntries = { ...entries };
      const removedKey = Object.keys(changedEntries)[0];
      delete changedEntries[removedKey];
      const newEntryStore = createMemoryStore();
      const newEntryMemo = createImageUrlMemo({
        extract: (markdown) => [`url:${markdown}`],
        store: newEntryStore,
      });
      newEntryMemo.imageUrls('new:content');
      Object.assign(changedEntries, await newEntryStore.load());
      const writeCountBeforeChange = responses.size;
      yields.length = 0;
      await store.save(changedEntries);

      expect(puts.length - initialPutCount).toBeLessThan(initialKeys.length);
      expect(responses.size).toBe(writeCountBeforeChange);
      expect(yields.length).toBeLessThanOrEqual(1);
      expect(await store.load()).toEqual(changedEntries);

      const reloadedExtract = jest.fn((_markdown: string): string[] => [
        'reloaded',
      ]);
      const reloadedMemo = createImageUrlMemo({
        extract: reloadedExtract,
        store: createCacheImageUrlMemoStore(),
      });
      await reloadedMemo.hydrate();
      expect(reloadedMemo.imageUrls('content-1')).toEqual(['url:content-1']);
      expect(reloadedExtract).not.toHaveBeenCalled();

      await store.save({});
      expect(await cache.keys()).toHaveLength(0);
      expect(deletes).toHaveLength(initialKeys.length);
    } finally {
      restoreCacheApi();
    }
  });
});
