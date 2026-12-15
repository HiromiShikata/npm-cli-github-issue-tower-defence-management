import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';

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
