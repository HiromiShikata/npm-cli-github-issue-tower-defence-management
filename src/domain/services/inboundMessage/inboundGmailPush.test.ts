import {
  addedMessageIdsFromHistory,
  parseGmailPushNotification,
} from './inboundGmailPush';
import type { GmailHistoryRecord } from './inboundGmailPush';

describe('parseGmailPushNotification', () => {
  it.each([
    {
      name: 'valid payload',
      value: { emailAddress: 'user@example.com', historyId: '123' },
      expected: { emailAddress: 'user@example.com', historyId: '123' },
    },
    {
      name: 'numeric history id as sent by Gmail',
      value: { emailAddress: 'user@example.com', historyId: 123 },
      expected: { emailAddress: 'user@example.com', historyId: '123' },
    },
    {
      name: 'invalid base64',
      encoded: 'not-base64-json',
      error: 'invalid Gmail push notification',
    },
    {
      name: 'missing email',
      value: { historyId: '123' },
      error: 'emailAddress',
    },
    {
      name: 'missing history id',
      value: { emailAddress: 'user@example.com' },
      error: 'historyId',
    },
  ])('$name', ({ encoded, value, expected, error }) => {
    const dataBase64 =
      encoded ?? Buffer.from(JSON.stringify(value)).toString('base64');
    if (expected)
      expect(parseGmailPushNotification(dataBase64)).toEqual(expected);
    else expect(() => parseGmailPushNotification(dataBase64)).toThrow(error);
  });
});

describe('addedMessageIdsFromHistory', () => {
  it('deduplicates message ids while preserving history order', () => {
    const history: GmailHistoryRecord[] = [
      { messagesAdded: [{ message: { id: 'm1' } }, { message: { id: 'm2' } }] },
      { messagesAdded: [{ message: { id: 'm1' } }, { message: { id: 'm3' } }] },
      {},
    ];
    expect(addedMessageIdsFromHistory(history)).toEqual(['m1', 'm2', 'm3']);
  });
});
