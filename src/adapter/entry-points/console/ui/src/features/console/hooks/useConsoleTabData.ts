import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CONSOLE_OFFLINE_SYNC_EVENT,
  type ConsoleOfflineStore,
  createConsoleOfflineStore,
} from '../lib/consoleOfflineStore';
import { fetchConsoleSyncPayload } from '../lib/consoleSyncClient';
import type { ConsoleCreateTaskDialogSnapshot } from '../logic/createTaskProject';
import type {
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleStoryColorSource,
  ConsoleStoryEntry,
  ConsoleTabName,
} from '../logic/types';
import { CONSOLE_TABS } from '../logic/types';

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
export const applyTabSnapshotToVisibleState = (
  state: ConsoleTabDataVisibleState,
  pjcode: string,
  tabName: ConsoleTabName,
  snapshot: ConsoleTabSnapshot,
): ConsoleTabDataVisibleState =>
  state.pjcode === pjcode
    ? { pjcode, snapshots: { ...state.snapshots, [tabName]: snapshot } }
    : state;
export const isConsoleActiveTabLoading = (
  settled: boolean,
  snapshot: ConsoleTabSnapshot | null,
): boolean => snapshot === null && !settled;
const emptySnapshots = (): Record<ConsoleTabName, ConsoleTabSnapshot | null> =>
  Object.fromEntries(CONSOLE_TABS.map((tab) => [tab.name, null])) as Record<
    ConsoleTabName,
    ConsoleTabSnapshot | null
  >;
const emptySettled = (value = false): Record<ConsoleTabName, boolean> =>
  Object.fromEntries(CONSOLE_TABS.map((tab) => [tab.name, value])) as Record<
    ConsoleTabName,
    boolean
  >;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
const parseItems = (value: unknown): ConsoleListItem[] =>
  isRecord(value) && Array.isArray(value.items)
    ? value.items.filter(isRecord).map(
        (item) =>
          ({
            ...item,
            relatedOpenPullRequestUrls: strings(
              item.relatedOpenPullRequestUrls,
            ),
          }) as unknown as ConsoleListItem,
      )
    : [];
const parseOptions = (value: unknown): ConsoleFieldOption[] =>
  Array.isArray(value)
    ? (value.filter(isRecord) as unknown as ConsoleFieldOption[])
    : [];
const parseStories = (value: unknown): ConsoleStoryEntry[] =>
  Array.isArray(value)
    ? value.filter(isRecord).map(
        (story) =>
          ({
            ...story,
            items: parseItems(story),
          }) as unknown as ConsoleStoryEntry,
      )
    : [];
const snapshotFromStoredList = (stored: {
  syncedAt: string;
  list: unknown;
}): ConsoleTabSnapshot => {
  const list = isRecord(stored.list) ? stored.list : {};
  return {
    items: parseItems(list),
    generatedAt: stored.syncedAt,
    statusOptions: parseOptions(list.statusOptions),
    agentOptions: parseOptions(list.agentOptions),
    storyOptions: parseOptions(list.storyOptions),
    storyColors: isRecord(list.storyColors)
      ? (list.storyColors as ConsoleStoryColorSource)
      : {},
    stories: parseStories(list.stories),
    defaultNameWithOwner:
      typeof list.defaultNameWithOwner === 'string'
        ? list.defaultNameWithOwner
        : null,
    fromCache: false,
    storyOrder: strings(list.storyOrder),
    timerEndsAt: typeof list.timerEndsAt === 'string' ? list.timerEndsAt : null,
    timerTotalSeconds:
      typeof list.timerTotalSeconds === 'number'
        ? list.timerTotalSeconds
        : null,
  };
};
export const fetchConsoleProjectCreateOptions = async (
  pjcode: string,
): Promise<ConsoleCreateTaskDialogSnapshot> => {
  const store =
    typeof indexedDB === 'undefined'
      ? null
      : createConsoleOfflineStore(indexedDB);
  let stored =
    store === null ? null : await store.readTabList(pjcode, 'stories');
  if (store !== null && stored === null && typeof fetch === 'function') {
    const response = await fetch(`/projects/${pjcode}/sync.json`, {
      cache: 'no-store',
    });
    if (response.ok) {
      const payload = (await response.json()) as Record<string, unknown>;
      if (
        payload.schemaVersion === 1 &&
        typeof payload.pjcode === 'string' &&
        typeof payload.syncedAt === 'string' &&
        payload.lists !== null &&
        typeof payload.lists === 'object' &&
        Array.isArray(payload.details) &&
        payload.completeness !== null &&
        typeof payload.completeness === 'object'
      ) {
        await store.replaceSync(payload as never);
        stored = await store.readTabList(pjcode, 'stories');
      }
    }
  }
  const snapshot = stored === null ? null : snapshotFromStoredList(stored);
  return {
    pjcode,
    nameWithOwner: snapshot?.defaultNameWithOwner ?? null,
    storyEntries: snapshot?.stories ?? [],
    agentOptions: snapshot?.agentOptions ?? [],
  };
};
const readStoredSnapshots = async (
  store: ConsoleOfflineStore,
  pjcode: string,
) => {
  const result = emptySnapshots();
  for (const tab of CONSOLE_TABS) {
    const stored = await store.readTabList(pjcode, tab.name);
    if (stored !== null) result[tab.name] = snapshotFromStoredList(stored);
  }
  return result;
};
export const useConsoleTabData = (
  pjcode: string | null,
  suppliedStore?: ConsoleOfflineStore | null,
): ConsoleTabDataState => {
  const store = useMemo(
    () =>
      suppliedStore ??
      (typeof indexedDB === 'undefined'
        ? null
        : createConsoleOfflineStore(indexedDB)),
    [suppliedStore],
  );
  const [stored, setStored] = useState<{
    pjcode: string | null;
    snapshots: Record<ConsoleTabName, ConsoleTabSnapshot | null>;
  }>(() => ({ pjcode, snapshots: emptySnapshots() }));
  const snapshots = useMemo(
    () => (stored.pjcode === pjcode ? stored.snapshots : emptySnapshots()),
    [stored, pjcode],
  );
  const setSnapshots = useCallback(
    (
      update:
        | Record<ConsoleTabName, ConsoleTabSnapshot | null>
        | ((
            current: Record<ConsoleTabName, ConsoleTabSnapshot | null>,
          ) => Record<ConsoleTabName, ConsoleTabSnapshot | null>),
    ) => {
      setStored((current) => {
        const base =
          current.pjcode === pjcode ? current.snapshots : emptySnapshots();
        return {
          pjcode,
          snapshots: typeof update === 'function' ? update(base) : update,
        };
      });
    },
    [pjcode],
  );
  const [settledTabs, setSettledTabs] = useState(emptySettled);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const readAll = useCallback(async () => {
    if (pjcode === null || store === null) {
      setSnapshots(emptySnapshots());
      setSettledTabs(emptySettled(true));
      setIsLoading(false);
      return;
    }
    try {
      setSnapshots(await readStoredSnapshots(store, pjcode));
      setSettledTabs(emptySettled(true));
      setLastRefreshedAt(Date.now());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSettledTabs(emptySettled(true));
    } finally {
      setIsLoading(false);
    }
  }, [pjcode, setSnapshots, store]);
  useEffect(() => {
    setIsLoading(true);
    void readAll();
    const timer = window.setInterval(() => void readAll(), 60_000);
    const onSync = (event: Event): void => {
      const detail = (event as CustomEvent<{ pjcode?: string }>).detail;
      if (detail?.pjcode === pjcode) void readAll();
    };
    window.addEventListener(CONSOLE_OFFLINE_SYNC_EVENT, onSync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(CONSOLE_OFFLINE_SYNC_EVENT, onSync);
    };
  }, [pjcode, readAll]);
  const refreshSingleTab = useCallback(
    async (tabName: ConsoleTabName) => {
      if (pjcode === null || store === null) return;
      if (typeof globalThis.fetch === 'function') {
        const synced = await fetchConsoleSyncPayload({
          baseUrl: typeof window === 'undefined' ? '' : window.location.origin,
          pjcode,
          fetchFn: globalThis.fetch,
        });
        if ('schemaVersion' in synced) await store.replaceSync(synced);
      }
      const stored = await store.readTabList(pjcode, tabName);
      if (stored !== null) {
        setSnapshots((current) => ({
          ...current,
          [tabName]: snapshotFromStoredList(stored),
        }));
        setLastRefreshedAt(Date.now());
      }
    },
    [pjcode, setSnapshots, store],
  );
  const snapshotsByProject = pjcode === null ? {} : { [pjcode]: snapshots };
  return {
    snapshots,
    snapshotsByProject,
    isLoading,
    settledTabs,
    isAllTabsSettled: CONSOLE_TABS.every((tab) => settledTabs[tab.name]),
    error,
    lastRefreshedAt,
    refreshSingleTab,
  };
};
export { CONSOLE_TAB_REFRESH_INTERVAL_MS } from '../lib/consoleTimings';
