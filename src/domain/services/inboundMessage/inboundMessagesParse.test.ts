import { parseInboundMessages } from './inboundMessagesParse';

const valid = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 't1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 's',
  body: 'b',
  labelIds: ['INBOX'],
  isSentByMailbox: false,
};

describe('parseInboundMessages', () => {
  it('returns typed messages for a valid array', () => {
    expect(parseInboundMessages([valid])).toEqual([valid]);
  });

  it('preserves a sender display name supplied by the message payload', () => {
    const senderDisplayName = '山田 太郎';

    expect(parseInboundMessages([{ ...valid, senderDisplayName }])).toEqual([
      { ...valid, senderDisplayName },
    ]);
  });

  it('uses null when sender display name is absent from the message payload', () => {
    const messageWithoutDisplayName = Object.fromEntries(
      Object.entries(valid).filter(([key]) => key !== 'senderDisplayName'),
    );

    expect(() =>
      parseInboundMessages([messageWithoutDisplayName]),
    ).not.toThrow();
    expect(parseInboundMessages([messageWithoutDisplayName])).toEqual([
      { ...messageWithoutDisplayName, senderDisplayName: null },
    ]);
  });

  it.each([
    { name: 'not an array', raw: {}, message: 'messages must be an array' },
    {
      name: 'item not an object',
      raw: ['x'],
      message: 'messages[0] must be an object',
    },
    {
      name: 'unknown channel',
      raw: [{ ...valid, channel: 'sms' }],
      message: 'messages[0].channel must be one of gmail, chat, slack',
    },
    {
      name: 'non-string label',
      raw: [{ ...valid, labelIds: [1] }],
      message: 'messages[0].labelIds must be an array of strings',
    },
    {
      name: 'isSentByMailbox not boolean',
      raw: [{ ...valid, isSentByMailbox: 'no' }],
      message: 'messages[0].isSentByMailbox must be a boolean',
    },
    {
      name: 'missing message id',
      raw: [{ ...valid, messageId: undefined }],
      message: 'messages[0].messageId must be a string',
    },
  ])('rejects $name', ({ raw, message }) => {
    expect(() => parseInboundMessages(raw)).toThrow(message);
  });
});
