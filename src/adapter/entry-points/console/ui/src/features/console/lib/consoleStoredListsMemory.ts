import type { ConsoleStoredLists } from './consoleListSync';

const newestByProject = new Map<string, ConsoleStoredLists>();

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
