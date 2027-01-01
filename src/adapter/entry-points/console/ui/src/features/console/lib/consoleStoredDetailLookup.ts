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
  rescan?: Promise<ConsoleStoredPayloadIndex>;
};

const payloadLookupStates = new WeakMap<
  IDBFactory,
  ConsoleStoredPayloadLookupState
>();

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
  const state = payloadLookupStates.get(factory) ?? {};
  payloadLookupStates.set(factory, state);
  const indexWasAlreadyBuilt = state.index !== undefined;
  let index = state.index ?? (await scanStoredPayloadIndex(factory, state));
  let details = await readStoredDetailsByKeys(
    factory,
    index.get(payloadKey) ?? [],
  );
  if (
    indexWasAlreadyBuilt &&
    (!index.has(payloadKey) ||
      details.every((record) => {
        const payloads = (record.detail as { payloads?: unknown }).payloads;
        return (
          payloads === null ||
          typeof payloads !== 'object' ||
          !Object.prototype.hasOwnProperty.call(payloads, payloadKey)
        );
      }))
  ) {
    if (state.rescan === undefined) {
      state.scan = undefined;
      state.rescan = scanStoredPayloadIndex(factory, state);
      void state.rescan.then(
        () => {
          queueMicrotask(() => {
            state.rescan = undefined;
          });
        },
        () => {
          state.rescan = undefined;
        },
      );
    }
    index = await state.rescan;
    details = await readStoredDetailsByKeys(
      factory,
      index.get(payloadKey) ?? [],
    );
  }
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
