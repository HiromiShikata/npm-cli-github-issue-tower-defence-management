import { createConsoleApiClient } from './consoleApi';

type Gate = {
  runForeground: jest.Mock;
  tryStartBackground: jest.Mock;
  onForegroundStart: jest.Mock;
  onBackgroundMayStart: jest.Mock;
};

const createGate = (): Gate => ({
  runForeground: jest.fn(async <T>(task: () => Promise<T>) => task()),
  tryStartBackground: jest.fn(),
  onForegroundStart: jest.fn(() => () => undefined),
  onBackgroundMayStart: jest.fn(() => () => undefined),
});

describe('console API request priority', () => {
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        body: 'body',
        comments: [],
        files: [],
        commits: [],
        relatedPrs: [],
        state: 'open',
        isPullRequest: false,
      }),
    })) as unknown as typeof fetch;
  });

  it('runs every detail read through the foreground gate by default', async () => {
    const gate = createGate();
    const client = createConsoleApiClient({ priorityGate: gate });
    await client.fetchItemBody('https://github.com/o/r/issues/1');
    await client.fetchComments('https://github.com/o/r/issues/1');
    await client.fetchPrFiles('https://github.com/o/r/pull/1');
    await client.fetchPrCommits('https://github.com/o/r/pull/1');
    await client.fetchRelatedPrs('https://github.com/o/r/pull/1');
    await client.fetchIssueState('https://github.com/o/r/issues/1');
    await client.fetchPullRequestStatus('https://github.com/o/r/pull/1');
    expect(gate.runForeground).toHaveBeenCalledTimes(7);
  });

  it('does not use the gate for background reads', async () => {
    const gate = createGate();
    const client = createConsoleApiClient({
      priority: 'background',
      priorityGate: gate,
    });
    await client.fetchItemBody('https://github.com/o/r/issues/1');
    await client.fetchComments('https://github.com/o/r/issues/1');
    expect(gate.runForeground).not.toHaveBeenCalled();
  });
});
