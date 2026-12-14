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
    expect(result.channelFailures).toEqual([]);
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

  it('keeps successful channels and reports a failing channel without advancing its cursor', async () => {
    const source = {
      listMemberChannelIds: jest.fn(async () => ['C1', 'C2']),
      readChannelHistorySince: jest.fn(async (channelId: string) => {
        if (channelId === 'C1') throw new Error('C1 unavailable');
        return [{ ts: '200', user: 'U1', text: 'new' }];
      }),
    };
    const result = await new PollSlackInboundMessagesUseCase({
      slackSource: source,
      cursorRepository: {
        read: jest.fn(async () => ({ C1: '100', C2: '150' })),
        write: jest.fn(),
      },
    }).execute({ nowIso: '1970-01-02T00:00:00.000Z', botUserId: 'U0EXAMPLE' });
    expect(result.entries).toEqual([
      expect.objectContaining({ channelId: 'C2', ts: '200' }),
    ]);
    expect(result.channelFailures).toEqual([
      { channelId: 'C1', reason: 'C1 unavailable' },
    ]);
    expect(result.cursorsBefore).toEqual({ C1: '100', C2: '150' });
  });

  it('resolves with all failures when every channel history read fails', async () => {
    const result = await new PollSlackInboundMessagesUseCase({
      slackSource: {
        listMemberChannelIds: jest.fn(async () => ['C1', 'C2']),
        readChannelHistorySince: jest.fn(async () => {
          throw new Error('history unavailable');
        }),
      },
      cursorRepository: { read: jest.fn(async () => ({})), write: jest.fn() },
    }).execute({ nowIso: '1970-01-02T00:00:00.000Z', botUserId: 'U0EXAMPLE' });
    expect(result.entries).toEqual([]);
    expect(result.channelFailures).toEqual([
      { channelId: 'C1', reason: 'history unavailable' },
      { channelId: 'C2', reason: 'history unavailable' },
    ]);
  });

  it('rejects when member channel listing fails', async () => {
    await expect(
      new PollSlackInboundMessagesUseCase({
        slackSource: {
          listMemberChannelIds: jest.fn(async () => {
            throw new Error('membership unavailable');
          }),
          readChannelHistorySince: jest.fn(),
        },
        cursorRepository: { read: jest.fn(async () => ({})), write: jest.fn() },
      }).execute({
        nowIso: '1970-01-02T00:00:00.000Z',
        botUserId: 'U0EXAMPLE',
      }),
    ).rejects.toThrow('membership unavailable');
  });
});
