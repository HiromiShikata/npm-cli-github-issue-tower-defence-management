export const GITHUB_LOOKUP_MAX_CONCURRENT_REQUESTS = 16;

export const createLookupSlots = (
  maximumInFlight: number,
): (<Value>(task: () => Promise<Value>) => Promise<Value>) => {
  let available = maximumInFlight;
  const waiting: Array<() => void> = [];
  return async <Value>(task: () => Promise<Value>): Promise<Value> => {
    if (available > 0) available -= 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next !== undefined) next();
      else available += 1;
    }
  };
};

const runInSharedLookupSlot = createLookupSlots(
  GITHUB_LOOKUP_MAX_CONCURRENT_REQUESTS,
);

export type SettledLookup<Value> =
  { ok: true; value: Value } | { ok: false; error: unknown };

export const valueOfSettledLookup = <Value>(
  lookup: SettledLookup<Value>,
): Value => {
  if (!lookup.ok) throw lookup.error;
  return lookup.value;
};

export const runWithConcurrencyLimit = async <Item, Value>(
  items: readonly Item[],
  limit: number,
  task: (item: Item) => Promise<Value>,
  options: { stopLaunchingOnFailure: boolean },
): Promise<(SettledLookup<Value> | undefined)[]> => {
  const results: (SettledLookup<Value> | undefined)[] = items.map(
    () => undefined,
  );
  let nextIndex = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (
      nextIndex < items.length &&
      !(options.stopLaunchingOnFailure && failed)
    ) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = {
          ok: true,
          value: await runInSharedLookupSlot(() => task(items[index])),
        };
      } catch (error) {
        results[index] = { ok: false, error };
        failed = true;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
};
