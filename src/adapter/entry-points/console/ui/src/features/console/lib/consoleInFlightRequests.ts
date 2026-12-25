import type { ConsoleListsApplyResult } from './consoleListSync';
import { forgetStoredConsoleListsMemory } from './consoleStoredListsMemory';

/** Shared list and detail syncs still running, keyed by project code. */
export const listSyncInFlight = new Map<
  string,
  Promise<ConsoleListsApplyResult>
>();
export const detailSyncInFlight = new Map<string, Promise<void>>();

export const forgetInFlightConsoleListRequests = (): void => {
  listSyncInFlight.clear();
  detailSyncInFlight.clear();
  forgetStoredConsoleListsMemory();
};
