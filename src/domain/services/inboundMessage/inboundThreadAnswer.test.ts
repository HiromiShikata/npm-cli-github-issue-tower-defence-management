import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundThreadAnswer } from '../../entities/inboundMessage/InboundThreadAnswer';
import {
  inboundThreadAnswerOf,
  isThreadAnsweredAfter,
  mergeInboundThreadAnswers,
} from './inboundThreadAnswer';

const message = (overrides: Partial<InboundMessage>): InboundMessage => ({
  messageId: 'm1',
  channel: 'chat',
  conversationId: 'spaces/A/threads/T1',
  senderAddress: 'users/999',
  senderDisplayName: null,
  sentAtIso: '2026-12-18T10:00:00Z',
  subject: '',
  body: 'reply',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

describe('inboundThreadAnswerOf', () => {
  const cases: {
    name: string;
    message: Partial<InboundMessage>;
    ownerSenderIds: string[];
    expectedThreadKey: string | null;
  }[] = [
    {
      name: 'records a message sent by the mailbox user',
      message: { isSentByMailbox: true, senderAddress: 'users/MAILBOX' },
      ownerSenderIds: [],
      expectedThreadKey: 'spaces/A/threads/T1',
    },
    {
      name: 'records a message from a configured owner sender id',
      message: { senderAddress: 'users/123' },
      ownerSenderIds: ['users/123'],
      expectedThreadKey: 'spaces/A/threads/T1',
    },
    {
      name: 'does not record a message from a sender that is not an owner sender id',
      message: { senderAddress: 'users/999' },
      ownerSenderIds: ['users/123'],
      expectedThreadKey: null,
    },
    {
      name: 'does not record an owner-looking sender when no owner sender ids are configured',
      message: { senderAddress: 'users/123' },
      ownerSenderIds: [],
      expectedThreadKey: null,
    },
  ];
  it.each(cases)(
    '$name',
    ({ message: overrides, ownerSenderIds, expectedThreadKey }) => {
      const answer = inboundThreadAnswerOf(message(overrides), ownerSenderIds);
      expect(answer === null ? null : answer.threadKey).toBe(expectedThreadKey);
    },
  );

  it('uses the sent time of the message as the answered time', () => {
    expect(
      inboundThreadAnswerOf(message({ senderAddress: 'users/123' }), [
        'users/123',
      ]),
    ).toEqual({
      threadKey: 'spaces/A/threads/T1',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
  });
});

describe('mergeInboundThreadAnswers', () => {
  const answerAt = (
    threadKey: string,
    answeredAtIso: string,
  ): InboundThreadAnswer => ({
    threadKey,
    answeredAtIso,
  });
  const cases: {
    name: string;
    existing: InboundThreadAnswer[];
    incoming: InboundThreadAnswer;
    expectedAnsweredAt: Record<string, string>;
  }[] = [
    {
      name: 'adds the first answer of a thread',
      existing: [],
      incoming: answerAt('T1', '2026-12-18T10:00:00Z'),
      expectedAnsweredAt: { T1: '2026-12-18T10:00:00Z' },
    },
    {
      name: 'replaces an older answer of the same thread with the later one',
      existing: [answerAt('T1', '2026-12-18T10:00:00Z')],
      incoming: answerAt('T1', '2026-12-18T11:00:00Z'),
      expectedAnsweredAt: { T1: '2026-12-18T11:00:00Z' },
    },
    {
      name: 'keeps the later stored answer when an earlier one arrives',
      existing: [answerAt('T1', '2026-12-18T11:00:00Z')],
      incoming: answerAt('T1', '2026-12-18T10:00:00Z'),
      expectedAnsweredAt: { T1: '2026-12-18T11:00:00Z' },
    },
    {
      name: 'keeps answers of other threads untouched',
      existing: [answerAt('T2', '2026-12-18T09:00:00Z')],
      incoming: answerAt('T1', '2026-12-18T10:00:00Z'),
      expectedAnsweredAt: {
        T1: '2026-12-18T10:00:00Z',
        T2: '2026-12-18T09:00:00Z',
      },
    },
  ];
  it.each(cases)('$name', ({ existing, incoming, expectedAnsweredAt }) => {
    const merged = mergeInboundThreadAnswers(existing, incoming);
    expect(
      Object.fromEntries(merged.map((a) => [a.threadKey, a.answeredAtIso])),
    ).toEqual(expectedAnsweredAt);
    expect(
      merged.filter((a) => a.threadKey === incoming.threadKey),
    ).toHaveLength(1);
  });
});

describe('isThreadAnsweredAfter', () => {
  const answers: InboundThreadAnswer[] = [
    { threadKey: 'T1', answeredAtIso: '2026-12-18T10:00:00Z' },
  ];
  it.each([
    ['answer later than receipt', 'T1', '2026-12-18T09:59:59Z', true],
    ['answer equal to receipt', 'T1', '2026-12-18T10:00:00Z', false],
    ['answer earlier than receipt', 'T1', '2026-12-18T10:00:01Z', false],
    ['no answer for the thread', 'T2', '2026-12-18T09:00:00Z', false],
  ])('%s', (_label, threadKey, receivedAtIso, expected) => {
    expect(isThreadAnsweredAfter(answers, threadKey, receivedAtIso)).toBe(
      expected,
    );
  });
});
