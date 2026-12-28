import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  eligibleCandidatesOf,
  findSingleThreadMatchedTask,
  isThreadMatchWithDifferentPlatformIdentifiers,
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
  issueUrl: 'https://example.atlassian.net/browse/PROJ-374',
  title: 'A',
};
const taskB: CandidateTask = {
  issueUrl: 'https://example.atlassian.net/browse/OTHER-9',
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

describe('isThreadMatchWithDifferentPlatformIdentifiers', () => {
  it.each([
    {
      name: 'does not exclude a member number quoted by the message',
      taskBody: '案件 S32081',
      messageBody: '会員番号 12345678',
      expected: false,
    },
    {
      name: 'does not exclude an account number quoted by the message',
      taskBody: '案件 S32081',
      messageBody: '口座番号 1234567',
      expected: false,
    },
    {
      name: 'does not exclude when both labeled identifiers are numeric',
      taskBody: '注文番号 123456789',
      messageBody: '注文番号 987654321',
      expected: false,
    },
    {
      name: 'excludes different platform deal identifiers',
      taskBody: '案件 S32081',
      messageBody: '案件 S30554',
      expected: true,
    },
    {
      name: 'does not exclude the same platform deal identifier',
      taskBody: '案件 S32081',
      messageBody: '案件 S32081',
      expected: false,
    },
    {
      name: 'excludes codes with the same label and leading letter kind',
      taskBody: '案件ID：S20002',
      messageBody: '案件ID：S10001',
      expected: true,
    },
    {
      name: 'keeps a code with the same label and leading letter kind',
      taskBody: '案件ID：S10001',
      messageBody: '案件ID：S10001',
      expected: false,
    },
    {
      name: 'keeps codes with different labels even when both are alphanumeric',
      taskBody: '取引 S10001',
      messageBody: '注文 AB123456',
      expected: false,
    },
    {
      name: 'keeps a message without a labeled alphanumeric code',
      taskBody: '案件ID：S10001',
      messageBody: '返信本文です',
      expected: false,
    },
    {
      name: 'keeps a task without a labeled alphanumeric code',
      taskBody: '交渉ルームのタスク',
      messageBody: '案件ID：S10001',
      expected: false,
    },
  ])('$name', ({ taskBody, messageBody, expected }) => {
    expect(
      isThreadMatchWithDifferentPlatformIdentifiers(
        { ...message, body: messageBody },
        { ...taskA, body: taskBody },
      ),
    ).toBe(expected);
  });
});

describe('mergeCandidateTasks', () => {
  it('keeps one entry per issue URL in first-seen order', () => {
    expect(mergeCandidateTasks([taskA, taskB], [taskB])).toEqual([
      taskA,
      taskB,
    ]);
  });

  it('unions the matched keys of one issue URL found by several searches', () => {
    expect(
      mergeCandidateTasks(
        [{ ...taskA, matchedKeys: ['first-key'] }],
        [{ ...taskA, matchedKeys: ['second-key', 'first-key'] }],
        [taskB],
      ),
    ).toEqual([{ ...taskA, matchedKeys: ['first-key', 'second-key'] }, taskB]);
  });
});

describe('eligibleCandidatesOf', () => {
  const candidate = (
    issueKey: string,
    title: string,
    body?: string,
  ): CandidateTask => ({
    issueUrl: `https://example.atlassian.net/browse/${issueKey}`,
    title,
    ...(body === undefined ? {} : { body }),
  });

  it.each([
    {
      name: 'key only in title is eligible',
      trackerKey: 'PROJ-374',
      candidates: [candidate('PROJ-374', 'PROJ-374 task')],
      expected: [candidate('PROJ-374', 'PROJ-374 task')],
    },
    {
      name: 'key only as a view URL in body is eligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-374',
          'Task',
          'https://example.backlog.com/view/PROJ-374',
        ),
      ],
      expected: [
        candidate(
          'PROJ-374',
          'Task',
          'https://example.backlog.com/view/PROJ-374',
        ),
      ],
    },
    {
      name: 'view URL followed by an ASCII full stop is eligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-374',
          'sample task',
          'see https://example.backlog.com/view/PROJ-374.',
        ),
      ],
      expected: [
        candidate(
          'PROJ-374',
          'sample task',
          'see https://example.backlog.com/view/PROJ-374.',
        ),
      ],
    },
    {
      name: 'view URL followed by an ideographic full stop is eligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-374',
          'sample task',
          'see https://example.backlog.com/view/PROJ-374。',
        ),
      ],
      expected: [
        candidate(
          'PROJ-374',
          'sample task',
          'see https://example.backlog.com/view/PROJ-374。',
        ),
      ],
    },
    {
      name: 'view URL followed by a comma is eligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-374',
          'sample task',
          'see https://example.backlog.com/view/PROJ-374,',
        ),
      ],
      expected: [
        candidate(
          'PROJ-374',
          'sample task',
          'see https://example.backlog.com/view/PROJ-374,',
        ),
      ],
    },
    {
      name: 'different view URL followed by an ASCII full stop is ineligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'OTHER-9',
          'sample task',
          'see https://example.backlog.com/view/OTHER-9.',
        ),
      ],
      expected: [],
    },
    {
      name: 'key only as plain text in body is ineligible',
      trackerKey: 'PROJ-374',
      candidates: [candidate('PROJ-374', 'Task', 'body mentions PROJ-374')],
      expected: [],
    },
    {
      name: 'different tracker key URL in body makes the candidate ineligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'OTHER-9',
          'Task',
          'https://example.backlog.com/view/PROJ-374 https://example.backlog.com/view/OTHER-9',
        ),
      ],
      expected: [],
    },
    {
      name: 'title key makes a candidate eligible despite a different tracker key URL',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-374',
          'PROJ-374 task',
          'https://example.backlog.com/view/PROJ-374 https://example.backlog.com/view/OTHER-9',
        ),
      ],
      expected: [
        candidate(
          'PROJ-374',
          'PROJ-374 task',
          'https://example.backlog.com/view/PROJ-374 https://example.backlog.com/view/OTHER-9',
        ),
      ],
    },
    {
      name: 'standalone key number in the title makes mixed tracker URLs eligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'OTHER-9',
          'PR374 high / review needed',
          'https://example.backlog.com/view/PROJ-374 https://example.backlog.com/view/OTHER-9',
        ),
      ],
      expected: [
        candidate(
          'OTHER-9',
          'PR374 high / review needed',
          'https://example.backlog.com/view/PROJ-374 https://example.backlog.com/view/OTHER-9',
        ),
      ],
    },
    {
      name: 'mixed tracker URLs stay ineligible when the title lacks the key number',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'OTHER-9',
          'PR review needed',
          'https://example.backlog.com/view/PROJ-374 https://example.backlog.com/view/OTHER-9',
        ),
      ],
      expected: [],
    },
    {
      name: 'a key number inside longer numbers does not make mixed tracker URLs eligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'OTHER-9',
          'PR1374 high / 3741 review needed',
          'https://example.backlog.com/view/PROJ-374 https://example.backlog.com/view/OTHER-9',
        ),
      ],
      expected: [],
    },
    {
      name: 'only a different tracker key view URL in body is ineligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'OTHER-9',
          'Task',
          'https://example.backlog.com/view/OTHER-9',
        ),
      ],
      expected: [],
    },
    {
      name: 'a longer tracker key URL final segment is ineligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-3745',
          'Task',
          'https://example.backlog.com/view/PROJ-3745',
        ),
      ],
      expected: [],
    },
    {
      name: 'a key followed by notes in the URL path is ineligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate('PROJ-374', 'Task', 'https://example.com/PROJ-374/notes'),
      ],
      expected: [],
    },
    {
      name: 'plain text of a different key is ignored beside a matching URL',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-374',
          'Task',
          'https://example.backlog.com/view/PROJ-374 and OTHER-9',
        ),
      ],
      expected: [
        candidate(
          'PROJ-374',
          'Task',
          'https://example.backlog.com/view/PROJ-374 and OTHER-9',
        ),
      ],
    },
    {
      name: 'a matching URL with a trailing slash and query string is eligible',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate(
          'PROJ-374',
          'Task',
          'https://example.backlog.com/view/PROJ-374/?x=1',
        ),
      ],
      expected: [
        candidate(
          'PROJ-374',
          'Task',
          'https://example.backlog.com/view/PROJ-374/?x=1',
        ),
      ],
    },
    {
      name: 'null key returns all candidates unchanged',
      trackerKey: null,
      candidates: [
        candidate('OTHER-9', 'Unrelated'),
        candidate('PROJ-374', 'Another'),
      ],
      expected: [
        candidate('OTHER-9', 'Unrelated'),
        candidate('PROJ-374', 'Another'),
      ],
    },
    {
      name: 'keeps matching candidates in their original order',
      trackerKey: 'PROJ-374',
      candidates: [
        candidate('PROJ-374', 'PROJ-374 first'),
        candidate(
          'OTHER-9',
          'other',
          'https://example.backlog.com/view/PROJ-374',
        ),
        candidate('OTHER-9', 'OTHER-9'),
      ],
      expected: [
        candidate('PROJ-374', 'PROJ-374 first'),
        candidate(
          'OTHER-9',
          'other',
          'https://example.backlog.com/view/PROJ-374',
        ),
      ],
    },
  ])('$name', ({ trackerKey, candidates, expected }) => {
    expect(eligibleCandidatesOf(trackerKey, candidates)).toEqual(expected);
  });

  it.each([
    {
      name: 'view URL followed directly by Japanese text is eligible',
      body: '対応は https://example.backlog.com/view/PROJ-374の件です',
      expectedEligible: true,
    },
    {
      name: 'view URL followed directly by a full-width comma is eligible',
      body: '次は https://example.backlog.com/view/PROJ-374、確認',
      expectedEligible: true,
    },
  ])('$name', ({ body, expectedEligible }) => {
    const candidates = [candidate('PROJ-374', 'sample task', body)];

    expect(eligibleCandidatesOf('PROJ-374', candidates)).toEqual(
      expectedEligible ? candidates : [],
    );
  });
});
