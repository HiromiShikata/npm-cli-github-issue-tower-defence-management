import {
  inboundTriageRecordsOf,
  inboundWakePendingOf,
} from './inboundRecordsOf';
import { inboundMessageKeyOf } from './inboundTaskComment';
import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type {
  InboundWakeReason,
  InboundMessageSource,
} from '../../entities/inboundMessage/InboundTriageRecord';
import type { InboundMessageOutcome } from '../../usecases/ProcessInboundMessagesUseCase';

const message = (id: string, body = 'body'): InboundMessage => ({
  messageId: id,
  channel: 'slack',
  conversationId: 'C1',
  senderAddress: 'slack:U1',
  sentAtIso: '2026-12-13T00:00:00.000Z',
  subject: 'subject',
  body,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
});
describe('inbound records', () => {
  it('records only triaged outcomes and caps the received body', () => {
    const longBody = 'x'.repeat(4001);
    const messages = [
      message('m1', longBody),
      message('m2'),
      message('m3'),
      message('m4'),
      message('m5'),
      message('m6'),
      message('m7'),
    ];
    const outcomes: InboundMessageOutcome[] = [
      { messageKey: inboundMessageKeyOf(messages[0]), outcome: 'ignored' },
      {
        messageKey: inboundMessageKeyOf(messages[1]),
        outcome: 'recorded',
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
      },
      {
        messageKey: inboundMessageKeyOf(messages[2]),
        outcome: 'actionOnExistingTask',
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
      },
      {
        messageKey: inboundMessageKeyOf(messages[3]),
        outcome: 'taskCreated',
        issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
      },
      {
        messageKey: inboundMessageKeyOf(messages[4]),
        outcome: 'skipped',
        reason: 'skipLabel',
      },
      {
        messageKey: inboundMessageKeyOf(messages[5]),
        outcome: 'failed',
        reason: 'x',
      },
      { messageKey: 'slack:missing', outcome: 'ignored' },
    ];
    const records = inboundTriageRecordsOf({
      outcomes,
      messages,
      recordedAtIso: '2026-12-13T01:00:00.000Z',
    });
    expect(records.map((record) => [record.category, record.issueUrl])).toEqual(
      [
        ['ignore', null],
        ['record', 'https://github.com/example-org/example-tasks/issues/1'],
        ['action', 'https://github.com/example-org/example-tasks/issues/2'],
        ['action', 'https://github.com/example-org/example-tasks/issues/3'],
      ],
    );
    expect(records[0].message.body).toHaveLength(4000);
  });
  it.each([
    {
      name: 'taskCreated',
      outcome: {
        outcome: 'taskCreated' as const,
        issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
      },
      expected: { category: 'action' as const, issueCreatedByTriage: true },
    },
    {
      name: 'actionOnExistingTask',
      outcome: {
        outcome: 'actionOnExistingTask' as const,
        issueUrl: 'https://github.com/example-org/example-tasks/issues/4',
      },
      expected: { category: 'action' as const },
    },
    {
      name: 'threadMatchedWoken',
      outcome: {
        outcome: 'threadMatchedWoken' as const,
        issueUrl: 'https://github.com/example-org/example-tasks/issues/5',
        createdTask: false,
      },
      expected: { category: 'action' as const },
    },
    {
      name: 'ownerReplyTaskRouted',
      outcome: {
        outcome: 'ownerReplyTaskRouted' as const,
        issueUrl: 'https://github.com/example-org/example-tasks/issues/6',
        ownerReplyIssueUrl:
          'https://github.com/example-org/example-tasks/issues/6',
        createdOwnerReplyTask: false,
      },
      expected: { category: 'action' as const },
    },
    {
      name: 'recorded legacy record',
      outcome: {
        outcome: 'recorded' as const,
        issueUrl: 'https://github.com/example-org/example-tasks/issues/7',
      },
      expected: { category: 'record' as const },
    },
  ])(
    'maps $name with the triage-created marker contract',
    ({ outcome, expected }) => {
      const messageValue = message(`marker-${outcome.outcome}`);
      const record = inboundTriageRecordsOf({
        outcomes: [
          {
            messageKey: inboundMessageKeyOf(messageValue),
            ...outcome,
          },
        ],
        messages: [messageValue],
        recordedAtIso: '2026-12-13T01:00:00.000Z',
      })[0];

      expect(record).toEqual({
        recordedAtIso: '2026-12-13T01:00:00.000Z',
        category: expected.category,
        issueUrl:
          outcome.outcome === 'ownerReplyTaskRouted'
            ? outcome.ownerReplyIssueUrl
            : outcome.issueUrl,
        message: messageValue,
        ...(expected.issueCreatedByTriage
          ? { issueCreatedByTriage: true }
          : {}),
      });
    },
  );
  it('maps every waking outcome to its reason and message source', () => {
    const messages = [message('m-1'), message('m-2'), message('m-3')];
    const cases: {
      reason: InboundWakeReason;
      issueUrl: string;
      messageSource: InboundMessageSource;
    }[] = [
      {
        reason: 'actionOnExistingTask',
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        messageSource: {
          channel: 'slack',
          messageId: 'm-1',
          sentAtIso: '2026-12-13T00:00:00.000Z',
        },
      },
      {
        reason: 'threadMatchedWoken',
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        messageSource: {
          channel: 'slack',
          messageId: 'm-2',
          sentAtIso: '2026-12-13T00:00:00.000Z',
        },
      },
      {
        reason: 'ownerReplyTaskRouted',
        issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
        messageSource: {
          channel: 'slack',
          messageId: 'm-3',
          sentAtIso: '2026-12-13T00:00:00.000Z',
        },
      },
    ];
    const outcomes: InboundMessageOutcome[] = [
      {
        messageKey: inboundMessageKeyOf(messages[0]),
        outcome: 'actionOnExistingTask',
        issueUrl: cases[0].issueUrl,
      },
      {
        messageKey: inboundMessageKeyOf(messages[1]),
        outcome: 'threadMatchedWoken',
        issueUrl: cases[1].issueUrl,
        createdTask: false,
      },
      {
        messageKey: inboundMessageKeyOf(messages[2]),
        outcome: 'ownerReplyTaskRouted',
        issueUrl: cases[2].issueUrl,
        ownerReplyIssueUrl: cases[2].issueUrl,
        createdOwnerReplyTask: false,
      },
    ];
    expect(
      inboundWakePendingOf({
        outcomes,
        messages,
        recordedAtIso: '2026-12-13T01:00:00.000Z',
      }),
    ).toEqual(
      cases.map(({ reason, issueUrl, messageSource }) => ({
        issueUrl,
        recordedAtIso: '2026-12-13T01:00:00.000Z',
        reason,
        messageSource,
      })),
    );
  });

  it('does not add a pending entry for non-waking outcomes', () => {
    const messageValue = message('m8');
    const outcomes: InboundMessageOutcome[] = [
      {
        messageKey: inboundMessageKeyOf(messageValue),
        outcome: 'recordedToDigest',
        issueUrl: 'https://github.com/o/r/issues/9',
      },
    ];
    expect(
      inboundWakePendingOf({
        outcomes,
        messages: [messageValue],
        recordedAtIso: '2026-12-15T01:00:00.000Z',
      }),
    ).toEqual([]);
  });

  it('records a destination-free record without waking an issue', () => {
    const messageValue = message('m8');
    const outcomes: InboundMessageOutcome[] = [
      {
        messageKey: inboundMessageKeyOf(messageValue),
        outcome: 'recordedToDigest',
        issueUrl: 'https://github.com/o/r/issues/9',
      },
    ];
    expect(
      inboundTriageRecordsOf({
        outcomes,
        messages: [messageValue],
        recordedAtIso: '2026-12-15T01:00:00.000Z',
      }),
    ).toEqual([
      {
        recordedAtIso: '2026-12-15T01:00:00.000Z',
        category: 'record',
        issueUrl: null,
        message: messageValue,
      },
    ]);
    expect(
      inboundWakePendingOf({
        outcomes,
        recordedAtIso: '2026-12-15T01:00:00.000Z',
      }),
    ).toEqual([]);
  });

  it('records an unmarked thread match as an action on its candidate issue', () => {
    const messageValue = message('m9');
    const issueUrl = 'https://github.com/o/r/issues/10';
    const outcomes: InboundMessageOutcome[] = [
      {
        messageKey: inboundMessageKeyOf(messageValue),
        outcome: 'threadMatchedWoken',
        issueUrl,
        createdTask: false,
      },
    ];

    expect(
      inboundTriageRecordsOf({
        outcomes,
        messages: [messageValue],
        recordedAtIso: '2026-12-25T00:00:00Z',
      }).map((record) => [record.category, record.issueUrl]),
    ).toEqual([['action', issueUrl]]);
  });

  it('records the original triage category when work-need changed it', () => {
    const messageValue = message('m10');
    const issueUrl = 'https://github.com/o/r/issues/10';
    const record = inboundTriageRecordsOf({
      outcomes: [
        {
          messageKey: inboundMessageKeyOf(messageValue),
          outcome: 'taskCreated',
          issueUrl,
          triageCategoryBeforeWorkNeed: 'ignore',
        },
      ],
      messages: [messageValue],
      recordedAtIso: '2026-12-31T00:00:00Z',
    })[0];

    expect(record).toEqual({
      recordedAtIso: '2026-12-31T00:00:00Z',
      category: 'action',
      issueUrl,
      issueCreatedByTriage: true,
      message: messageValue,
      triageCategoryBeforeWorkNeed: 'ignore',
    });

    const recordWithoutOriginalCategory = inboundTriageRecordsOf({
      outcomes: [
        {
          messageKey: inboundMessageKeyOf(messageValue),
          outcome: 'taskCreated',
          issueUrl,
        },
      ],
      messages: [messageValue],
      recordedAtIso: '2026-12-31T00:00:00Z',
    })[0];

    expect(Object.keys(recordWithoutOriginalCategory)).not.toContain(
      'triageCategoryBeforeWorkNeed',
    );
  });
});
