import { hasSentRecordOfConversation } from './inboundSentRecord';

describe('hasSentRecordOfConversation', () => {
  it.each([
    {
      name: 'accepts a matching sent-record table',
      text: [
        '| スレッド | a1b2c3d4e5f60002 |',
        '| 送信 | 2026-12-18T15:46:46Z、Gmail ID a1b2c3d4e5f60001 |',
      ].join('\n'),
      conversationId: 'a1b2c3d4e5f60002',
      expected: true,
    },
    {
      name: 'rejects a different conversation',
      text: [
        '| スレッド | different-thread |',
        '| 送信 | 2026-12-18T15:46:46Z、Gmail ID a1b2c3d4e5f60001 |',
      ].join('\n'),
      conversationId: 'a1b2c3d4e5f60002',
      expected: false,
    },
    {
      name: 'rejects an empty or other thread cell',
      text: [
        '| スレッド |   |',
        '| 送信 | 2026-12-18T15:46:46Z、Gmail ID a1b2c3d4e5f60001 |',
        '| スレッド | other-thread |',
      ].join('\n'),
      conversationId: 'a1b2c3d4e5f60002',
      expected: false,
    },
    {
      name: 'rejects a sent row without a sixteen-hexadecimal Gmail id',
      text: [
        '| スレッド | a1b2c3d4e5f60002 |',
        '| 送信 | 2026-12-18T15:46:46Z、Gmail ID not-a-gmail-id |',
      ].join('\n'),
      conversationId: 'a1b2c3d4e5f60002',
      expected: false,
    },
    {
      name: 'rejects prose that only quotes both ids',
      text: [
        '同じスレッドで当社が 2026-12-18T15:46:46Z に送ったメール（Gmail ID a1b2c3d4e5f60001）を記録した。',
        '- スレッド ID: a1b2c3d4e5f60002',
      ].join('\n'),
      conversationId: 'a1b2c3d4e5f60002',
      expected: false,
    },
  ])('$name', ({ text, conversationId, expected }) => {
    expect(hasSentRecordOfConversation(text, conversationId)).toBe(expected);
  });
});
