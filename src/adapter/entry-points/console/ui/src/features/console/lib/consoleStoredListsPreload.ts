import { parsePjcodeFromPath } from '../hooks/useConsolePjcode';
import {
  type ConsoleListHydrationPhaseReporter,
  readStoredConsoleLists,
} from './consoleDeviceStore';
import type { ConsoleStoredLists } from './consoleListSync';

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

export const startConsoleStoredListsPreload = (pathname: string): void => {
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
  preload.promise = readStoredConsoleLists(pjcode, recordPhase);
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
