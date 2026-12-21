import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  eligibleCandidatesOf,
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

describe('eligibleCandidatesOf', () => {
  const candidate = (
    issueNumber: number,
    title: string,
    body?: string,
  ): CandidateTask => ({
    issueUrl: `https://github.com/o/r/issues/${issueNumber}`,
    title,
    ...(body === undefined ? {} : { body }),
  });

  it.each([
    {
      name: 'returns all candidates unchanged for an unkeyed message',
      trackerKey: null,
      candidates: [candidate(1, 'Unrelated'), candidate(2, 'Another')],
      expected: [candidate(1, 'Unrelated'), candidate(2, 'Another')],
    },
    {
      name: 'keeps a candidate whose title contains the key',
      trackerKey: 'PROJECTA-374',
      candidates: [candidate(1, 'PROJECTA-374 task')],
      expected: [candidate(1, 'PROJECTA-374 task')],
    },
    {
      name: 'keeps a candidate whose body contains the key',
      trackerKey: 'PROJECTA-374',
      candidates: [candidate(1, 'Task', 'body mentions PROJECTA-374 here')],
      expected: [candidate(1, 'Task', 'body mentions PROJECTA-374 here')],
    },
    {
      name: 'drops a candidate with a different title and no body',
      trackerKey: 'PROJECTA-374',
      candidates: [candidate(1, 'PROJECTA-369 task')],
      expected: [],
    },
    {
      name: 'drops a candidate whose body contains only a longer key',
      trackerKey: 'PROJECTA-374',
      candidates: [candidate(1, 'Task', 'PROJECTA-3745')],
      expected: [],
    },
    {
      name: 'drops a candidate whose body contains a prefixed key',
      trackerKey: 'PROJECTA-374',
      candidates: [candidate(1, 'Task', 'XPROJECTA-374')],
      expected: [],
    },
    {
      name: 'finds a key after the first 200 body characters',
      trackerKey: 'PROJECTA-374',
      candidates: [candidate(1, 'Task', `${'x'.repeat(500)} PROJECTA-374`)],
      expected: [candidate(1, 'Task', `${'x'.repeat(500)} PROJECTA-374`)],
    },
    {
      name: 'keeps matching candidates in their original order',
      trackerKey: 'PROJECTA-374',
      candidates: [
        candidate(1, 'PROJECTA-374 first'),
        candidate(2, 'other', 'PROJECTA-374 second'),
        candidate(3, 'PROJECTA-369'),
      ],
      expected: [
        candidate(1, 'PROJECTA-374 first'),
        candidate(2, 'other', 'PROJECTA-374 second'),
      ],
    },
  ])('$name', ({ trackerKey, candidates, expected }) => {
    expect(eligibleCandidatesOf(trackerKey, candidates)).toEqual(expected);
  });
});
