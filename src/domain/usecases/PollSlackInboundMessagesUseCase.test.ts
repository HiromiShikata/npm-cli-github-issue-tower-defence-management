import {
  PollSlackInboundMessagesUseCase,
  SLACK_INITIAL_LOOKBACK_SECONDS,
} from './PollSlackInboundMessagesUseCase';
describe('PollSlackInboundMessagesUseCase', () => {
  it('uses cursor or one-hour lookback, drops cursor duplicates, and does not write cursor', async () => {
    const source = {
      listMemberChannelIds: jest.fn(async () => ['C1']),
      readChannelHistorySince: jest.fn(async () => [
        { ts: '100', user: 'U1', text: 'old' },
        { ts: '101', user: 'U1', text: 'new' },
      ]),
    };
    const cursor = {
      read: jest.fn(async () => ({ C1: '100' })),
      write: jest.fn(),
    };
    const result = await new PollSlackInboundMessagesUseCase({
      slackSource: source,
      cursorRepository: cursor,
    }).execute({ nowIso: '1970-01-02T00:00:00.000Z', botUserId: 'U0EXAMPLE' });
    expect(source.readChannelHistorySince).toHaveBeenCalledWith('C1', '100');
    expect(result.entries).toHaveLength(1);
    expect(result.cursorsBefore).toEqual({ C1: '100' });
    expect(cursor.write).not.toHaveBeenCalled();
    const noCursor = { read: jest.fn(async () => ({})), write: jest.fn() };
    await new PollSlackInboundMessagesUseCase({
      slackSource: source,
      cursorRepository: noCursor,
    }).execute({ nowIso: '1970-01-02T00:00:00.000Z', botUserId: 'U0EXAMPLE' });
    expect(source.readChannelHistorySince).toHaveBeenLastCalledWith(
      'C1',
      String(86400 - SLACK_INITIAL_LOOKBACK_SECONDS),
    );
  });
});
