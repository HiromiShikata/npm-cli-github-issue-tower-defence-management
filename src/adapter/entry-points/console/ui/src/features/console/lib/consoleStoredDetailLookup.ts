import { openConsoleSyncDatabase } from './consoleSyncDatabase';

export type ConsoleStoredDetail = {
  pjcode: string;
  projectItemId: string;
  revision: number;
  detail: object;
};

type ConsoleStoredDetailKey = [string, string];

type ConsoleStoredPayloadIndex = Map<string, ConsoleStoredDetailKey[]>;

type ConsoleStoredPayloadLookupState = {
  index?: ConsoleStoredPayloadIndex;
  scan?: Promise<ConsoleStoredPayloadIndex>;
};

const payloadLookupStates = new WeakMap<
  IDBFactory,
  ConsoleStoredPayloadLookupState
>();

const storedPayloadLookupState = (
  factory: IDBFactory,
): ConsoleStoredPayloadLookupState => {
  const state = payloadLookupStates.get(factory) ?? {};
  payloadLookupStates.set(factory, state);
  return state;
};

const payloadKeysOfDetail = (detail: object): string[] => {
  const payloads = (detail as { payloads?: unknown }).payloads;
  return payloads !== null && typeof payloads === 'object'
    ? Object.keys(payloads)
    : [];
};

const removeStoredDetailFromPayloadIndex = (
  index: ConsoleStoredPayloadIndex,
  key: ConsoleStoredDetailKey,
): void => {
  for (const [payloadKey, recordKeys] of index) {
    const remaining = recordKeys.filter(
      ([pjcode, projectItemId]) =>
        pjcode !== key[0] || projectItemId !== key[1],
    );
    if (remaining.length === 0) index.delete(payloadKey);
    else index.set(payloadKey, remaining);
  }
};

export const notifyStoredConsoleDetailWrites = (
  details: ConsoleStoredDetail[],
  factory: IDBFactory = globalThis.indexedDB,
): void => {
  const state = payloadLookupStates.get(factory);
  if (state?.index === undefined) return;
  for (const record of details) {
    const key: ConsoleStoredDetailKey = [record.pjcode, record.projectItemId];
    removeStoredDetailFromPayloadIndex(state.index, key);
    for (const payloadKey of payloadKeysOfDetail(record.detail)) {
      const recordKeys = state.index.get(payloadKey) ?? [];
      recordKeys.push(key);
      state.index.set(payloadKey, recordKeys);
    }
  }
};

export const notifyStoredConsoleDetailDeletes = (
  pjcode?: string,
  projectItemIds?: string[],
  factory: IDBFactory = globalThis.indexedDB,
): void => {
  const state = payloadLookupStates.get(factory);
  if (state === undefined) return;
  if (state.index === undefined) return;
  if (pjcode === undefined) {
    state.index.clear();
    return;
  }
  const deletedItemIds =
    projectItemIds === undefined ? undefined : new Set(projectItemIds);
  for (const [payloadKey, recordKeys] of state.index) {
    const remaining = recordKeys.filter(
      ([recordPjcode, projectItemId]) =>
        recordPjcode !== pjcode ||
        (deletedItemIds !== undefined && !deletedItemIds.has(projectItemId)),
    );
    if (remaining.length === 0) state.index.delete(payloadKey);
    else state.index.set(payloadKey, remaining);
  }
};

const readStoredDetails = (
  factory: IDBFactory,
): Promise<ConsoleStoredDetail[]> =>
  new Promise((resolve, reject) => {
    void openConsoleSyncDatabase(factory).then((database) => {
      try {
        const request = database
          .transaction('projectDetails', 'readonly')
          .objectStore('projectDetails')
          .getAll();
        request.onsuccess = () =>
          resolve(request.result as ConsoleStoredDetail[]);
        request.onerror = () => reject(request.error);
      } catch (error: unknown) {
        reject(error);
      }
    }, reject);
  });

const scanStoredPayloadIndex = (
  factory: IDBFactory,
  state: ConsoleStoredPayloadLookupState,
): Promise<ConsoleStoredPayloadIndex> => {
  if (state.scan !== undefined) return state.scan;
  const scan = readStoredDetails(factory).then((details) => {
    const index: ConsoleStoredPayloadIndex = new Map();
    for (const record of details) {
      const payloads = (record.detail as { payloads?: unknown }).payloads;
      if (payloads === null || typeof payloads !== 'object') continue;
      for (const payloadKey of Object.keys(payloads)) {
        const recordKeys = index.get(payloadKey) ?? [];
        recordKeys.push([record.pjcode, record.projectItemId]);
        index.set(payloadKey, recordKeys);
      }
    }
    state.index = index;
    return index;
  });
  state.scan = scan;
  void scan.catch(() => {
    if (state.scan === scan) state.scan = undefined;
  });
  return scan;
};

const readStoredDetailsByKeys = (
  factory: IDBFactory,
  keys: ConsoleStoredDetailKey[],
): Promise<ConsoleStoredDetail[]> =>
  new Promise((resolve, reject) => {
    void openConsoleSyncDatabase(factory).then((database) => {
      const transaction = database.transaction('projectDetails', 'readonly');
      const store = transaction.objectStore('projectDetails');
      const details: ConsoleStoredDetail[] = [];
      let completed = 0;
      if (keys.length === 0) {
        resolve(details);
        return;
      }
      for (const key of keys) {
        const request = store.get(key);
        request.onsuccess = () => {
          if (request.result !== undefined)
            details.push(request.result as ConsoleStoredDetail);
          completed += 1;
          if (completed === keys.length) resolve(details);
        };
        request.onerror = () => reject(request.error);
      }
    }, reject);
  });

export const readStoredConsoleDetail = (
  pjcode: string,
  projectItemId: string,
): Promise<ConsoleStoredDetail | null> =>
  new Promise((resolve, reject) => {
    void openConsoleSyncDatabase().then((database) => {
      const request = database
        .transaction('projectDetails', 'readonly')
        .objectStore('projectDetails')
        .get([pjcode, projectItemId]);
      request.onsuccess = () =>
        resolve((request.result as ConsoleStoredDetail | undefined) ?? null);
      request.onerror = () => reject(request.error);
    }, reject);
  });

export const readStoredConsolePayload = async (
  payloadKey: string,
): Promise<{ payload: unknown; asOf: number | null } | undefined> => {
  const factory = globalThis.indexedDB;
  const state = storedPayloadLookupState(factory);
  const index = state.index ?? (await scanStoredPayloadIndex(factory, state));
  const details = await readStoredDetailsByKeys(
    factory,
    index.get(payloadKey) ?? [],
  );
  let selected: { payload: unknown; asOf: number | null } | undefined;
  for (const record of details) {
    const detail = record.detail as {
      payloads?: unknown;
      sourceUpdatedAt?: unknown;
    };
    if (detail.payloads === null || typeof detail.payloads !== 'object')
      continue;
    const payload = (detail.payloads as Record<string, unknown>)[payloadKey];
    if (payload === undefined) continue;
    const parsedAsOf =
      typeof detail.sourceUpdatedAt === 'string'
        ? Date.parse(detail.sourceUpdatedAt)
        : NaN;
    const asOf = Number.isFinite(parsedAsOf) ? parsedAsOf : null;
    if (
      selected === undefined ||
      (asOf !== null && (selected.asOf === null || asOf > selected.asOf))
    ) {
      selected = { payload, asOf };
    }
  }
  return selected;
};
