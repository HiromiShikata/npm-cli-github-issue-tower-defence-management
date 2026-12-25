import { PROJECT_TAB_NAMES, type ProjectTabName } from './ProjectTab';

export const PROJECT_TAB_URL_SEGMENTS: Record<ProjectTabName, string> = {
  TodoByHuman: 'todo-by-human',
  AwaitingOwner: 'prs',
  FailedPreparation: 'failed-preparation',
  WorkflowBlocker: 'workflow-blocker',
  Queued: 'queued',
  Stories: 'stories',
};

export const parseProjectTabName = (segment: string): ProjectTabName | null =>
  PROJECT_TAB_NAMES.find(
    (tabName) => PROJECT_TAB_URL_SEGMENTS[tabName] === segment,
  ) ?? null;
