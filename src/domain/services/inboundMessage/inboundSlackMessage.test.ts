import { slackInboundMessageOf } from './inboundSlackMessage';

describe('slackInboundMessageOf', () => {
  it('maps a user message and thread to the inbound shape', () => {
    expect(
      slackInboundMessageOf({
        channelId: 'C1',
        botUserId: 'U0EXAMPLE',
        raw: {
          ts: '1765584000.000000',
          user: 'U1',
          thread_ts: '1765583999.000000',
          text: ' Subject\nBody',
        },
      }),
    ).toEqual({
      messageId: 'C1/1765584000.000000',
      channel: 'slack',
      conversationId: 'C1/1765583999.000000',
      senderAddress: 'slack:U1',
      sentAtIso: '2025-12-13T00:00:00.000Z',
      subject: 'Subject',
      body: ' Subject\nBody',
      labelIds: [],
      isSentByMailbox: false,
    });
  });

  it('rejects bot, subtype, missing-user, and blank messages', () => {
    const raws = [
      { ts: '1', bot_id: 'B1', text: 'x', user: 'U1' },
      { ts: '1', user: 'U0EXAMPLE', text: 'x' },
      { ts: '1', text: 'x' },
      { ts: '1', user: 'U1', subtype: 'message_changed', text: 'x' },
      { ts: '1', user: 'U1', text: '  ' },
    ];
    for (const raw of raws)
      expect(
        slackInboundMessageOf({ channelId: 'C1', botUserId: 'U0EXAMPLE', raw }),
      ).toBeNull();
  });
});
