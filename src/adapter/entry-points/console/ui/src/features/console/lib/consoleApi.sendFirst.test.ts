import type { ConsoleCommentRequest } from './consoleApi';
import { postConsoleComment, postConsoleOperation } from './consoleApi';
import { sharedConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

const response = {
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ ok: true }),
  json: async () => ({ ok: true }),
};

describe('console send foreground priority', () => {
  beforeEach(() => {
    jest.spyOn(sharedConsoleRequestPriorityGate, 'runForegroundWrite');
    global.fetch = jest
      .fn()
      .mockResolvedValue(response) as unknown as typeof fetch;
  });

  afterEach(() => jest.restoreAllMocks());

  it('runs operation POSTs through the foreground priority gate', async () => {
    await postConsoleOperation('/api/operation', { item: 'item-1' });

    expect(
      sharedConsoleRequestPriorityGate.runForegroundWrite,
    ).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/operation',
      expect.any(Object),
    );
  });

  it('runs comment POSTs through the foreground priority gate', async () => {
    const request = {
      url: 'https://github.com/owner/repo/issues/1',
      body: 'comment',
    } as ConsoleCommentRequest;

    await postConsoleComment(request);

    expect(
      sharedConsoleRequestPriorityGate.runForegroundWrite,
    ).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/comment',
      expect.any(Object),
    );
  });
});
