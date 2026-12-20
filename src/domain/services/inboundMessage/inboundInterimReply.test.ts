import type { InboundInterimReplyPending } from '../../entities/inboundMessage/InboundInterimReply';
import {
  inboundInterimReplyNoticeBodyOf,
  inboundInterimReplyScheduleOf,
  interimReplyDecisionOf,
  interimReplyTimerDryRunOf,
  splitInterimReplyDue,
  upsertInboundInterimReplyPending,
} from './inboundInterimReply';

const validInput = {
  issueUrl: 'https://github.com/o/r/issues/12',
  threadKey: 'spaces/A/threads/T1',
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: '2026-12-18T13:00:00Z',
};

const pendingOf = (
  issueUrl: string,
  threadKey: string,
  dueAtIso = '2026-12-18T13:00:00Z',
): InboundInterimReplyPending => ({
  issueUrl,
  threadKey,
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso,
});

describe('inboundInterimReplyScheduleOf', () => {
  it.each([
    ['without a message source', {}, { ...validInput }],
    [
      'with a message source',
      { messageSource: { channel: 'gmail', messageId: 'm-1' } },
      { ...validInput, messageSource: { channel: 'gmail', messageId: 'm-1' } },
    ],
  ])('returns the entry %s', (_name, source, expected) => {
    expect(inboundInterimReplyScheduleOf({ ...validInput, ...source })).toEqual(
      expected,
    );
  });

  it.each([
    ['issueUrl', { issueUrl: 'https://github.com/o/r/pull/12' }],
    ['issueUrl', { issueUrl: 'not a url' }],
    ['issueUrl', { issueUrl: 'https://github.com/o/r/issues/abc' }],
    ['threadKey', { threadKey: '' }],
    ['receivedAtIso', { receivedAtIso: 'yesterday' }],
    ['dueAtIso', { dueAtIso: '2026-02-30T00:00:00Z' }],
    ['dueAtIso', { dueAtIso: '' }],
  ])('rejects an invalid %s and names it in the error', (field, override) => {
    expect(() =>
      inboundInterimReplyScheduleOf({ ...validInput, ...override }),
    ).toThrow(field);
  });
});

describe('upsertInboundInterimReplyPending', () => {
  const cases: {
    name: string;
    entries: InboundInterimReplyPending[];
    entry: InboundInterimReplyPending;
    expectedDueByKey: Record<string, string>;
  }[] = [
    {
      name: 'adds an entry to an empty list',
      entries: [],
      entry: pendingOf(
        'https://github.com/o/r/issues/1',
        '42',
        '2026-12-18T13:00:00Z',
      ),
      expectedDueByKey: {
        'https://github.com/o/r/issues/1|42': '2026-12-18T13:00:00Z',
      },
    },
    {
      name: 'replaces the entry with the same issue URL and thread key',
      entries: [
        pendingOf(
          'https://github.com/o/r/issues/1',
          '42',
          '2026-12-18T13:00:00Z',
        ),
      ],
      entry: pendingOf(
        'https://github.com/o/r/issues/1',
        '42',
        '2026-12-18T14:00:00Z',
      ),
      expectedDueByKey: {
        'https://github.com/o/r/issues/1|42': '2026-12-18T14:00:00Z',
      },
    },
    {
      name: 'keeps the entry of the same issue with another thread key',
      entries: [
        pendingOf(
          'https://github.com/o/r/issues/1',
          '42',
          '2026-12-18T13:00:00Z',
        ),
      ],
      entry: pendingOf(
        'https://github.com/o/r/issues/1',
        '4242',
        '2026-12-18T14:00:00Z',
      ),
      expectedDueByKey: {
        'https://github.com/o/r/issues/1|42': '2026-12-18T13:00:00Z',
        'https://github.com/o/r/issues/1|4242': '2026-12-18T14:00:00Z',
      },
    },
    {
      name: 'keeps the entry of another issue with the same thread key',
      entries: [
        pendingOf(
          'https://github.com/o/r/issues/2',
          '42',
          '2026-12-18T13:00:00Z',
        ),
      ],
      entry: pendingOf(
        'https://github.com/o/r/issues/1',
        '42',
        '2026-12-18T14:00:00Z',
      ),
      expectedDueByKey: {
        'https://github.com/o/r/issues/2|42': '2026-12-18T13:00:00Z',
        'https://github.com/o/r/issues/1|42': '2026-12-18T14:00:00Z',
      },
    },
  ];
  it.each(cases)('$name', ({ entries, entry, expectedDueByKey }) => {
    const result = upsertInboundInterimReplyPending(entries, entry);
    expect(
      Object.fromEntries(
        result.map((e) => [`${e.issueUrl}|${e.threadKey}`, e.dueAtIso]),
      ),
    ).toEqual(expectedDueByKey);
    expect(result).toHaveLength(Object.keys(expectedDueByKey).length);
  });
});

describe('splitInterimReplyDue', () => {
  it.each([
    ['due before now', '2026-12-18T12:59:59Z', true],
    ['due exactly at now', '2026-12-18T13:00:00Z', true],
    ['due after now', '2026-12-18T13:00:01Z', false],
  ])('%s is due: %p', (_label, dueAtIso, expectedDue) => {
    const entry = pendingOf('https://github.com/o/r/issues/1', 'T1', dueAtIso);
    const split = splitInterimReplyDue([entry], '2026-12-18T13:00:00Z');
    expect(split.due).toEqual(expectedDue ? [entry] : []);
    expect(split.notDue).toEqual(expectedDue ? [] : [entry]);
  });
});

const dueCommentTemplate =
  'Interim reply due at {dueAtIso}; no owner reply in the thread yet.';

describe('inboundInterimReplyNoticeBodyOf', () => {
  it('states the due time and the follow-up in the expected wording', () => {
    expect(
      inboundInterimReplyNoticeBodyOf(
        '2026-12-18T13:00:00Z',
        dueCommentTemplate,
      ),
    ).toBe(
      'Interim reply due at 2026-12-18T13:00:00Z; no owner reply in the thread yet.',
    );
  });
});

describe('interimReplyDecisionOf', () => {
  const awaitingOwner = { status: 'Awaiting Owner', isClosed: false };
  const cases: {
    name: string;
    answeredAfterReceipt: boolean;
    issue: { status: string | null; isClosed: boolean } | null;
    expected: unknown;
  }[] = [
    {
      name: 'removes without a write when the thread was answered after receipt',
      answeredAfterReceipt: true,
      issue: awaitingOwner,
      expected: { kind: 'remove', reason: 'answered' },
    },
    {
      name: 'removes when the issue is not found',
      answeredAfterReceipt: false,
      issue: null,
      expected: { kind: 'remove', reason: 'closedOrNotFound' },
    },
    {
      name: 'removes when the issue is closed even in Awaiting Owner',
      answeredAfterReceipt: false,
      issue: { status: 'Awaiting Owner', isClosed: true },
      expected: { kind: 'remove', reason: 'closedOrNotFound' },
    },
    {
      name: 'posts a notice when the issue is in Awaiting Owner',
      answeredAfterReceipt: false,
      issue: awaitingOwner,
      expected: { kind: 'postNotice' },
    },
    {
      name: 'retains the entry while the issue is in Preparation',
      answeredAfterReceipt: false,
      issue: { status: 'Preparation', isClosed: false },
      expected: { kind: 'retain', reason: 'preparation' },
    },
    ...(
      [
        'Todo by human',
        'In Tmux by human',
        'Done',
        'Awaiting Workspace',
        null,
      ] as const
    ).map((status) => ({
      name: `removes without a write for status ${String(status)}`,
      answeredAfterReceipt: false,
      issue: { status, isClosed: false },
      expected: { kind: 'remove', reason: 'otherStatus' },
    })),
  ];
  it.each(cases)('$name', ({ answeredAfterReceipt, issue, expected }) => {
    expect(interimReplyDecisionOf({ answeredAfterReceipt, issue })).toEqual(
      expected,
    );
  });
});

describe('interimReplyTimerDryRunOf', () => {
  it.each([
    ['live configured and no dry-run flag', false, true, false],
    ['live not configured and no dry-run flag', false, false, true],
    ['live configured and a dry-run flag', true, true, true],
    ['live not configured and a dry-run flag', true, false, true],
  ])('%s', (_label, dryRunGiven, liveConfigured, expected) => {
    expect(interimReplyTimerDryRunOf({ dryRunGiven, liveConfigured })).toBe(
      expected,
    );
  });
});
