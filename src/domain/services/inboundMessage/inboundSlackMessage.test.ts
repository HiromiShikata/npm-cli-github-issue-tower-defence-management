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

  it('skips only own bot, system subtype, and blank messages', () => {
    const raws = [
      { ts: '1', bot_id: 'B1', user: 'U0EXAMPLE', text: 'x' },
      { ts: '2', user: 'U1', subtype: 'channel_join', text: 'x' },
      { ts: '3', user: 'U1', subtype: 'channel_leave', text: 'x' },
      { ts: '4', user: 'U1', subtype: 'channel_topic', text: 'x' },
      { ts: '5', user: 'U1', subtype: 'channel_purpose', text: 'x' },
      { ts: '6', user: 'U1', subtype: 'channel_name', text: 'x' },
      { ts: '7', user: 'U1', subtype: 'channel_archive', text: 'x' },
      { ts: '8', user: 'U1', subtype: 'channel_unarchive', text: 'x' },
      { ts: '9', user: 'U1', subtype: 'bot_add', text: 'x' },
      { ts: '10', user: 'U1', subtype: 'bot_remove', text: 'x' },
      { ts: '11', user: 'U1', subtype: 'pinned_item', text: 'x' },
      { ts: '12', user: 'U1', subtype: 'unpinned_item', text: 'x' },
      { ts: '13', user: 'U1', subtype: 'message_changed', text: 'x' },
      { ts: '14', user: 'U1', subtype: 'message_deleted', text: 'x' },
      { ts: '15', user: 'U1', text: '  ' },
    ];
    for (const raw of raws)
      expect(
        slackInboundMessageOf({ channelId: 'C1', botUserId: 'U0EXAMPLE', raw }),
      ).toBeNull();
  });

  it.each([
    {
      name: 'human file share',
      raw: { ts: '2', user: 'U1', subtype: 'file_share', text: 'file' },
      senderAddress: 'slack:U1',
    },
    {
      name: 'thread broadcast',
      raw: {
        ts: '3',
        user: 'U1',
        subtype: 'thread_broadcast',
        text: 'broadcast',
      },
      senderAddress: 'slack:U1',
    },
    {
      name: 'another bot with user absent',
      raw: { ts: '4', bot_id: 'B1', text: 'bot' },
      senderAddress: 'bot:B1',
    },
    {
      name: 'another bot with different user',
      raw: { ts: '5', bot_id: 'B1', user: 'U2', text: 'bot' },
      senderAddress: 'bot:B1',
    },
  ])('$name maps', ({ raw, senderAddress }) => {
    expect(
      slackInboundMessageOf({ channelId: 'C1', botUserId: 'U0EXAMPLE', raw }),
    ).toEqual(expect.objectContaining({ senderAddress }));
  });
});
