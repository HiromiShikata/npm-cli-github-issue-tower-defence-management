import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  findSingleThreadMatchedTask,
  mergeCandidateTasks,
} from './inboundCandidateTaskMatch';

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const taskA: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'A',
};
const taskB: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/2',
  title: 'B',
};

describe('findSingleThreadMatchedTask', () => {
  it.each([
    {
      name: 'exactly one thread-matched task is a single thread match',
      tasks: [taskA],
      expected: { kind: 'singleThreadMatch', task: taskA },
    },
    {
      name: 'no thread-matched task is not a single match',
      tasks: [],
      expected: { kind: 'noSingleThreadMatch' },
    },
    {
      name: 'two thread-matched tasks are not a single match',
      tasks: [taskA, taskB],
      expected: { kind: 'noSingleThreadMatch' },
    },
  ])('$name', ({ tasks, expected }) => {
    expect(findSingleThreadMatchedTask(message, tasks)).toEqual(expected);
  });

  it('an empty conversation id never matches', () => {
    expect(
      findSingleThreadMatchedTask({ ...message, conversationId: '' }, [taskA]),
    ).toEqual({ kind: 'noSingleThreadMatch' });
  });
});

describe('mergeCandidateTasks', () => {
  it('keeps one entry per issue URL in first-seen order', () => {
    expect(mergeCandidateTasks([taskA, taskB], [taskB])).toEqual([
      taskA,
      taskB,
    ]);
  });
});
