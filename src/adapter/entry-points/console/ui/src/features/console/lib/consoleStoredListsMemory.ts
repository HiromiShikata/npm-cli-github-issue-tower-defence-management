import type { ConsoleStoredLists } from './consoleListSync';

/** The newest list revision this page holds per project, read from memory. */
const newestByProject = new Map<string, ConsoleStoredLists>();

/** Keeps the stored lists whose revision is newest; an older one never replaces it. */
export const rememberStoredConsoleLists = (
  stored: ConsoleStoredLists,
): void => {
  const current = newestByProject.get(stored.pjcode);
  if (current === undefined || current.revision <= stored.revision) {
    newestByProject.set(stored.pjcode, stored);
  }
};

export const newestStoredConsoleLists = (
  pjcode: string,
): ConsoleStoredLists | null => newestByProject.get(pjcode) ?? null;

export const forgetStoredConsoleListsMemory = (): void => {
  newestByProject.clear();
};
