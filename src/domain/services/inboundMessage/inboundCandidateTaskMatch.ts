import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';

export type ThreadMatchResult =
  | { kind: 'singleThreadMatch'; task: CandidateTask }
  | { kind: 'noSingleThreadMatch' };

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
