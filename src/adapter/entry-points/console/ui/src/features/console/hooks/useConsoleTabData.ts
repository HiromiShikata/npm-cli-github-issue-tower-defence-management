import { useCallback, useEffect, useRef, useState } from 'react';
import { recordClientDiagnostic } from '../lib/clientDiagnostics';
import {
  announceServerReachable,
  fetchResponseOrNetworkError,
  runWithNetworkTimeout,
} from '../lib/consoleApi';
import {
  type ConsoleDetailPage,
  syncConsoleProjectDetails,
} from '../lib/consoleDetailSync';
import {
  deleteConsoleDetails,
  readConsoleDetailRevision,
  readStoredConsoleLists,
  replaceAllConsoleDetails,
  writeConsoleDetailRevision,
  writeConsoleDetails,
  writeStoredConsoleLists,
} from '../lib/consoleDeviceStore';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import {
  detailSyncInFlight,
  forgetInFlightConsoleListRequests,
  listSyncInFlight,
} from '../lib/consoleInFlightRequests';
import {
  enqueueConsoleItemDetailPrefetch,
  listItemChangeSignature,
  warmStoredConsoleItemDetails,
} from '../lib/consoleItemDetailPrefetch';
import {
  readConsoleLastRefreshAt,
  writeConsoleLastRefreshAt,
} from '../lib/consoleLastRefresh';
import {
  applyConsoleListStreamPatch,
  runConsoleListStream,
} from '../lib/consoleListStream';
import {
  buildConsoleTabPayload,
  type ConsoleListsApplyResult,
  type ConsoleStoredLists,
  syncConsoleProjectLists,
} from '../lib/consoleListSync';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from '../lib/consoleRequestPriorityGate';
import {
  newestStoredConsoleLists,
  rememberStoredConsoleLists,
} from '../lib/consoleStoredListsMemory';
import { takeConsoleStoredListsPreload } from '../lib/consoleStoredListsPreload';
import {
  CONSOLE_LIST_READ_TIMEOUT_MS,
  CONSOLE_LIST_STREAM_OPEN_DELAY_MS,
  CONSOLE_TAB_REFRESH_INTERVAL_MS,
} from '../lib/consoleTimings';
import { isConsoleWebPushEnabled } from '../lib/consoleWebPushState';
import type { ClientDiagnosticListHydrationPhase } from '../logic/clientDiagnosticsContract';
import type { ConsoleCreateTaskDialogSnapshot } from '../logic/createTaskProject';
import type {
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleStoryColorSource,
  ConsoleStoryEntry,
  ConsoleTabName,
} from '../logic/types';
import { CONSOLE_TABS } from '../logic/types';
import { parseTabFromPath } from './useConsoleNavigation';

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
  isServerAnswered: boolean;
  error: string | null;
  lastRefreshedAt: number | null;
  refreshSingleTab: (tabName: ConsoleTabName) => Promise<void>;
  streamPatchSeq: number;
};

export type ConsoleTabDataVisibleState = {
  pjcode: string | null;
  snapshots: Record<ConsoleTabName, ConsoleTabSnapshot | null>;
};

export const isConsoleActiveTabLoading = (
  isActiveTabSettled: boolean,
  activeSnapshot: ConsoleTabSnapshot | null,
): boolean => activeSnapshot === null && !isActiveTabSettled;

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

export { CONSOLE_TAB_REFRESH_INTERVAL_MS };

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

const readReachableJson = async (
  url: string,
  signal: AbortSignal,
): Promise<unknown> => {
  const requestStartedAt = performance.now();
  const response = await fetchResponseOrNetworkError(url, signal);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  announceServerReachable(requestStartedAt);
  return payload;
};

const fetchListsResponse = (
  pjcode: string,
  sinceRevision: number | null,
  signal: AbortSignal,
): Promise<unknown> =>
  runWithNetworkTimeout(
    async (requestSignal) => {
      const query = sinceRevision === null ? '' : `?since=${sinceRevision}`;
      return readReachableJson(
        `/projects/${encodeURIComponent(pjcode)}/lists${query}`,
        requestSignal,
      );
    },
    CONSOLE_LIST_READ_TIMEOUT_MS,
    signal,
  );

const fetchDetailPage = (
  request: { pjcode: string; sinceRevision: number | null; offset: number },
  signal: AbortSignal,
): Promise<unknown> =>
  runWithNetworkTimeout(
    async (requestSignal) => {
      const parameters = new URLSearchParams({
        offset: String(request.offset),
        limit: '100',
      });
      if (request.sinceRevision !== null) {
        parameters.set('since', String(request.sinceRevision));
      }
      return readReachableJson(
        `/projects/${encodeURIComponent(request.pjcode)}/details?${parameters.toString()}`,
        requestSignal,
      );
    },
    CONSOLE_LIST_READ_TIMEOUT_MS,
    signal,
  );

/**
 * Holds a visible-priority background slot while a list request is in flight, so item
 * detail prefetch waits for it (the speculative tier yields to any visible slot).
 */
const acquireListRequestSlot = (
  gate: ConsoleRequestPriorityGate,
): Promise<() => void> =>
  new Promise<() => void>((resolve) => {
    const takeSlot = (): (() => void) =>
      gate.tryStartBackground('visible') ?? (() => undefined);
    if (!gate.isForegroundPending()) {
      resolve(takeSlot());
      return;
    }
    const stopListening = gate.onBackgroundMayStart(() => {
      if (gate.isForegroundPending()) return;
      const slot = takeSlot();
      stopListening();
      resolve(slot);
    }, 'visible');
  });

let consoleListSaveQueue: Promise<void> = Promise.resolve();
const enqueueConsoleListsSave = (stored: ConsoleStoredLists): Promise<void> => {
  const save = consoleListSaveQueue
    .catch(() => undefined)
    .then(() => writeStoredConsoleLists(stored));
  consoleListSaveQueue = save;
  return save;
};
export const forgetConsoleListSaveQueue = (): void => {
  consoleListSaveQueue = Promise.resolve();
};

/** One list sync per project at a time; every caller shares its result. */
const refreshProjectListsOnce = (
  pjcode: string,
  options: {
    afterWrite: boolean;
    full?: boolean;
  } = { afterWrite: false },
): Promise<ConsoleListsApplyResult> => {
  const existing = listSyncInFlight.get(pjcode);
  if (existing !== undefined && !options.afterWrite && !options.full)
    return existing;
  const previous = existing ?? Promise.resolve(undefined);
  const started = previous
    .catch(() => undefined)
    .then(async () => {
      const releaseListRequestSlot = await acquireListRequestSlot(
        sharedConsoleRequestPriorityGate,
      );
      try {
        const isStaleRefresh = (stored: ConsoleStoredLists): boolean =>
          !options.full &&
          (newestStoredConsoleLists(pjcode)?.revision ?? -1) > stored.revision;
        const applied = await syncConsoleProjectLists({
          pjcode,
          knownStored: options.full ? null : newestStoredConsoleLists(pjcode),
          writeStored: async (stored) => {
            if (isStaleRefresh(stored)) return;
            await enqueueConsoleListsSave(stored);
          },
          fetchLists: fetchListsResponse,
          signal: new AbortController().signal,
        });
        const newestStored = newestStoredConsoleLists(pjcode);
        if (
          !options.full &&
          newestStored &&
          newestStored.revision > applied.stored.revision
        ) {
          return { stored: newestStored, changedTabs: [] };
        }
        rememberStoredConsoleLists(applied.stored);
        return applied;
      } finally {
        releaseListRequestSlot();
      }
    })
    .finally(() => {
      if (listSyncInFlight.get(pjcode) === started) {
        listSyncInFlight.delete(pjcode);
      }
    });
  listSyncInFlight.set(pjcode, started);
  return started;
};

const refreshProjectDetailsOnce = (pjcode: string): Promise<void> => {
  const existing = detailSyncInFlight.get(pjcode);
  if (existing !== undefined) return existing;
  const started = syncConsoleProjectDetails({
    pjcode,
    readRevision: readConsoleDetailRevision,
    writeRevision: writeConsoleDetailRevision,
    replaceAll: replaceAllConsoleDetails,
    writeDetails: (projectCode, details: ConsoleDetailPage['details']) =>
      writeConsoleDetails(projectCode, details),
    deleteDetails: deleteConsoleDetails,
    fetchPage: fetchDetailPage,
    signal: new AbortController().signal,
  })
    .then(() => undefined)
    .finally(() => {
      detailSyncInFlight.delete(pjcode);
    });
  detailSyncInFlight.set(pjcode, started);
  return started;
};

const snapshotsFromStored = (
  stored: ConsoleStoredLists,
  fromCache: boolean,
): Record<ConsoleTabName, ConsoleTabSnapshot | null> => {
  const snapshots = emptySnapshots();
  for (const tab of CONSOLE_TABS) {
    const storedTab = stored.tabs[tab.name];
    if (storedTab === undefined) continue;
    snapshots[tab.name] = {
      ...parseSnapshotData(buildConsoleTabPayload(storedTab)),
      fromCache,
    };
  }
  return snapshots;
};

const prefetchChangedTabs = (
  stored: ConsoleStoredLists,
  changedTabs: string[],
): void => {
  const itemUrls: string[] = [];
  for (const tab of CONSOLE_TABS) {
    const storedTab = stored.tabs[tab.name];
    if (storedTab === undefined) continue;
    const payload = buildConsoleTabPayload(storedTab);
    const parsed = parseSnapshotData(payload);
    if (
      changedTabs.includes(tab.name) &&
      (parsed.items.length > 0 ||
        parsed.stories.some((story) => story.items.length > 0))
    ) {
      enqueueConsoleItemDetailPrefetch(payload, tab.name);
    }
    itemUrls.push(
      ...parsed.items.map((item) => item.url),
      ...parsed.stories.flatMap((story) => story.items.map((item) => item.url)),
    );
  }
  sharedConsoleImagePrefetcher.setBackgroundBoardItemUrls(
    stored.pjcode,
    Array.from(new Set(itemUrls)),
  );
};

const awaitingOwnerItemUrls = (stored: ConsoleStoredLists): string[] => {
  const storedTab = stored.tabs.prs;
  if (storedTab === undefined) return [];
  return parseSnapshotData(buildConsoleTabPayload(storedTab)).items.map(
    (item) => item.url,
  );
};

type UpdatedTabItems = {
  tabName: ConsoleTabName;
  payload: ReturnType<typeof buildConsoleTabPayload>;
  changedItems: ConsoleListItem[];
};

const updatedTabItemsSince = (
  stored: ConsoleStoredLists,
  previousSnapshots:
    Record<ConsoleTabName, ConsoleTabSnapshot | null> | undefined,
): UpdatedTabItems[] => {
  const updatedTabs: UpdatedTabItems[] = [];
  for (const tab of CONSOLE_TABS) {
    const storedTab = stored.tabs[tab.name];
    if (storedTab === undefined) continue;
    const previousSnapshot = previousSnapshots?.[tab.name];
    if (previousSnapshot === undefined || previousSnapshot === null) continue;
    const payload = buildConsoleTabPayload(storedTab);
    const previousItems = new Map<string, ConsoleListItem>();
    for (const item of previousSnapshot.items) {
      previousItems.set(item.projectItemId, item);
    }
    for (const story of previousSnapshot.stories) {
      for (const item of story.items) {
        previousItems.set(item.projectItemId, item);
      }
    }
    const parsedSnapshot = parseSnapshotData(payload);
    const changedItems = [
      ...parsedSnapshot.items,
      ...parsedSnapshot.stories.flatMap((story) => story.items),
    ].filter((item) => {
      const previous = previousItems.get(item.projectItemId);
      return (
        previous === undefined ||
        listItemChangeSignature(item as unknown as Record<string, unknown>) !==
          listItemChangeSignature(
            previous as unknown as Record<string, unknown>,
          )
      );
    });
    if (changedItems.length > 0) {
      updatedTabs.push({ tabName: tab.name, payload, changedItems });
    }
  }
  return updatedTabs;
};

const itemUrlsOf = (updatedTabs: UpdatedTabItems[]): string[] =>
  updatedTabs.flatMap(({ changedItems }) =>
    changedItems.map((item) => item.url),
  );

export const updatedItemUrlsSince = (
  stored: ConsoleStoredLists,
  previousSnapshots:
    Record<ConsoleTabName, ConsoleTabSnapshot | null> | undefined,
): string[] => itemUrlsOf(updatedTabItemsSince(stored, previousSnapshots));

export const prefetchUpdatedItems = (
  stored: ConsoleStoredLists,
  previousSnapshots:
    Record<ConsoleTabName, ConsoleTabSnapshot | null> | undefined,
): void => {
  const updatedTabs = updatedTabItemsSince(stored, previousSnapshots);
  for (const { tabName, payload, changedItems } of updatedTabs) {
    enqueueConsoleItemDetailPrefetch(
      { ...payload, items: changedItems },
      tabName,
    );
  }
  sharedConsoleImagePrefetcher.setPreferredItemUrls(
    Array.from(
      new Set([...awaitingOwnerItemUrls(stored), ...itemUrlsOf(updatedTabs)]),
    ),
  );
};

/**
 * Refreshes one project's lists from the server, delta only, and keeps the
 * device copy current. Used by the background refresh of other projects.
 */
export const refreshProjectTabsToCache = (pjcode: string): Promise<void> =>
  refreshProjectListsOnce(pjcode).then((applied) => {
    writeConsoleLastRefreshAt(pjcode, Date.now());
    prefetchChangedTabs(applied.stored, applied.changedTabs);
    void refreshProjectDetailsOnce(pjcode).catch((cause: unknown) =>
      console.error('Failed to sync console details', cause),
    );
  });

export { forgetInFlightConsoleListRequests };

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const useConsoleTabData = (
  pjcode: string | null,
): ConsoleTabDataState => {
  const snapshotRegistry = useRef<
    Map<string, Record<ConsoleTabName, ConsoleTabSnapshot | null>>
  >(new Map());
  const snapshotsByProject = useRef<
    Record<string, Record<ConsoleTabName, ConsoleTabSnapshot | null>>
  >({});
  const publishedRevisions = useRef<Map<string, number>>(new Map());
  const prefetchedRevisions = useRef<Map<string, number>>(new Map());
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
  const [streamPatchSeq, setStreamPatchSeq] = useState(0);
  const [serverAnsweredPjcode, setServerAnsweredPjcode] = useState<
    string | null
  >(null);

  if (trackedPjcode !== pjcode) {
    setTrackedPjcode(pjcode);
    setLastRefreshedAt(
      pjcode === null ? null : readConsoleLastRefreshAt(pjcode),
    );
    const registryEntry =
      pjcode !== null ? (snapshotRegistry.current.get(pjcode) ?? null) : null;
    setVisible({ pjcode, snapshots: registryEntry ?? emptySnapshots() });
    setSettledTabs(emptySettledTabs(pjcode === null));
    setServerAnsweredPjcode(null);
    if (
      registryEntry !== null &&
      Object.values(registryEntry).every((snapshot) => snapshot !== null)
    ) {
      setIsLoading(false);
    } else {
      setIsLoading(pjcode !== null);
    }
  }

  useEffect(() => {
    let cancelled = false;

    if (pjcode === null) {
      setVisible({ pjcode: null, snapshots: emptySnapshots() });
      setSettledTabs(emptySettledTabs(true));
      setIsLoading(false);
      setError('No project specified in the URL path.');
      return () => {
        cancelled = true;
      };
    }
    const activeProjectCode: string = pjcode;
    setError(null);

    type PublishOutcome = 'published' | 'settled' | 'stale';
    const publish = (
      next: Record<ConsoleTabName, ConsoleTabSnapshot | null>,
      revision: number,
    ): PublishOutcome => {
      const publishedRevision =
        publishedRevisions.current.get(activeProjectCode);
      if (publishedRevision !== undefined && revision < publishedRevision) {
        return 'stale';
      }
      if (publishedRevision === revision) {
        setSettledTabs(emptySettledTabs(true));
        setIsLoading(false);
        return 'settled';
      }
      publishedRevisions.current.set(activeProjectCode, revision);
      snapshotRegistry.current.set(activeProjectCode, next);
      snapshotsByProject.current = {
        ...snapshotsByProject.current,
        [activeProjectCode]: next,
      };
      setVisible((previous) => {
        const nextVisible = { pjcode: activeProjectCode, snapshots: next };
        return previous.pjcode === nextVisible.pjcode &&
          previous.snapshots === nextVisible.snapshots
          ? previous
          : nextVisible;
      });
      setSettledTabs(emptySettledTabs(true));
      setIsLoading(false);
      setError(null);
      return 'published';
    };

    const startedAt = Date.now();
    const reportHydration = (
      phase: ClientDiagnosticListHydrationPhase,
      storedRevisionPresent?: boolean,
      elapsedMs?: number,
    ): void => {
      recordClientDiagnostic({
        type: 'list_hydration_progress',
        phase,
        elapsedMs: elapsedMs ?? Date.now() - startedAt,
        storedRevisionPresent,
        activeTab: parseTabFromPath(window.location.pathname) ?? 'none',
      });
    };
    const prefetchRevision = (
      stored: ConsoleStoredLists,
      changedTabs: string[],
    ): void => {
      if (
        prefetchedRevisions.current.get(activeProjectCode) === stored.revision
      ) {
        return;
      }
      prefetchedRevisions.current.set(activeProjectCode, stored.revision);
      prefetchChangedTabs(stored, changedTabs);
    };

    let streamOpenTimer: ReturnType<typeof setTimeout> | null = null;
    const streamController = new AbortController();
    const openListStream = (): void => {
      const applyStreamPatch = async (body: unknown): Promise<void> => {
        const outcome = applyConsoleListStreamPatch({
          pjcode: activeProjectCode,
          stored: newestStoredConsoleLists(activeProjectCode),
          body,
        });
        if (outcome.kind === 'ignored' || cancelled) return;
        if (outcome.kind === 'resync') {
          await syncFromServer(true, true);
          return;
        }
        const { stored, changedTabs } = outcome.result;
        rememberStoredConsoleLists(stored);
        publish(snapshotsFromStored(stored, false), stored.revision);
        setServerAnsweredPjcode(activeProjectCode);
        setStreamPatchSeq((seq) => seq + 1);
        if (changedTabs.length > 0) prefetchRevision(stored, changedTabs);
        void enqueueConsoleListsSave(stored).catch((cause: unknown) => {
          console.error('Failed to apply a console list stream patch:', cause);
        });
        await new Promise<void>((resolve) =>
          setTimeout(() => setTimeout(resolve, 0), 0),
        );
      };
      void runConsoleListStream({
        pjcode: activeProjectCode,
        readSinceRevision: () =>
          newestStoredConsoleLists(activeProjectCode)?.revision ?? null,
        onPatch: applyStreamPatch,
        onResync: () => syncFromServer(true, true),
        onUnsupported: () => undefined,
        fetchStream: (url, signal) =>
          fetch(url, {
            credentials: 'same-origin',
            headers: { Accept: 'text/event-stream' },
            signal,
          }),
        wait: (ms, signal) =>
          new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, ms);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timeout);
                resolve();
              },
              { once: true },
            );
          }),
        writeGate: sharedConsoleRequestPriorityGate,
        signal: streamController.signal,
      });
    };
    const scheduleListStream = (): void => {
      if (streamOpenTimer !== null) return;
      streamOpenTimer = setTimeout(
        openListStream,
        CONSOLE_LIST_STREAM_OPEN_DELAY_MS,
      );
    };

    const showCachedLists = async (): Promise<void> => {
      const stored = await (
        takeConsoleStoredListsPreload(activeProjectCode, reportHydration) ??
        readStoredConsoleLists(activeProjectCode, reportHydration)
      ).catch((cause: unknown) => {
        console.error('Failed to read the device copy of the lists', cause);
        return null;
      });
      if (cancelled || stored === null) return;
      rememberStoredConsoleLists(stored);
      const outcome = publish(
        snapshotsFromStored(stored, true),
        stored.revision,
      );
      if (outcome === 'published') reportHydration('published', true);
      sharedConsoleImagePrefetcher.setPreferredItemUrls(
        awaitingOwnerItemUrls(stored),
      );
      for (const tab of CONSOLE_TABS) {
        const storedTab = stored.tabs[tab.name];
        if (storedTab === undefined) continue;
        void warmStoredConsoleItemDetails(
          buildConsoleTabPayload(storedTab),
          tab.name,
        ).catch((cause: unknown) =>
          console.warn('Failed to warm stored console item details:', cause),
        );
      }
    };

    const syncFromServer = async (
      forceRefresh = false,
      full = false,
    ): Promise<void> => {
      try {
        const previousSnapshots =
          snapshotRegistry.current.get(activeProjectCode);
        const previousRevision =
          publishedRevisions.current.get(activeProjectCode);
        const applied = await refreshProjectListsOnce(activeProjectCode, {
          afterWrite: forceRefresh,
          full,
        });
        if (cancelled) return;
        scheduleListStream();
        const outcome = publish(
          snapshotsFromStored(applied.stored, false),
          applied.stored.revision,
        );
        if (outcome === 'published') {
          reportHydration('network_published', true);
        }
        setServerAnsweredPjcode(activeProjectCode);
        setLastRefreshedAt(Date.now());
        writeConsoleLastRefreshAt(activeProjectCode, Date.now());
        setError(null);
        const hasNewRevision = previousRevision !== applied.stored.revision;
        if (applied.changedTabs.length > 0 || hasNewRevision) {
          sharedConsoleImagePrefetcher.setPreferredItemUrls(
            Array.from(
              new Set([
                ...awaitingOwnerItemUrls(applied.stored),
                ...updatedItemUrlsSince(applied.stored, previousSnapshots),
              ]),
            ),
          );
        }
        if (applied.changedTabs.length > 0) {
          prefetchRevision(applied.stored, applied.changedTabs);
        } else if (hasNewRevision) {
          prefetchUpdatedItems(applied.stored, previousSnapshots);
        }
        void refreshProjectDetailsOnce(activeProjectCode).catch(
          (cause: unknown) =>
            console.error('Failed to sync console details', cause),
        );
      } catch (cause: unknown) {
        if (cancelled) return;
        const registryEntry = snapshotRegistry.current.get(activeProjectCode);
        const hasCachedData =
          registryEntry !== undefined &&
          Object.values(registryEntry).some((snapshot) => snapshot !== null);
        setError(hasCachedData ? null : messageOf(cause));
        if (!hasCachedData) {
          setSettledTabs(emptySettledTabs(true));
          setIsLoading(false);
        }
      }
    };

    void showCachedLists();
    void syncFromServer();

    const timer = setInterval(() => {
      if (!cancelled) void syncFromServer(true);
    }, CONSOLE_TAB_REFRESH_INTERVAL_MS);
    const onOnline = (): void => {
      if (!cancelled) void syncFromServer();
    };
    const onVisibilityChange = (): void => {
      if (!cancelled && document.visibilityState === 'visible') {
        const previousSnapshots =
          snapshotRegistry.current.get(activeProjectCode);
        if (isConsoleWebPushEnabled()) {
          void readStoredConsoleLists(activeProjectCode)
            .then((stored) => {
              if (stored === null) return;
              const publishedRevision =
                publishedRevisions.current.get(activeProjectCode) ?? -1;
              if (stored.revision <= publishedRevision) return;
              prefetchUpdatedItems(stored, previousSnapshots);
              rememberStoredConsoleLists(stored);
              publish(snapshotsFromStored(stored, true), stored.revision);
            })
            .catch((cause: unknown) =>
              console.error(
                'Failed to read the device copy of the lists',
                cause,
              ),
            );
        }
        void syncFromServer();
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      streamController.abort();
      if (streamOpenTimer !== null) clearTimeout(streamOpenTimer);
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [pjcode]);

  const refreshSingleTab = useCallback(
    async (tabName: ConsoleTabName): Promise<void> => {
      if (pjcode === null) {
        return;
      }
      const applied = await refreshProjectListsOnce(pjcode, {
        afterWrite: true,
      });
      const next = snapshotsFromStored(applied.stored, false);
      const tabSnapshot = next[tabName];
      if (tabSnapshot === null) return;
      setLastRefreshedAt(Date.now());
      const registryEntry =
        snapshotRegistry.current.get(pjcode) ?? emptySnapshots();
      const nextRegistryEntry = {
        ...registryEntry,
        [tabName]: tabSnapshot,
      };
      snapshotRegistry.current.set(pjcode, nextRegistryEntry);
      snapshotsByProject.current = {
        ...snapshotsByProject.current,
        [pjcode]: nextRegistryEntry,
      };
      setVisible((previous) => {
        const nextState = applyTabSnapshotToVisibleState(
          previous,
          pjcode,
          tabName,
          tabSnapshot,
        );
        return previous.pjcode === nextState.pjcode &&
          previous.snapshots === nextState.snapshots
          ? previous
          : nextState;
      });
    },
    [pjcode],
  );

  const isAllTabsSettled = CONSOLE_TABS.every((tab) => settledTabs[tab.name]);
  return {
    snapshots,
    snapshotsByProject: snapshotsByProject.current,
    isLoading,
    settledTabs,
    isAllTabsSettled,
    isServerAnswered: pjcode !== null && serverAnsweredPjcode === pjcode,
    error,
    lastRefreshedAt,
    refreshSingleTab,
    streamPatchSeq,
  };
};
