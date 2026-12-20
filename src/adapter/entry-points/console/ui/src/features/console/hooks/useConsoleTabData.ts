import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConsoleNetworkError,
  fetchResponseOrNetworkError,
  runWithNetworkTimeout,
} from '../lib/consoleApi';
import {
  backfillConsoleDetails,
  type ConsoleDetailPage,
} from '../lib/consoleDetailSync';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import { enqueueConsoleItemDetailPrefetch } from '../lib/consoleItemDetailPrefetch';
import {
  readConsoleLastRefreshAt,
  writeConsoleLastRefreshAt,
} from '../lib/consoleLastRefresh';
import { createConsoleListScheduler } from '../lib/consoleListSync';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from '../lib/consoleRequestPriorityGate';
import { openConsoleSyncDatabase } from '../lib/consoleSyncDatabase';
import {
  CONSOLE_LIST_READ_TIMEOUT_MS,
  CONSOLE_TAB_REFRESH_INTERVAL_MS,
} from '../lib/consoleTimings';
import type { ConsoleCreateTaskDialogSnapshot } from '../logic/createTaskProject';
import type {
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleStoryColorSource,
  ConsoleStoryEntry,
  ConsoleTabName,
} from '../logic/types';
import { CONSOLE_TABS } from '../logic/types';
import { startLoadWithNetworkRetry } from './networkRetryingLoad';

const isSameJsonValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export type ConsoleTabSnapshot = {
  items: ConsoleListItem[];
  generatedAt: string;
  statusOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  storyOptions: ConsoleFieldOption[];
  storyColors: ConsoleStoryColorSource;
  stories: ConsoleStoryEntry[];
  defaultNameWithOwner: string | null;
  fromCache: boolean;
  storyOrder: string[];
  timerEndsAt: string | null;
  timerTotalSeconds: number | null;
};

export type ConsoleTabDataState = {
  snapshots: Record<ConsoleTabName, ConsoleTabSnapshot | null>;
  snapshotsByProject: Record<
    string,
    Record<ConsoleTabName, ConsoleTabSnapshot | null>
  >;
  isLoading: boolean;
  settledTabs: Record<ConsoleTabName, boolean>;
  isAllTabsSettled: boolean;
  error: string | null;
  lastRefreshedAt: number | null;
  refreshSingleTab: (tabName: ConsoleTabName) => Promise<void>;
};

export type ConsoleTabDataVisibleState = {
  pjcode: string | null;
  snapshots: Record<ConsoleTabName, ConsoleTabSnapshot | null>;
};

export const isConsoleActiveTabLoading = (
  isActiveTabSettled: boolean,
  activeSnapshot: ConsoleTabSnapshot | null,
): boolean => activeSnapshot === null && !isActiveTabSettled;

type FetchSnapshotsResult = {
  snapshots: Record<ConsoleTabName, ConsoleTabSnapshot | null>;
  firstError: Error | null;
  networkFailed: boolean;
  revision?: number;
  tabs?: Record<string, unknown>;
};

class ListNetworkFailure extends ConsoleNetworkError {
  readonly result: FetchSnapshotsResult;

  constructor(result: FetchSnapshotsResult) {
    super(result.firstError?.message ?? 'Failed to load list');
    this.result = result;
  }
}

export const applyTabSnapshotToVisibleState = (
  state: ConsoleTabDataVisibleState,
  pjcode: string,
  tabName: ConsoleTabName,
  snapshot: ConsoleTabSnapshot,
): ConsoleTabDataVisibleState =>
  state.pjcode !== pjcode
    ? state
    : { pjcode, snapshots: { ...state.snapshots, [tabName]: snapshot } };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const parseStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];

const parseItemsArray = (value: unknown): ConsoleListItem[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord).map(
    (item) =>
      ({
        ...item,
        relatedOpenPullRequestUrls: parseStringArray(
          item.relatedOpenPullRequestUrls,
        ),
      }) as unknown as ConsoleListItem,
  );
};

const parseItems = (payload: unknown): ConsoleListItem[] => {
  if (!isRecord(payload) || !Array.isArray(payload.items)) {
    return [];
  }
  return parseItemsArray(payload.items);
};

const parseOptions = (value: unknown): ConsoleFieldOption[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord) as unknown as ConsoleFieldOption[];
};

const parseStoryEntries = (value: unknown): ConsoleStoryEntry[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord).map(
    (entry) =>
      ({
        ...entry,
        items: parseItemsArray(entry.items),
      }) as unknown as ConsoleStoryEntry,
  );
};

const parseSnapshotData = (
  payload: unknown,
): Omit<ConsoleTabSnapshot, 'fromCache'> => ({
  items: parseItems(payload),
  generatedAt:
    isRecord(payload) && typeof payload.generatedAt === 'string'
      ? payload.generatedAt
      : '',
  statusOptions: isRecord(payload) ? parseOptions(payload.statusOptions) : [],
  agentOptions: isRecord(payload) ? parseOptions(payload.agentOptions) : [],
  storyOptions: isRecord(payload) ? parseOptions(payload.storyOptions) : [],
  storyColors:
    isRecord(payload) && isRecord(payload.storyColors)
      ? (payload.storyColors as ConsoleStoryColorSource)
      : {},
  stories: isRecord(payload) ? parseStoryEntries(payload.stories) : [],
  defaultNameWithOwner:
    isRecord(payload) && typeof payload.defaultNameWithOwner === 'string'
      ? payload.defaultNameWithOwner
      : null,
  storyOrder: isRecord(payload) ? parseStringArray(payload.storyOrder) : [],
  timerEndsAt:
    isRecord(payload) && typeof payload.timerEndsAt === 'string'
      ? payload.timerEndsAt
      : null,
  timerTotalSeconds:
    isRecord(payload) &&
    typeof payload.timerTotalSeconds === 'number' &&
    payload.timerTotalSeconds > 0
      ? payload.timerTotalSeconds
      : null,
});

const emptySettledTabs = (
  settled: boolean,
): Record<ConsoleTabName, boolean> => {
  const result = {} as Record<ConsoleTabName, boolean>;
  for (const tab of CONSOLE_TABS) {
    result[tab.name] = settled;
  }
  return result;
};

const emptySnapshots = (): Record<
  ConsoleTabName,
  ConsoleTabSnapshot | null
> => {
  const result = {} as Record<ConsoleTabName, ConsoleTabSnapshot | null>;
  for (const tab of CONSOLE_TABS) {
    result[tab.name] = null;
  }
  return result;
};

const buildListUrl = (pjcode: string, tab: ConsoleTabName): string =>
  `/projects/${pjcode}/${tab}/list.json`;

let inMemoryDeviceSessionId: string | null = null;

const getDeviceSessionId = (): string => {
  const key = 'console-device-session-id';
  if (typeof localStorage === 'undefined') {
    inMemoryDeviceSessionId ??= `${Date.now()}-${Math.random()}`;
    return inMemoryDeviceSessionId;
  }
  const existing = localStorage.getItem(key);
  if (existing !== null) return existing;
  const created = `${Date.now()}-${Math.random()}`;
  localStorage.setItem(key, created);
  return created;
};

export { CONSOLE_TAB_REFRESH_INTERVAL_MS };

const persistListSnapshot = (
  pjcode: string,
  tab: ConsoleTabName,
  payload: unknown,
): void => {
  const sessionId = getDeviceSessionId();
  try {
    if ('caches' in globalThis) {
      void globalThis.caches
        .open('console-list-v1')
        .then((cache) =>
          cache.put(
            buildListUrl(pjcode, tab),
            new Response(JSON.stringify(payload), {
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
        )
        .catch((error: unknown) =>
          console.warn('Failed to persist tab snapshot to cache:', error),
        );
    }
  } catch (error: unknown) {
    console.warn('Failed to access cache storage:', error);
  }
  if (!isRecord(payload) || !Array.isArray(payload.items)) return;
  void openConsoleSyncDatabase()
    .then((database) => {
      const transaction = database.transaction('lists', 'readwrite');
      const store = transaction.objectStore('lists');
      const currentRequest = store.getAll();
      currentRequest.onsuccess = () => {
        for (const entry of currentRequest.result as Array<{
          pjcode: string;
          tab: string;
          itemId: string;
        }>) {
          if (entry.pjcode === pjcode && entry.tab === tab) {
            store.delete([pjcode, tab, entry.itemId]);
          }
        }
        for (const item of payload.items as unknown[]) {
          if (!isRecord(item)) continue;
          const itemId =
            typeof item.itemId === 'string'
              ? item.itemId
              : typeof item.projectItemId === 'string'
                ? item.projectItemId
                : null;
          if (itemId !== null)
            store.put({
              pjcode,
              tab,
              itemId,
              projectItemId: itemId,
              row: item,
              payload,
              sessionId,
            });
        }
      };
      transaction.oncomplete = () => database.close();
      transaction.onerror = () => database.close();
    })
    .catch((error: unknown) =>
      console.error('Failed to persist tab snapshot', error),
    );
};

const loadListSnapshotFromCache = async (
  pjcode: string,
  tab: ConsoleTabName,
  allowDeviceStore = true,
): Promise<ConsoleTabSnapshot | null> => {
  if ('caches' in globalThis) {
    try {
      const cache = await globalThis.caches.open('console-list-v1');
      const cached = await cache.match(buildListUrl(pjcode, tab));
      if (cached !== undefined) {
        const payload: unknown = await cached.json();
        return { ...parseSnapshotData(payload), fromCache: true };
      }
      if (!allowDeviceStore) return null;
    } catch (error: unknown) {
      console.warn('Failed to read cache storage:', error);
    }
  }
  if (!('caches' in globalThis) && !allowDeviceStore) return null;
  const database = await openConsoleSyncDatabase();
  const sessionId = getDeviceSessionId();
  return new Promise((resolve, reject) => {
    const request = database.transaction('lists').objectStore('lists').getAll();
    request.onsuccess = () => {
      database.close();
      const entries = (
        request.result as Array<{
          pjcode: string;
          tab: string;
          row: unknown;
          payload?: unknown;
          sessionId?: string;
        }>
      )
        .filter((entry) => entry.pjcode === pjcode && entry.tab === tab)
        .filter(
          (entry) =>
            entry.sessionId === undefined || entry.sessionId === sessionId,
        );
      const payload = entries[0]?.payload;
      const items = entries.map((entry) => entry.row);
      resolve(
        items.length === 0
          ? null
          : {
              ...parseSnapshotData(
                isRecord(payload) ? { ...payload, items } : { items },
              ),
              fromCache: true,
            },
      );
    };
    request.onerror = () => {
      database.close();
      reject(request.error);
    };
  });
};

const loadAllSnapshotsFromCache = async (
  pjcode: string,
): Promise<Record<ConsoleTabName, ConsoleTabSnapshot | null>> => {
  if (!('caches' in globalThis)) {
    const database = await openConsoleSyncDatabase();
    return new Promise((resolve, reject) => {
      const request = database
        .transaction('lists')
        .objectStore('lists')
        .getAll();
      request.onsuccess = () => {
        database.close();
        const sessionId = getDeviceSessionId();
        const snapshots = emptySnapshots();
        for (const tab of CONSOLE_TABS) {
          const entries = (
            request.result as Array<{
              pjcode: string;
              tab: string;
              row: unknown;
              payload?: unknown;
              sessionId?: string;
            }>
          ).filter(
            (entry) =>
              entry.pjcode === pjcode &&
              entry.tab === tab.name &&
              (entry.sessionId === undefined || entry.sessionId === sessionId),
          );
          if (entries.length > 0) {
            const items = entries.map((entry) => entry.row);
            const payload = entries[0]?.payload;
            snapshots[tab.name] = {
              ...parseSnapshotData(
                isRecord(payload) ? { ...payload, items } : { items },
              ),
              fromCache: true,
            };
          }
        }
        resolve(snapshots);
      };
      request.onerror = () => {
        database.close();
        reject(request.error);
      };
    });
  }
  const results = await Promise.all(
    CONSOLE_TABS.map(async (tab) => ({
      tabName: tab.name,
      snapshot: await loadListSnapshotFromCache(pjcode, tab.name),
    })),
  );
  const cached = emptySnapshots();
  for (const { tabName, snapshot } of results) {
    cached[tabName] = snapshot;
  }
  return cached;
};

type SingleSnapshotResult = {
  snapshot: ConsoleTabSnapshot | null;
  error: Error | null;
  networkFailed: boolean;
};

const readListPayload = (url: string): Promise<unknown> =>
  runWithNetworkTimeout(async (signal) => {
    const response = await fetchResponseOrNetworkError(url, signal);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.json();
  }, CONSOLE_LIST_READ_TIMEOUT_MS);

export const fetchConsoleProjectCreateOptions = async (
  pjcode: string,
): Promise<ConsoleCreateTaskDialogSnapshot> => {
  const data = parseSnapshotData(
    await readListPayload(buildListUrl(pjcode, 'stories')),
  );
  return {
    pjcode,
    nameWithOwner: data.defaultNameWithOwner,
    storyEntries: data.stories,
    agentOptions: data.agentOptions,
  };
};

const projectRefreshInFlight = new Map<string, Promise<void>>();
const projectDetailsBackfillInFlight = new Map<string, Promise<void>>();
const consoleListRevisionByProject = new Map<string, number>();

const singleSnapshotInFlight = new Map<string, Promise<SingleSnapshotResult>>();

const backfillProjectDetails = (pjcode: string): Promise<void> => {
  const existing = projectDetailsBackfillInFlight.get(pjcode);
  if (existing !== undefined) return existing;
  const started = (async (): Promise<void> => {
    const controller = new AbortController();
    const database = await openConsoleSyncDatabase();
    let sinceRevision = 0;
    let cursor: string | null = null;
    try {
      const state = await new Promise<{
        revision?: number;
        cursor?: string | null;
      } | null>((resolve, reject) => {
        const request = database
          .transaction('syncState')
          .objectStore('syncState')
          .get([pjcode, 'details']);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
      });
      sinceRevision =
        state !== null && typeof state.revision === 'number'
          ? state.revision
          : 0;
      if (state === null) return;
      cursor = state?.cursor ?? null;
    } finally {
      database.close();
    }
    await backfillConsoleDetails({
      pjcode,
      sinceRevision,
      limit: 100,
      loadSyncState: async () => ({ cursor }),
      fetchPage: async (request) => {
        const parameters = new URLSearchParams({
          since: String(request.sinceRevision),
          limit: String(request.limit),
        });
        if (request.cursor !== null) parameters.set('cursor', request.cursor);
        const response = await fetch(
          `/projects/${encodeURIComponent(request.pjcode)}/details?${parameters.toString()}`,
          { signal: request.signal },
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as ConsoleDetailPage;
      },
      saveSyncState: async (nextState) => {
        const nextDatabase = await openConsoleSyncDatabase();
        try {
          await new Promise<void>((resolve, reject) => {
            const transaction = nextDatabase.transaction(
              'syncState',
              'readwrite',
            );
            transaction.objectStore('syncState').put({
              pjcode,
              stream: 'details',
              revision: sinceRevision,
              cursor: nextState.cursor,
            });
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
          });
        } finally {
          nextDatabase.close();
        }
      },
      signal: controller.signal,
    });
  })()
    .catch((error: unknown) => {
      console.error('Failed to backfill console details', error);
    })
    .finally(() => {
      projectDetailsBackfillInFlight.delete(pjcode);
    });
  projectDetailsBackfillInFlight.set(pjcode, started);
  return started;
};

const fetchSingleSnapshotFromNetwork = async (
  pjcode: string,
  tabName: ConsoleTabName,
): Promise<SingleSnapshotResult> => {
  const url = buildListUrl(pjcode, tabName);
  try {
    const payload = await readListPayload(url);
    if (isRecord(payload) && typeof payload.revision === 'number') {
      consoleListRevisionByProject.set(pjcode, payload.revision);
      void openConsoleSyncDatabase()
        .then((database) => {
          const transaction = database.transaction('syncState', 'readwrite');
          transaction.objectStore('syncState').put({
            pjcode,
            stream: 'lists',
            revision: payload.revision,
          });
          transaction.oncomplete = () => database.close();
          transaction.onerror = () => database.close();
        })
        .catch((error: unknown) =>
          console.error('Failed to persist console list revision', error),
        );
    }
    persistListSnapshot(pjcode, tabName, payload);
    writeConsoleLastRefreshAt(pjcode, Date.now());
    enqueueConsoleItemDetailPrefetch(payload, tabName);
    return {
      snapshot: { ...parseSnapshotData(payload), fromCache: false },
      error: null,
      networkFailed: false,
    };
  } catch (e: unknown) {
    const networkFailed = e instanceof ConsoleNetworkError;
    const cached = await loadListSnapshotFromCache(pjcode, tabName, false);
    if (cached !== null) {
      return { snapshot: cached, error: null, networkFailed };
    }
    return {
      snapshot: null,
      error: e instanceof Error ? e : new Error(String(e)),
      networkFailed,
    };
  }
};

const fetchSingleSnapshot = (
  pjcode: string,
  tabName: ConsoleTabName,
): Promise<SingleSnapshotResult> => {
  const url = buildListUrl(pjcode, tabName);
  const existing = singleSnapshotInFlight.get(url);
  if (existing !== undefined) {
    return existing;
  }
  const started = fetchSingleSnapshotFromNetwork(pjcode, tabName).finally(
    () => {
      singleSnapshotInFlight.delete(url);
    },
  );
  singleSnapshotInFlight.set(url, started);
  return started;
};

export const forgetInFlightConsoleListRequests = (): void => {
  singleSnapshotInFlight.clear();
  projectRefreshInFlight.clear();
  consoleListRevisionByProject.clear();
};

const acquireListRequestSlot = (
  gate: ConsoleRequestPriorityGate,
  waitForForegroundIdle: boolean,
): Promise<() => void> =>
  new Promise<() => void>((resolve) => {
    const takeSlot = (): (() => void) =>
      gate.tryStartBackground('visible') ?? (() => undefined);
    if (!waitForForegroundIdle || !gate.isForegroundPending()) {
      resolve(takeSlot());
      return;
    }
    const stopListening = gate.onBackgroundMayStart(() => {
      if (gate.isForegroundPending()) {
        return;
      }
      const slot = takeSlot();
      stopListening();
      resolve(slot);
    }, 'visible');
  });

const startBackgroundListRequest = (
  gate: ConsoleRequestPriorityGate,
): (() => void) | null => {
  if (gate.isForegroundPending()) {
    return null;
  }
  return gate.tryStartBackground('visible') ?? (() => undefined);
};

export const refreshProjectTabsToCache = (
  pjcode: string,
  gate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
): Promise<void> => {
  const existing = projectRefreshInFlight.get(pjcode);
  if (existing !== undefined) {
    return existing;
  }
  const release = startBackgroundListRequest(gate);
  if (release === null) {
    return Promise.resolve();
  }
  const itemUrls: string[] = [];
  let allTabsRefreshed = true;
  const started = Promise.all(
    CONSOLE_TABS.map(async (tab) => {
      const url = buildListUrl(pjcode, tab.name);
      try {
        const payload = await readListPayload(url);
        if (isRecord(payload) && typeof payload.revision === 'number')
          consoleListRevisionByProject.set(pjcode, payload.revision);
        persistListSnapshot(pjcode, tab.name, payload);
        writeConsoleLastRefreshAt(pjcode, Date.now());
        enqueueConsoleItemDetailPrefetch(payload, tab.name);
        const parsed = parseSnapshotData(payload);
        itemUrls.push(
          ...parsed.items.map((item) => item.url),
          ...parsed.stories.flatMap((story) =>
            story.items.map((item) => item.url),
          ),
        );
      } catch (cause: unknown) {
        allTabsRefreshed = false;
        console.error(`Background refresh of ${tab.name} failed`, cause);
      }
    }),
  )
    .then(() => {
      if (allTabsRefreshed) {
        sharedConsoleImagePrefetcher.setBackgroundBoardItemUrls(
          pjcode,
          Array.from(new Set(itemUrls)),
        );
        return;
      }
      sharedConsoleImagePrefetcher.addBackgroundBoardItemUrls(
        pjcode,
        Array.from(new Set(itemUrls)),
      );
    })
    .finally(() => {
      projectRefreshInFlight.delete(pjcode);
      release();
    });
  projectRefreshInFlight.set(pjcode, started);
  return started;
};

const fetchSnapshots = async (
  pjcode: string,
  previous: Record<ConsoleTabName, ConsoleTabSnapshot | null> | undefined,
  onSnapshot?: (
    tabName: ConsoleTabName,
    snapshot: ConsoleTabSnapshot | null,
  ) => void,
): Promise<FetchSnapshotsResult> => {
  const results = await Promise.all(
    CONSOLE_TABS.map(async (tab) => {
      const { snapshot, error, networkFailed } = await fetchSingleSnapshot(
        pjcode,
        tab.name,
      );
      onSnapshot?.(tab.name, snapshot);
      return { tabName: tab.name, snapshot, error, networkFailed };
    }),
  );

  const snapshots = emptySnapshots();
  let firstError: Error | null = null;

  for (const { tabName, snapshot, error } of results) {
    snapshots[tabName] = snapshot;
    if (error !== null && firstError === null) {
      firstError = error;
    }
  }

  const networkFailed = results.some((result) => result.networkFailed);
  const allNullBeforeRestore = Object.values(snapshots).every(
    (s) => s === null,
  );
  let restoredFromPrevious = false;
  for (const {
    tabName,
    snapshot,
    networkFailed: tabNetworkFailed,
  } of results) {
    if (snapshot === null && tabNetworkFailed) {
      const restored = previous?.[tabName] ?? null;
      snapshots[tabName] = restored;
      if (restored !== null) {
        restoredFromPrevious = true;
      }
    }
  }
  const firstHttpError =
    results.find((result) => result.error !== null && !result.networkFailed)
      ?.error ?? null;
  const errorToSurface = !allNullBeforeRestore
    ? null
    : !restoredFromPrevious
      ? firstError
      : firstHttpError;
  return {
    snapshots,
    firstError: errorToSurface,
    networkFailed,
  };
};

export const useConsoleTabData = (
  pjcode: string | null,
): ConsoleTabDataState => {
  const snapshotRegistry = useRef<
    Map<string, Record<ConsoleTabName, ConsoleTabSnapshot | null>>
  >(new Map());
  const [visible, setVisible] = useState<ConsoleTabDataVisibleState>(() => ({
    pjcode,
    snapshots: emptySnapshots(),
  }));
  const snapshots = visible.snapshots;
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [settledTabs, setSettledTabs] = useState<
    Record<ConsoleTabName, boolean>
  >(() => emptySettledTabs(false));
  const [error, setError] = useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(() =>
    pjcode === null ? null : readConsoleLastRefreshAt(pjcode),
  );
  const [trackedPjcode, setTrackedPjcode] = useState<string | null>(pjcode);

  if (trackedPjcode !== pjcode) {
    setTrackedPjcode(pjcode);
    setLastRefreshedAt(
      pjcode === null ? null : readConsoleLastRefreshAt(pjcode),
    );
    const registryEntry =
      pjcode !== null ? (snapshotRegistry.current.get(pjcode) ?? null) : null;
    setVisible({ pjcode, snapshots: registryEntry ?? emptySnapshots() });
    setSettledTabs(emptySettledTabs(pjcode === null));
    if (
      registryEntry !== null &&
      Object.values(registryEntry).every((snapshot) => snapshot !== null)
    ) {
      setIsLoading(false);
    } else if (!('caches' in globalThis)) {
      setIsLoading(true);
    }
  }

  useEffect(() => {
    let cancelled = false;
    let freshDataReceived = false;
    setError(null);

    if (pjcode === null) {
      setVisible({ pjcode: null, snapshots: emptySnapshots() });
      setSettledTabs(emptySettledTabs(true));
      setIsLoading(false);
      setError('No project specified in the URL path.');
      return () => {
        cancelled = true;
      };
    }

    const hasRegistryData = snapshotRegistry.current.has(pjcode);

    loadAllSnapshotsFromCache(pjcode).then((cached) => {
      if (cancelled) return;
      const hasAny = Object.values(cached).some((s) => s !== null);
      if (hasAny && !freshDataReceived) {
        snapshotRegistry.current.set(pjcode, cached);
        setVisible({ pjcode, snapshots: cached });
        setIsLoading(false);
      } else if (!hasAny && !freshDataReceived && !hasRegistryData) {
        setIsLoading(true);
        setVisible({ pjcode, snapshots: emptySnapshots() });
      }
    });

    let hasFinishedFirstLoad = false;
    let releaseListRequestSlot: (() => void) | null = null;
    const load = async (): Promise<FetchSnapshotsResult> => {
      try {
        if (releaseListRequestSlot === null) {
          releaseListRequestSlot = await acquireListRequestSlot(
            sharedConsoleRequestPriorityGate,
            hasFinishedFirstLoad,
          );
        }
        if (cancelled) {
          throw new Error('The list load was cancelled');
        }
        return await loadSnapshots();
      } finally {
        hasFinishedFirstLoad = true;
        releaseListRequestSlot?.();
        releaseListRequestSlot = null;
      }
    };
    const loadSnapshots = async (): Promise<FetchSnapshotsResult> => {
      const result = await fetchSnapshots(
        pjcode,
        snapshotRegistry.current.get(pjcode),
        (tabName, snapshot) => {
          if (cancelled) {
            return;
          }
          setSettledTabs((previous) => {
            const next = { ...previous, [tabName]: true };
            return isSameJsonValue(previous, next) ? previous : next;
          });
          if (snapshot === null) {
            return;
          }
          if (!snapshot.fromCache) {
            freshDataReceived = true;
            setLastRefreshedAt(Date.now());
          }
          const current =
            snapshotRegistry.current.get(pjcode) ?? emptySnapshots();
          const next = { ...current, [tabName]: snapshot };
          snapshotRegistry.current.set(pjcode, next);
          setVisible((previous) => {
            const nextVisible = { pjcode, snapshots: next };
            return isSameJsonValue(previous, nextVisible)
              ? previous
              : nextVisible;
          });
          setIsLoading(false);
        },
      );
      if (result.networkFailed) {
        throw new ListNetworkFailure(result);
      }
      return result;
    };

    const retrying = startLoadWithNetworkRetry({
      load,
      onSuccess: ({ snapshots: next, firstError }) => {
        if (cancelled) {
          return;
        }
        freshDataReceived = true;
        snapshotRegistry.current.set(pjcode, next);
        setVisible((previous) => {
          const nextVisible = { pjcode, snapshots: next };
          return isSameJsonValue(previous, nextVisible)
            ? previous
            : nextVisible;
        });
        setError(firstError !== null ? firstError.message : null);
        setSettledTabs((previous) => {
          const nextSettledTabs = emptySettledTabs(true);
          return isSameJsonValue(previous, nextSettledTabs)
            ? previous
            : nextSettledTabs;
        });
        setIsLoading(false);
        void backfillProjectDetails(pjcode);
      },
      onFailure: (cause: unknown) => {
        if (cancelled) {
          return;
        }
        freshDataReceived = true;
        if (cause instanceof ListNetworkFailure) {
          const { result } = cause;
          const hasSnapshot = Object.values(result.snapshots).some(
            (snapshot) => snapshot !== null,
          );
          if (hasSnapshot) {
            snapshotRegistry.current.set(pjcode, result.snapshots);
            setVisible((previous) => {
              const nextVisible = { pjcode, snapshots: result.snapshots };
              return isSameJsonValue(previous, nextVisible)
                ? previous
                : nextVisible;
            });
          }
          setError(result.firstError?.message ?? null);
        } else {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
        setSettledTabs((previous) => {
          const nextSettledTabs = emptySettledTabs(true);
          return isSameJsonValue(previous, nextSettledTabs)
            ? previous
            : nextSettledTabs;
        });
        setIsLoading(false);
      },
    });
    let storedListRevision: number | null = null;
    const refreshTabsFromPeriodicSync = async (
      tabNames: ConsoleTabName[],
    ): Promise<void> => {
      await Promise.all(
        tabNames.map(async (tabName) => {
          const result = await fetchSingleSnapshot(pjcode, tabName);
          if (result.snapshot === null) return;
          if (!result.snapshot.fromCache) setLastRefreshedAt(Date.now());
          const current =
            snapshotRegistry.current.get(pjcode) ?? emptySnapshots();
          const nextSnapshot = isSameJsonValue(
            current[tabName],
            result.snapshot,
          )
            ? current[tabName]
            : result.snapshot;
          const next =
            nextSnapshot === current[tabName]
              ? current
              : { ...current, [tabName]: nextSnapshot };
          snapshotRegistry.current.set(pjcode, next);
          if (!cancelled && next !== current) {
            setVisible({ pjcode, snapshots: next });
            setSettledTabs(emptySettledTabs(true));
            setIsLoading(false);
          }
        }),
      );
    };
    const scheduler = createConsoleListScheduler({
      pjcode,
      fetchList: async (projectCode, options) => {
        const releaseListRequestSlot =
          sharedConsoleRequestPriorityGate.tryStartBackground('visible');
        if (releaseListRequestSlot === null)
          return { revision: storedListRevision ?? 0, tabs: {} };
        storedListRevision ??=
          consoleListRevisionByProject.get(projectCode) ?? null;
        const suffix =
          storedListRevision === null ? '' : `?since=${storedListRevision}`;
        try {
          const response = await fetch(
            `/projects/${projectCode}/lists${suffix}`,
            {
              signal: options.signal,
            },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const responseBody: unknown = await response.json();
          if (!isRecord(responseBody))
            throw new Error('Invalid console list response');
          const payload = responseBody;
          if (
            typeof payload.revision !== 'number' ||
            !Number.isInteger(payload.revision) ||
            payload.revision < 0
          )
            throw new Error('Invalid console list response');
          if (
            (payload.reset !== undefined &&
              typeof payload.reset !== 'boolean') ||
            (payload.resetRequired !== undefined &&
              typeof payload.resetRequired !== 'boolean') ||
            (payload.changedTabs !== undefined &&
              (!Array.isArray(payload.changedTabs) ||
                payload.changedTabs.some(
                  (change) =>
                    typeof change !== 'string' &&
                    (!isRecord(change) || typeof change.tab !== 'string'),
                ))) ||
            (payload.changedRows !== undefined &&
              (!Array.isArray(payload.changedRows) ||
                payload.changedRows.some(
                  (change) =>
                    !isRecord(change) || typeof change.tab !== 'string',
                )))
          )
            throw new Error('Invalid console list response');
          storedListRevision = payload.revision;
          if (
            payload.reset === true ||
            payload.resetRequired === true ||
            (storedListRevision === null && isRecord(payload.tabs)) ||
            (payload.reset === undefined &&
              payload.resetRequired === undefined &&
              payload.changedTabs === undefined &&
              payload.changedRows === undefined &&
              !isRecord(payload.tabs))
          ) {
            await refreshTabsFromPeriodicSync(
              CONSOLE_TABS.map((tab) => tab.name),
            );
          } else {
            const changedTabNames = new Set<ConsoleTabName>();
            for (const change of Array.isArray(payload.changedTabs)
              ? payload.changedTabs
              : []) {
              const tabName =
                typeof change === 'string'
                  ? change
                  : isRecord(change) && typeof change.tab === 'string'
                    ? change.tab
                    : null;
              if (
                tabName !== null &&
                CONSOLE_TABS.some((tab) => tab.name === tabName)
              )
                changedTabNames.add(tabName as ConsoleTabName);
            }
            for (const change of Array.isArray(payload.changedRows)
              ? payload.changedRows
              : []) {
              if (!isRecord(change) || typeof change.tab !== 'string') continue;
              if (CONSOLE_TABS.some((tab) => tab.name === change.tab))
                changedTabNames.add(change.tab as ConsoleTabName);
            }
            await refreshTabsFromPeriodicSync([...changedTabNames]);
          }
          void backfillProjectDetails(pjcode);
          return { revision: storedListRevision, tabs: {} };
        } catch {
          let fullRefresh: FetchSnapshotsResult;
          try {
            fullRefresh = await loadSnapshots();
          } catch (cause: unknown) {
            if (!(cause instanceof ListNetworkFailure)) throw cause;
            fullRefresh = cause.result;
          }
          setError(fullRefresh.firstError?.message ?? null);
          if (fullRefresh.networkFailed) {
            retrying.retryAfterFailure();
          }
          return {
            revision: storedListRevision ?? 0,
            tabs: {},
          };
        } finally {
          releaseListRequestSlot();
        }
      },
      loadCachedLists: async () => {
        const knownRevision = consoleListRevisionByProject.get(pjcode);
        if (knownRevision !== undefined) {
          storedListRevision = knownRevision;
        } else {
          const database = await openConsoleSyncDatabase();
          try {
            const stored = await new Promise<{ revision?: unknown } | null>(
              (resolve, reject) => {
                const request = database
                  .transaction('syncState')
                  .objectStore('syncState')
                  .get([pjcode, 'lists']);
                request.onsuccess = () => resolve(request.result ?? null);
                request.onerror = () => reject(request.error);
              },
            );
            storedListRevision =
              typeof stored?.revision === 'number' ? stored.revision : null;
            if (storedListRevision !== null)
              consoleListRevisionByProject.set(pjcode, storedListRevision);
          } finally {
            database.close();
          }
        }
        return { revision: storedListRevision ?? 0, tabs: {} };
      },
      saveLists: async (snapshot) => {
        const database = await openConsoleSyncDatabase();
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction('syncState', 'readwrite');
          transaction
            .objectStore('syncState')
            .put({ pjcode, stream: 'lists', revision: snapshot.revision });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        }).finally(() => database.close());
      },
      refreshOnEvents: false,
      enablePeriodicRefresh: false,
    });
    scheduler.start();
    const timer = setInterval(() => {
      if (cancelled) return;
      void scheduler.refresh();
    }, CONSOLE_TAB_REFRESH_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
      scheduler.stop();
      retrying.stop();
    };
  }, [pjcode]);

  const refreshSingleTab = useCallback(
    async (tabName: ConsoleTabName): Promise<void> => {
      if (pjcode === null) {
        return;
      }
      const { snapshot } = await fetchSingleSnapshot(pjcode, tabName);
      if (snapshot === null) {
        return;
      }
      if (!snapshot.fromCache) {
        setLastRefreshedAt(Date.now());
      }
      const registryEntry = snapshotRegistry.current.get(pjcode);
      if (registryEntry !== undefined) {
        snapshotRegistry.current.set(pjcode, {
          ...registryEntry,
          [tabName]: snapshot,
        });
      }
      setVisible((previous) => {
        const next = applyTabSnapshotToVisibleState(
          previous,
          pjcode,
          tabName,
          snapshot,
        );
        return isSameJsonValue(previous, next) ? previous : next;
      });
    },
    [pjcode],
  );

  const isAllTabsSettled = CONSOLE_TABS.every((tab) => settledTabs[tab.name]);
  const snapshotsByProject = Object.fromEntries(
    snapshotRegistry.current,
  ) as Record<string, Record<ConsoleTabName, ConsoleTabSnapshot | null>>;
  return {
    snapshots,
    snapshotsByProject,
    isLoading,
    settledTabs,
    isAllTabsSettled,
    error,
    lastRefreshedAt,
    refreshSingleTab,
  };
};
