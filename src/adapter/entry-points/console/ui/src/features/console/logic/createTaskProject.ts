import type { ConsoleFieldOption, ConsoleStoryEntry } from './types';

export type ConsoleCreateTaskDialogSnapshot = {
  pjcode: string;
  nameWithOwner: string | null;
  storyEntries: ConsoleStoryEntry[];
  agentOptions: ConsoleFieldOption[];
};

export type ConsoleCreateTaskDialogOptions = {
  storyEntries: ConsoleStoryEntry[];
  agentOptions: ConsoleFieldOption[];
};

export type ConsoleCreateTaskBridge = {
  openDialog: () => void;
  closeDialog: () => void;
  getSnapshot: () => ConsoleCreateTaskDialogSnapshot | null;
  isDisplayedProject: (pjcode: string) => boolean;
};

export const resolveCreateTaskDialogOptions = (
  snapshot: ConsoleCreateTaskDialogSnapshot | null,
  displayed: ConsoleCreateTaskDialogOptions,
  isDisplayedProject: (pjcode: string) => boolean,
): ConsoleCreateTaskDialogOptions =>
  snapshot === null || isDisplayedProject(snapshot.pjcode)
    ? displayed
    : snapshot;
