import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';

export type ThreadMatchResult =
  | { kind: 'singleThreadMatch'; task: CandidateTask }
  | { kind: 'noSingleThreadMatch' };

const containsTrackerKey = (text: string, trackerKey: string): boolean => {
  const escapedTrackerKey = trackerKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?<![A-Za-z0-9_-])${escapedTrackerKey}(?![A-Za-z0-9_-])`,
  ).test(text);
};

export const eligibleCandidatesOf = (
  trackerKey: string | null,
  candidates: readonly CandidateTask[],
): CandidateTask[] => {
  if (trackerKey === null) return [...candidates];
  return candidates.filter(
    (candidate) =>
      containsTrackerKey(candidate.title, trackerKey) ||
      (candidate.body !== undefined &&
        containsTrackerKey(candidate.body, trackerKey)),
  );
};

export const findSingleThreadMatchedTask = (
  message: InboundMessage,
  threadMatchedTasks: readonly CandidateTask[],
): ThreadMatchResult =>
  threadMatchedTasks.length === 1 && message.conversationId !== ''
    ? { kind: 'singleThreadMatch', task: threadMatchedTasks[0] }
    : { kind: 'noSingleThreadMatch' };

export const mergeCandidateTasks = (
  ...taskLists: readonly (readonly CandidateTask[])[]
): CandidateTask[] => {
  const byUrl = new Map<string, CandidateTask>();
  for (const taskList of taskLists) {
    for (const task of taskList) {
      byUrl.set(task.issueUrl, task);
    }
  }
  return [...byUrl.values()];
};
