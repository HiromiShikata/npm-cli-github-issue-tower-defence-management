import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';
import { mergeCandidateTasks } from './inboundCandidateTaskMatch';

const taskA: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'A',
};
const taskB: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/2',
  title: 'B',
};

describe('mergeCandidateTasks', () => {
  it('keeps one entry per issue URL in first-seen order', () => {
    expect(mergeCandidateTasks([taskA, taskB], [taskB])).toEqual([
      taskA,
      taskB,
    ]);
  });
});
