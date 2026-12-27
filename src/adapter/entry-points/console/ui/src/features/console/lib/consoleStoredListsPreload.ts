import { parsePjcodeFromPath } from '../hooks/useConsolePjcode';
import { parseItemKeyFromHash } from '../hooks/useConsoleNavigation';
import {
  type ConsoleListHydrationPhaseReporter,
  readStoredConsoleLists,
} from './consoleDeviceStore';
import type { ConsoleStoredLists } from './consoleListSync';
import { warmStoredPendingConsoleItemVideos } from './consoleItemDetailPrefetch';

type StoredListsPreload = {
  pjcode: string;
  promise: Promise<ConsoleStoredLists | null>;
  phases: Array<Parameters<ConsoleListHydrationPhaseReporter>>;
  reportPhase: ConsoleListHydrationPhaseReporter | null;
};

let storedListsPreload: {
  pjcode: string;
  promise: Promise<ConsoleStoredLists | null>;
  phases: Array<Parameters<ConsoleListHydrationPhaseReporter>>;
  reportPhase: ConsoleListHydrationPhaseReporter | null;
} | null = null;

export const startConsoleStoredListsPreload = (
  pathname: string,
  hash = typeof window === 'undefined' ? '' : window.location.hash,
): void => {
  const pjcode = parsePjcodeFromPath(pathname);
  if (pjcode === null) return;
  const preload: StoredListsPreload = {
    pjcode,
    promise: Promise.resolve(null),
    phases: [],
    reportPhase: null,
  };
  storedListsPreload = preload;
  const startedAt = Date.now();
  const recordPhase: ConsoleListHydrationPhaseReporter = (...phase) => {
    const [phaseName, storedRevisionPresent] = phase;
    const elapsedMs = Date.now() - startedAt;
    const recordedPhase: Parameters<ConsoleListHydrationPhaseReporter> = [
      phaseName,
      storedRevisionPresent,
      elapsedMs,
    ];
    if (storedListsPreload === preload) preload.phases.push(recordedPhase);
    preload.reportPhase?.(...recordedPhase);
  };
  const storedListsPromise = readStoredConsoleLists(pjcode, recordPhase);
  const itemKey = parseItemKeyFromHash(hash);
  if (itemKey === null) {
    preload.promise = storedListsPromise;
    return;
  }
  preload.promise = storedListsPromise.then((stored) => {
    if (stored !== null) {
      const itemUrl = Object.values(stored.tabs)
        .flatMap((tab) => Object.values(tab.rows))
        .find(
          (row) =>
            typeof row === 'object' &&
            row !== null &&
            ((row as { projectItemId?: unknown }).projectItemId === itemKey ||
              (row as { itemId?: unknown }).itemId === itemKey),
        );
      const url =
        typeof itemUrl === 'object' &&
        itemUrl !== null &&
        typeof (itemUrl as { url?: unknown }).url === 'string'
          ? (itemUrl as { url: string }).url
          : null;
      if (url !== null) {
        void warmStoredPendingConsoleItemVideos([url]);
      }
    }
    return stored;
  });
};

export const takeConsoleStoredListsPreload = (
  pjcode: string,
  reportPhase: ConsoleListHydrationPhaseReporter,
): Promise<ConsoleStoredLists | null> | null => {
  if (storedListsPreload?.pjcode !== pjcode) return null;
  const preload = storedListsPreload.promise;
  const entry = storedListsPreload;
  entry.reportPhase = reportPhase;
  for (const [phase, storedRevisionPresent, elapsedMs] of entry.phases) {
    reportPhase(phase, storedRevisionPresent, elapsedMs);
  }
  storedListsPreload = null;
  return preload;
};
