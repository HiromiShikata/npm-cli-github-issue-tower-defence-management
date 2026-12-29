import { SkippedWriteNotice } from '../../entry-points/console/consoleRateLimitWriteRouting';
import {
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
  resendQueuedRateLimitWrites,
} from './rateLimitWriteQueue';

const memoryQueue = (initial: RateLimitQueuedWrite[]) => {
  let items = [...initial];
  const queue: RateLimitWriteQueue = {
    append: (item) => {
      items.push(item);
    },
    list: () => [...items],
    update: (item) => {
      items = items.map((current) => (current.id === item.id ? item : current));
    },
    remove: (id) => {
      items = items.filter((current) => current.id !== id);
    },
    deadLetter: (id) => {
      items = items.filter((current) => current.id !== id);
    },
  };
  return { queue, snapshot: () => items };
};

const queuedWrite = (id: string, method: string): RateLimitQueuedWrite => ({
  id,
  tokenKey: 'https://github.com/acme/portal/issues/9',
  method,
  args: [],
  enqueuedAt: '2026-12-29T00:00:00.000Z',
  rateLimitResetAt: null,
  resendAttempts: 0,
});

const skipStoryWrite = async (item: RateLimitQueuedWrite): Promise<boolean> => {
  if (item.id === 'story-1') {
    throw new SkippedWriteNotice({
      issueUrl: 'https://github.com/acme/portal/issues/3',
      text: 'The updateStoryList write was not sent.',
    });
  }
  return true;
};

describe('a skipped write is never sent, and its record never blocks the queue', () => {
  it('posts a record with a known issue without resolving its target', async () => {
    const { queue, snapshot } = memoryQueue([
      {
        ...queuedWrite('story-1', 'updateStoryList'),
        skipRecord: {
          issueUrl: 'https://github.com/acme/portal/issues/3',
          text: 'The updateStoryList write was not sent.',
          retryAfter: '2026-12-29T02:00:00.000Z',
        },
      },
    ]);
    const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);
    const resolveSkippedWriteRecordTarget = jest
      .fn<Promise<string | null>, [RateLimitQueuedWrite]>()
      .mockResolvedValue('https://github.com/acme/portal/issues/4');

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({}),
      postSkippedWriteRecord,
      resolveSkippedWriteRecordTarget,
      now: () => new Date('2026-12-29T01:00:00.000Z'),
      log: () => undefined,
    });

    expect(resolveSkippedWriteRecordTarget).not.toHaveBeenCalled();
    expect(postSkippedWriteRecord).toHaveBeenCalledWith({
      issueUrl: 'https://github.com/acme/portal/issues/3',
      text: 'The updateStoryList write was not sent.',
      retryAfter: '2026-12-29T02:00:00.000Z',
    });
    expect(snapshot()).toEqual([]);
  });

  it('keeps the retry time and sends later writes when first-pass target resolution is unavailable', async () => {
    const { queue, snapshot } = memoryQueue([
      queuedWrite('story-1', 'updateStoryList'),
      queuedWrite('after-1', 'updateIssueTitle'),
    ]);
    const updateIssueTitle = jest.fn().mockResolvedValue(undefined);
    const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);
    const resolveSkippedWriteRecordTarget = jest
      .fn<Promise<string | null>, [RateLimitQueuedWrite]>()
      .mockResolvedValue(null);
    const logs: string[] = [];

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateIssueTitle }),
      shouldSend: skipStoryWrite,
      postSkippedWriteRecord,
      resolveSkippedWriteRecordTarget,
      now: () => new Date('2026-12-29T01:00:00.000Z'),
      log: (line) => logs.push(line),
    });

    expect(resolveSkippedWriteRecordTarget).toHaveBeenCalledTimes(1);
    expect(postSkippedWriteRecord).not.toHaveBeenCalled();
    expect(updateIssueTitle).toHaveBeenCalledTimes(1);
    expect(logs).toContain('The updateStoryList write was not sent.');
    expect(snapshot()[0]?.skipRecord).toEqual({
      issueUrl: null,
      text: 'The updateStoryList write was not sent.',
      retryAfter: '2026-12-29T02:00:00.000Z',
    });
  });

  it('defers a missing Story record target for one hour without discarding the write', async () => {
    const { queue, snapshot } = memoryQueue([
      queuedWrite('story-1', 'updateStoryList'),
      queuedWrite('after-1', 'updateIssueTitle'),
    ]);
    const updateIssueTitle = jest.fn().mockResolvedValue(undefined);
    const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);
    const resolveSkippedWriteRecordTarget = jest
      .fn<Promise<string | null>, [RateLimitQueuedWrite]>()
      .mockResolvedValue(null);
    const now = new Date('2026-12-29T01:00:00.000Z');

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateIssueTitle }),
      shouldSend: skipStoryWrite,
      postSkippedWriteRecord,
      resolveSkippedWriteRecordTarget,
      now: () => now,
      log: () => undefined,
    });

    expect(updateIssueTitle).toHaveBeenCalledTimes(1);
    expect(postSkippedWriteRecord).not.toHaveBeenCalled();
    expect(resolveSkippedWriteRecordTarget).toHaveBeenCalledTimes(1);
    expect(snapshot()[0]?.skipRecord).toEqual({
      issueUrl: null,
      text: 'The updateStoryList write was not sent.',
      retryAfter: '2026-12-29T02:00:00.000Z',
    });

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateIssueTitle }),
      postSkippedWriteRecord,
      resolveSkippedWriteRecordTarget,
      now: () => new Date('2026-12-29T01:30:00.000Z'),
      log: () => undefined,
    });

    expect(resolveSkippedWriteRecordTarget).toHaveBeenCalledTimes(1);
    expect(postSkippedWriteRecord).not.toHaveBeenCalled();
    expect(updateIssueTitle).toHaveBeenCalledTimes(1);

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateIssueTitle }),
      postSkippedWriteRecord,
      resolveSkippedWriteRecordTarget,
      now: () => new Date('2026-12-29T02:00:00.000Z'),
      log: () => undefined,
    });

    expect(resolveSkippedWriteRecordTarget).toHaveBeenCalledTimes(2);
    expect(postSkippedWriteRecord).not.toHaveBeenCalled();
    expect(snapshot()).toHaveLength(1);
  });

  it('posts the record on the Story issue and still sends the write behind it', async () => {
    const { queue, snapshot } = memoryQueue([
      queuedWrite('story-1', 'updateStoryList'),
      queuedWrite('after-1', 'updateIssueTitle'),
    ]);
    const updateIssueTitle = jest.fn().mockResolvedValue(undefined);
    const updateStoryList = jest.fn().mockResolvedValue(undefined);
    const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateIssueTitle, updateStoryList }),
      shouldSend: skipStoryWrite,
      postSkippedWriteRecord,
      now: () => new Date('2026-12-29T01:00:00.000Z'),
      log: () => undefined,
    });

    expect(updateStoryList).not.toHaveBeenCalled();
    expect(updateIssueTitle).toHaveBeenCalledTimes(1);
    expect(postSkippedWriteRecord).toHaveBeenCalledWith({
      issueUrl: 'https://github.com/acme/portal/issues/3',
      text: 'The updateStoryList write was not sent.',
    });
    expect(result.sent).toBe(1);
    expect(snapshot()).toEqual([]);
  });

  it('keeps the item with its record when posting fails, sends the rest, and posts it on a later pass', async () => {
    const { queue, snapshot } = memoryQueue([
      queuedWrite('story-1', 'updateStoryList'),
      queuedWrite('after-1', 'updateIssueTitle'),
    ]);
    const updateIssueTitle = jest.fn().mockResolvedValue(undefined);
    const postSkippedWriteRecord = jest
      .fn<Promise<void>, [unknown]>()
      .mockRejectedValueOnce(new Error('comment could not be posted'))
      .mockResolvedValue(undefined);
    const resolveTarget = () => ({ updateIssueTitle });

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget,
      shouldSend: skipStoryWrite,
      postSkippedWriteRecord,
      now: () => new Date('2026-12-29T01:00:00.000Z'),
      log: () => undefined,
    });
    expect(updateIssueTitle).toHaveBeenCalledTimes(1);
    const [pending] = snapshot();
    expect(pending?.id).toBe('story-1');
    expect(pending?.skipRecord?.issueUrl).toBe(
      'https://github.com/acme/portal/issues/3',
    );

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget,
      shouldSend: skipStoryWrite,
      postSkippedWriteRecord,
      now: () => new Date('2026-12-29T01:05:00.000Z'),
      log: () => undefined,
    });
    expect(postSkippedWriteRecord).toHaveBeenCalledTimes(2);
    expect(updateIssueTitle).toHaveBeenCalledTimes(1);
    expect(snapshot()).toEqual([]);
  });
});
