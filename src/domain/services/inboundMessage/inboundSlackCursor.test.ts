import { slackCursorsAfter } from './inboundSlackCursor';

describe('slackCursorsAfter', () => {
  it('advances per channel through null and processed entries, stopping at the first pending one', () => {
    const entries = [
      { channelId: 'C1', ts: '3', message: { messageId: '3' } },
      { channelId: 'C1', ts: '1', message: null },
      { channelId: 'C1', ts: '2', message: { messageId: '2' } },
      { channelId: 'C2', ts: '4', message: { messageId: '4' } },
    ] as never[];
    expect(slackCursorsAfter({ previous: { C1: '0', C2: '5', C3: '9' }, entries, isFullyProcessed: (message) => message.messageId === '2' })).toEqual({ C1: '2', C2: '5', C3: '9' });
  });
});
