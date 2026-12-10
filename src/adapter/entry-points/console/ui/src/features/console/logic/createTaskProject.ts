import type { ConsoleFieldOption, ConsoleStoryEntry } from './types';

export type ConsoleCreateTaskDialogSnapshot = {
  pjcode: string;
  nameWithOwner: string | null;
  storyEntries: ConsoleStoryEntry[];
  agentOptions: ConsoleFieldOption[];
};

export type ConsoleCreateTaskProjectOption = {
  pjcode: string;
  disabled: boolean;
};

export type ConsoleCreateTaskDialogOptions = {
  storyEntries: ConsoleStoryEntry[];
  agentOptions: ConsoleFieldOption[];
};

export type ConsoleCreateTaskDraft = {
  title: string;
  body: string | null;
  storyName: string | null;
  agentOptionId: string | null;
  files: File[];
};

export type ConsoleCommentCreateTaskRestore = {
  commentKey: string;
  draft: ConsoleCreateTaskDraft;
};

export type ConsoleCreateTaskBridge = {
  openDialog: (commentKey: string) => void;
  closeDialog: () => void;
  getSnapshot: () => ConsoleCreateTaskDialogSnapshot | null;
  isDisplayedProject: (pjcode: string) => boolean;
  commentCreateTaskRestore?: ConsoleCommentCreateTaskRestore;
};

export const resolveCreateTaskDialogOptions = (
  snapshot: ConsoleCreateTaskDialogSnapshot | null,
  displayed: ConsoleCreateTaskDialogOptions,
  isDisplayedProject: (pjcode: string) => boolean,
): ConsoleCreateTaskDialogOptions =>
  snapshot === null || isDisplayedProject(snapshot.pjcode)
    ? displayed
    : snapshot;
