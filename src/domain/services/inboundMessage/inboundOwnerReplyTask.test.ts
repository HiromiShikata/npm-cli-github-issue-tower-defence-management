import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  inboundIssueRepositoryOf,
  inboundOwnerReplyMarkerOf,
  inboundOwnerReplyTaskBodyOf,
  inboundOwnerReplyTaskOf,
  isInboundOwnerHeldStatus,
} from './inboundOwnerReplyTask';

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-18T01:02:03Z',
  subject: 'Please answer',
  body: 'Could you reply by Friday?',
  labelIds: [],
  isSentByMailbox: false,
};

const candidateWithSummary = (
  issueUrl: string,
  summary: string | undefined,
  body?: string,
): CandidateTask => ({
  issueUrl,
  title: 'owner reply',
  ...(summary === undefined ? {} : { summary }),
  ...(body === undefined ? {} : { body }),
});

const ownerReplyBodyNote = 'Owner reply task body note for tests.';

describe('inboundOwnerReplyMarkerOf', () => {
  it('builds the exact marker comment for a thread key', () => {
    expect(inboundOwnerReplyMarkerOf('42')).toBe(
      '<!-- inbound-owner-reply-thread: 42 -->',
    );
  });
});

describe('inboundOwnerReplyTaskOf', () => {
  const cases: {
    name: string;
    threadKey: string;
    candidates: CandidateTask[];
    expectedIssueUrl: string | null;
  }[] = [
    {
      name: 'finds the candidate whose summary carries the marker of the same thread',
      threadKey: '42',
      candidates: [
        candidateWithSummary(
          'https://github.com/o/r/issues/7',
          inboundOwnerReplyMarkerOf('42'),
        ),
      ],
      expectedIssueUrl: 'https://github.com/o/r/issues/7',
    },
    {
      name: 'does not match a marker of a longer thread key (4242 is not 42)',
      threadKey: '42',
      candidates: [
        candidateWithSummary(
          'https://github.com/o/r/issues/8',
          inboundOwnerReplyMarkerOf('4242'),
        ),
      ],
      expectedIssueUrl: null,
    },
    {
      name: 'matches the longer thread key itself when it is asked for',
      threadKey: '4242',
      candidates: [
        candidateWithSummary(
          'https://github.com/o/r/issues/8',
          inboundOwnerReplyMarkerOf('4242'),
        ),
      ],
      expectedIssueUrl: 'https://github.com/o/r/issues/8',
    },
    {
      name: 'picks the exact thread when both 42 and 4242 candidates are present',
      threadKey: '42',
      candidates: [
        candidateWithSummary(
          'https://github.com/o/r/issues/8',
          inboundOwnerReplyMarkerOf('4242'),
        ),
        candidateWithSummary(
          'https://github.com/o/r/issues/7',
          inboundOwnerReplyMarkerOf('42'),
        ),
      ],
      expectedIssueUrl: 'https://github.com/o/r/issues/7',
    },
    {
      name: 'ignores a candidate without a summary',
      threadKey: '42',
      candidates: [
        candidateWithSummary('https://github.com/o/r/issues/9', undefined),
      ],
      expectedIssueUrl: null,
    },
    {
      name: 'returns null when there are no candidates',
      threadKey: '42',
      candidates: [],
      expectedIssueUrl: null,
    },
    {
      name: 'returns null when neither the summary nor the body carries the marker of the thread',
      threadKey: 'thread-1',
      candidates: [
        candidateWithSummary(
          'https://github.com/o/r/issues/11',
          'Synthetic summary without any marker.',
          `${inboundOwnerReplyMarkerOf('4242')}\n\nSynthetic body of another thread.`,
        ),
      ],
      expectedIssueUrl: null,
    },
  ];
  it.each(cases)('$name', ({ threadKey, candidates, expectedIssueUrl }) => {
    const found = inboundOwnerReplyTaskOf(candidates, threadKey);
    expect(found === null ? null : found.issueUrl).toBe(expectedIssueUrl);
  });

  it('finds the owner-reply task whose body carries the marker when its summary is a goal section without the marker', () => {
    const candidate = candidateWithSummary(
      'https://github.com/o/r/issues/10',
      '- Synthetic goal bullet',
      [
        inboundOwnerReplyMarkerOf('thread-1'),
        '',
        'Synthetic message text.',
        '',
        '## ゴール',
        '',
        '- Synthetic goal bullet',
      ].join('\n'),
    );
    expect(inboundOwnerReplyTaskOf([candidate], 'thread-1')).toBe(candidate);
  });
});

describe('inboundOwnerReplyTaskBodyOf', () => {
  const body = inboundOwnerReplyTaskBodyOf({
    threadKey: 'thread-1',
    ownerHeldIssueUrl: 'https://github.com/o/r/issues/3',
    message,
    bodyNote: ownerReplyBodyNote,
  });

  it('starts with the marker line so that the task search summary carries it', () => {
    expect(body.split('\n')[0]).toBe(inboundOwnerReplyMarkerOf('thread-1'));
  });

  it.each([
    ['the recorded owner-held issue URL', 'https://github.com/o/r/issues/3'],
    ['the sender address', 'sender@example.com'],
    ['the received time in UTC ISO-8601', '2026-12-18T01:02:03Z'],
    ['the message reference of its channel', 'gmail:m1'],
    ['the required instruction line', ownerReplyBodyNote],
  ])('contains %s', (_label, expectedText) => {
    expect(body).toContain(expectedText);
  });
});

describe('isInboundOwnerHeldStatus', () => {
  it.each([
    ['Todo by human', true],
    ['In Tmux by human', true],
    ['Awaiting Owner', false],
    ['Awaiting Workspace', false],
    ['Preparation', false],
    ['Done', false],
    ['Todo', false],
    [null, false],
  ])('status %p is owner-held: %p', (status, expected) => {
    expect(isInboundOwnerHeldStatus(status)).toBe(expected);
  });
});

describe('inboundIssueRepositoryOf', () => {
  it.each([
    ['https://github.com/o/r/issues/1', 'o/r'],
    [
      'https://github.com/example-org/example-tasks/issues/250',
      'example-org/example-tasks',
    ],
    ['https://github.com/o/r/pull/1', null],
    ['https://example.com/o/r/issues/1', null],
    ['not a url', null],
  ])('derives the repository of %p as %p', (issueUrl, expected) => {
    if (expected === null) {
      expect(() => inboundIssueRepositoryOf(issueUrl)).toThrow();
      return;
    }
    expect(inboundIssueRepositoryOf(issueUrl)).toBe(expected);
  });
});
