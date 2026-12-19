import { slackCursorsAfter } from './inboundSlackCursor';
import type { SlackPolledEntry } from './inboundSlackMessage';

describe('slackCursorsAfter', () => {
  it('advances per channel through null and processed entries, stopping at the first pending one', () => {
    const entries: SlackPolledEntry[] = [
      {
        channelId: 'C1',
        ts: '3',
        message: {
          messageId: '3',
          channel: 'slack',
          conversationId: 'C1',
          senderAddress: 'slack:U1',
          sentAtIso: '2026-12-13T00:00:00.000Z',
          subject: '3',
          body: '3',
          labelIds: [],
          isSentByMailbox: false,
          senderDisplayName: null,
        },
      },
      { channelId: 'C1', ts: '1', message: null },
      {
        channelId: 'C1',
        ts: '2',
        message: {
          messageId: '2',
          channel: 'slack',
          conversationId: 'C1',
          senderAddress: 'slack:U1',
          sentAtIso: '2026-12-13T00:00:00.000Z',
          subject: '2',
          body: '2',
          labelIds: [],
          isSentByMailbox: false,
          senderDisplayName: null,
        },
      },
      {
        channelId: 'C2',
        ts: '4',
        message: {
          messageId: '4',
          channel: 'slack',
          conversationId: 'C2',
          senderAddress: 'slack:U1',
          sentAtIso: '2026-12-13T00:00:00.000Z',
          subject: '4',
          body: '4',
          labelIds: [],
          isSentByMailbox: false,
          senderDisplayName: null,
        },
      },
    ];
    expect(
      slackCursorsAfter({
        previous: { C1: '0', C2: '5', C3: '9' },
        entries,
        isFullyProcessed: (message) => message.messageId === '2',
      }),
    ).toEqual({ C1: '2', C2: '5', C3: '9' });
  });

  it('does not advance past a failed message when another message has the same timestamp', () => {
    const processedMessage: SlackPolledEntry['message'] = {
      messageId: 'processed',
      channel: 'slack',
      conversationId: 'C1',
      senderAddress: 'slack:U1',
      sentAtIso: '2026-12-13T00:00:00.000Z',
      subject: 'processed',
      body: 'processed',
      labelIds: [],
      isSentByMailbox: false,
      senderDisplayName: null,
    };
    const failedMessage = { ...processedMessage, messageId: 'failed' };

    expect(
      slackCursorsAfter({
        previous: { C1: '4' },
        entries: [
          { channelId: 'C1', ts: '5', message: processedMessage },
          { channelId: 'C1', ts: '5', message: failedMessage },
        ],
        isFullyProcessed: (message) => message.messageId === 'processed',
      }),
    ).toEqual({ C1: '4' });
  });
});
