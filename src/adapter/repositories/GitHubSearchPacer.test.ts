import { InboundSearchRateLimitError } from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import {
  GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS,
  GitHubSearchPacer,
} from './GitHubSearchPacer';

const isBoardRecentItemsCall = (args: string[]): boolean =>
  args.some(
    (arg) =>
      arg.startsWith('query=') && arg.includes('InboundBoardRecentItems'),
  );

const boardEmptyResult = {
  stdout: JSON.stringify({
    data: {
      user: {
        projectV2: {
          items: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        },
      },
      organization: {
        projectV2: {
          items: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        },
      },
    },
  }),
  stderr: '',
  exitCode: 0,
};

describe('GitHubSearchPacer', () => {
  it('reserves request starts at the configured interval', async () => {
    let currentTime = 0;
    const sleeps: number[] = [];
    const pacer = new GitHubSearchPacer({
      now: () => currentTime,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        currentTime += milliseconds;
      },
    });
    const startTimes: number[] = [];

    for (let index = 0; index < 3; index += 1) {
      await pacer.beforeRequest();
      startTimes.push(currentTime);
    }

    expect(startTimes).toEqual([
      0,
      GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS,
      GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS * 2,
    ]);
    expect(
      sleeps.reduce((total, milliseconds) => total + milliseconds, 0),
    ).toBe(GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS * 2);

    currentTime += GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS;
    await pacer.beforeRequest();
    expect(
      sleeps.reduce((total, milliseconds) => total + milliseconds, 0),
    ).toBe(GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS * 2);
  });

  it('uses the 2100 millisecond default interval', () => {
    expect(GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS).toBe(2100);
  });

  it('holds the next request for the requested duration from the current time', async () => {
    let currentTime = 1000;
    const sleeps: number[] = [];
    const pacer = new GitHubSearchPacer({
      now: () => currentTime,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        currentTime += milliseconds;
      },
    });

    pacer.holdFor(5000);
    await pacer.beforeRequest();

    expect(sleeps).toEqual([5000]);
    expect(currentTime).toBe(6000);
  });

  it('keeps the hold and request interval constraints together', async () => {
    let currentTime = 0;
    const sleeps: number[] = [];
    const pacer = new GitHubSearchPacer({
      now: () => currentTime,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        currentTime += milliseconds;
      },
    });

    await pacer.beforeRequest();
    pacer.holdFor(5000);
    await pacer.beforeRequest();

    expect(sleeps).toEqual([5000]);
    expect(currentTime).toBe(5000);
  });
});

describe('GhCliInboundTaskRepository GitHub search pacing', () => {
  const item = {
    html_url: 'https://github.com/o/r/issues/1',
    title: 'Task 1',
    body: 'thread-1',
  };

  const pacedRepository = (
    runner: LocalCommandRunner,
    pacer: GitHubSearchPacer,
  ) =>
    new GhCliInboundTaskRepository(runner, 'hs-test-login', undefined, pacer);

  const advancingPacer = (initialTime: number, sleeps: number[]) => {
    let currentTime = initialTime;
    const pacer = new GitHubSearchPacer({
      now: () => currentTime,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        currentTime += milliseconds;
      },
    });
    return { pacer, now: () => currentTime };
  };

  it('paces consecutive repository searches', async () => {
    const sleeps: number[] = [];
    const { pacer, now } = advancingPacer(0, sleeps);
    const searchStartTimes: number[] = [];
    const runner: LocalCommandRunner = {
      runCommand: jest.fn(async (_program, args) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.includes('search/issues')) {
          searchStartTimes.push(now());
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        }
        return {
          stdout: '[]',
          stderr: '',
          exitCode: 0,
        };
      }),
      spawnInteractive: () => undefined,
    };
    const repository = pacedRepository(runner, pacer);

    await repository.searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );
    await repository.searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );

    expect(searchStartTimes).toHaveLength(2);
    expect(searchStartTimes[1] - searchStartTimes[0]).toBeGreaterThanOrEqual(
      GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS,
    );
  });

  it.each([
    {
      name: 'waits for the reported reset when it is more than one minute away',
      now: Date.parse('2026-12-24T08:00:00Z'),
      searchStderr:
        'gh: API rate limit exceeded for installation ID 1. (HTTP 403)',
      resetAtEpochSeconds: Math.floor(
        Date.parse('2026-12-24T08:02:00Z') / 1000,
      ),
      expectedWait: 120000,
    },
    {
      name: 'waits at least one minute when the reported reset is sooner',
      now: Date.parse('2026-12-24T08:00:00Z'),
      searchStderr:
        'gh: API rate limit exceeded for installation ID 1. (HTTP 403)',
      resetAtEpochSeconds: Math.floor(
        Date.parse('2026-12-24T08:00:30Z') / 1000,
      ),
      expectedWait: 60000,
    },
    {
      name: 'uses the refusing-until timestamp in the search error',
      now: Date.parse('2026-12-24T08:00:00Z'),
      searchStderr:
        'gh: API rate limit exceeded; refusing until 2026-12-24T09:00:30Z',
      resetAtEpochSeconds: Math.floor(
        Date.parse('2026-12-24T09:00:30Z') / 1000,
      ),
      expectedWait:
        Date.parse('2026-12-24T09:00:30Z') - Date.parse('2026-12-24T08:00:00Z'),
    },
  ])(
    '$name and retries the identical search in the same call',
    async ({ now, searchStderr, resetAtEpochSeconds, expectedWait }) => {
      const sleeps: number[] = [];
      const { pacer } = advancingPacer(now, sleeps);
      const searchCalls: string[][] = [];
      let searchAttempts = 0;
      const runner: LocalCommandRunner = {
        runCommand: jest.fn(async (_program, args) => {
          if (isBoardRecentItemsCall(args)) return boardEmptyResult;
          if (args.includes('rate_limit')) {
            return {
              stdout: `${resetAtEpochSeconds}\n`,
              stderr: '',
              exitCode: 0,
            };
          }
          if (args.includes('search/issues')) {
            searchCalls.push(args);
            searchAttempts += 1;
            if (searchAttempts === 1)
              return { stdout: '', stderr: searchStderr, exitCode: 1 };
            return {
              stdout: JSON.stringify({ total_count: 1, items: [item] }),
              stderr: '',
              exitCode: 0,
            };
          }
          return { stdout: '[]', stderr: '', exitCode: 0 };
        }),
        spawnInteractive: () => undefined,
      };

      await expect(
        pacedRepository(runner, pacer).searchOpenTasksMentioning(
          {
            taskRepository: 'o/r',
            projectUrl: 'https://github.com/users/o/projects/7',
          },
          'thread-1',
        ),
      ).resolves.toBeDefined();

      expect(searchCalls).toHaveLength(2);
      expect(searchCalls[1]).toEqual(searchCalls[0]);
      expect(sleeps.at(-1)).toBe(expectedWait);
    },
  );

  it('keeps waiting for each reset window and returns the search result once GitHub recovers', async () => {
    const sleeps: number[] = [];
    const { pacer } = advancingPacer(0, sleeps);
    const searchCalls: string[][] = [];
    const runner: LocalCommandRunner = {
      runCommand: jest.fn(async (_program, args) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.includes('search/issues')) {
          searchCalls.push(args);
          if (searchCalls.length <= 25)
            return {
              stdout: '',
              stderr: `gh: API rate limit exceeded; refusing until 2026-12-24T09:00:${String(searchCalls.length).padStart(2, '0')}Z`,
              exitCode: 1,
            };
          return {
            stdout: JSON.stringify({ total_count: 1, items: [item] }),
            stderr: '',
            exitCode: 0,
          };
        }
        return { stdout: '[]', stderr: '', exitCode: 0 };
      }),
      spawnInteractive: () => undefined,
    };

    const result = await pacedRepository(
      runner,
      pacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );

    expect(searchCalls).toHaveLength(26);
    for (const args of searchCalls) expect(args).toEqual(searchCalls[0]);
    expect(sleeps).toHaveLength(25);
    expect(sleeps.every((milliseconds) => milliseconds >= 60000)).toBe(true);
    expect(result).toHaveLength(1);
    expect(result[0].issueUrl).toBe(item.html_url);
    expect(result[0].title).toBe(item.title);
  });

  it('does not retry unrelated search failures', async () => {
    const sleeps: number[] = [];
    const { pacer } = advancingPacer(0, sleeps);
    const searchCalls: string[][] = [];
    const runner: LocalCommandRunner = {
      runCommand: jest.fn(async (_program, args) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.includes('search/issues')) searchCalls.push(args);
        return {
          stdout: '',
          stderr: 'gh: Not Found (HTTP 404)',
          exitCode: 1,
        };
      }),
      spawnInteractive: () => undefined,
    };

    const error = await pacedRepository(runner, pacer)
      .searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      )
      .catch((caught: unknown) => caught);

    expect(searchCalls).toHaveLength(1);
    expect(sleeps).toHaveLength(0);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
  });
});
