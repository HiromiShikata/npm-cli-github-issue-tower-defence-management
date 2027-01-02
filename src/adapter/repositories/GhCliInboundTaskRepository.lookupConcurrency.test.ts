import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import { InboundSearchRateLimitError } from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import {
  GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS,
  GitHubSearchPacer,
} from './GitHubSearchPacer';

const LOOKUP_CONCURRENCY_LIMIT = 16;
const RECORDED_MESSAGE_COUNT = 5;

const searchScope = {
  taskRepository: 'example/tasks',
  projectUrl: 'https://github.com/users/example/projects/1',
};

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

const twoDigits = (value: number): string => String(value).padStart(2, '0');

const sentMessages: SentMessage[] = Array.from(
  { length: RECORDED_MESSAGE_COUNT },
  (_, index) => {
    const number = index + 1;
    return {
      sentMessageId: `sent-message-${number}`,
      sentAtIso: `2026-12-24T07:${twoDigits(number)}:00.000Z`,
      recipientAddresses: [`recipient${number}@example.com`],
    };
  },
);

const taskUrl = (issueNumber: number): string =>
  `https://github.com/example/tasks/issues/${issueNumber}`;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

type LookupRecorder = {
  runner: LocalCommandRunner;
  maxInFlight: () => number;
  batchLookups: () => number[][];
  perIssueLookups: () => number[];
};

const recorderFor = (
  taskCount: number,
  delayOf: (issueNumber: number) => number,
  failingCommentsIssueNumber?: number,
): LookupRecorder => {
  let inFlight = 0;
  let maxInFlight = 0;
  const batchLookups: number[][] = [];
  const perIssueLookups: number[] = [];
  let searchCalls = 0;
  const tracked = async <T>(work: () => Promise<T>): Promise<T> => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      return await work();
    } finally {
      inFlight -= 1;
    }
  };
  const runner: LocalCommandRunner = {
    spawnInteractive: () => undefined,
    runCommand: async (_program: string, args: string[]) => {
      if (args.includes('search/issues')) {
        searchCalls += 1;
        if (searchCalls > 20)
          throw new Error(`too many search calls: ${searchCalls}`);
        const items = Array.from({ length: taskCount }, (_, index) => {
          const issueNumber = index + 1;
          return {
            html_url: taskUrl(issueNumber),
            title: `Task ${issueNumber}`,
            state: 'open',
            body: `Recipient recipient${issueNumber}@example.com`,
          };
        });
        const pageArgument = args.find((arg) => arg.startsWith('page='));
        const page = Number(pageArgument?.slice('page='.length) ?? 1);
        const pageItems = items.slice((page - 1) * 100, page * 100);
        return {
          stdout: JSON.stringify({
            total_count: items.length,
            items: pageItems,
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      const query = args
        .find((arg) => arg.startsWith('query='))
        ?.slice('query='.length);
      if (query?.includes('i0: repository(')) {
        const issueNumbers = [
          ...query.matchAll(
            /i\d+: repository\([^)]*\)\{issue\(number:(\d+)\)/g,
          ),
        ].map((match) => Number(match[1]));
        batchLookups.push(issueNumbers);
        if (issueNumbers.includes(failingCommentsIssueNumber ?? -1))
          return {
            stdout: '',
            stderr: 'boom',
            exitCode: 1,
          };
        return tracked(async () => {
          await sleep(delayOf(issueNumbers[0] ?? 1));
          return {
            stdout: JSON.stringify({
              data: Object.fromEntries(
                issueNumbers.map((issueNumber, index) => [
                  `i${index}`,
                  {
                    issue: {
                      comments: {
                        totalCount: 1,
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [
                          {
                            body: `Sent at 2026-12-24T07:${twoDigits(issueNumber)}:00Z`,
                            createdAt: '2026-12-25T00:00:00Z',
                          },
                        ],
                      },
                      userContentEdits: {
                        totalCount: 0,
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [],
                      },
                    },
                  },
                ]),
              ),
            }),
            stderr: '',
            exitCode: 0,
          };
        });
      }
      if (args.includes('graphql')) {
        const numberArgument = args.find((arg) => arg.startsWith('number='));
        const issueNumber = Number(numberArgument?.slice('number='.length));
        perIssueLookups.push(issueNumber);
        return tracked(async () => {
          await sleep(delayOf(issueNumber));
          return {
            stdout: JSON.stringify({
              data: {
                repository: {
                  issue: { userContentEdits: { totalCount: 0 } },
                },
              },
            }),
            stderr: '',
            exitCode: 0,
          };
        });
      }
      const commentsArgument = args.find((arg) => arg.endsWith('/comments'));
      if (commentsArgument !== undefined) {
        const issueNumber = Number(commentsArgument.split('/')[4]);
        perIssueLookups.push(issueNumber);
        return tracked(async () => {
          await sleep(delayOf(issueNumber));
          if (issueNumber === failingCommentsIssueNumber)
            return { stdout: '', stderr: 'boom', exitCode: 1 };
          return {
            stdout: JSON.stringify([
              {
                body: `Sent at 2026-12-24T07:${twoDigits(issueNumber)}:00Z`,
                created_at: '2026-12-25T00:00:00Z',
              },
            ]),
            stderr: '',
            exitCode: 0,
          };
        });
      }
      return { stdout: '[]', stderr: '', exitCode: 0 };
    },
  };
  return {
    runner,
    maxInFlight: () => maxInFlight,
    batchLookups: () => batchLookups,
    perIssueLookups: () => perIssueLookups,
  };
};

const repositoryWith = (
  runner: LocalCommandRunner,
  pacer = new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
) => new GhCliInboundTaskRepository(runner, 'example-login', undefined, pacer);

const issueNumbersOf = (urls: { issueUrl: string }[]): number[] =>
  urls.map(({ issueUrl }) => Number(issueUrl.split('/').pop()));

const twoIssueSearchRunner = (batchResult: {
  stdout: string;
  stderr: string;
  exitCode: number;
}): LocalCommandRunner => ({
  spawnInteractive: () => undefined,
  runCommand: async (_program, args) => {
    if (args.includes('search/issues'))
      return {
        stdout: JSON.stringify({
          total_count: 2,
          items: [1, 2].map((issueNumber) => ({
            html_url: taskUrl(issueNumber),
            title: `Task ${issueNumber}`,
            state: 'open',
            body: `Recipient recipient${issueNumber}@example.com`,
          })),
        }),
        stderr: '',
        exitCode: 0,
      };
    if (args.find((arg) => arg.startsWith('query='))?.includes('i0:'))
      return batchResult;
    if (args.includes('graphql'))
      return {
        stdout: JSON.stringify({
          data: { repository: { issue: { userContentEdits: null } } },
        }),
        stderr: '',
        exitCode: 0,
      };
    if (args.some((arg) => arg.endsWith('/comments')))
      return {
        stdout: JSON.stringify([
          {
            body: 'Sent at 2026-12-24T07:01:00Z sent-message-1 sent-message-2',
            created_at: '2026-12-25T00:00:00Z',
          },
        ]),
        stderr: '',
        exitCode: 0,
      };
    return { stdout: '[]', stderr: '', exitCode: 0 };
  },
});

const paginatedBatchRunner = (
  batchResult: {
    stdout: string;
    stderr: string;
    exitCode: number;
  },
  nextBatchResult?: {
    stdout: string;
    stderr: string;
    exitCode: number;
  },
) => {
  const calls: string[][] = [];
  const runner: LocalCommandRunner = {
    spawnInteractive: () => undefined,
    runCommand: async (_program, args) => {
      calls.push(args);
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 2,
            items: [1, 2].map((issueNumber) => ({
              html_url: taskUrl(issueNumber),
              title: `Task ${issueNumber}`,
              state: 'open',
              body: `Recipient recipient${issueNumber}@example.com`,
            })),
          }),
          stderr: '',
          exitCode: 0,
        };
      const query = args.find((arg) => arg.startsWith('query='));
      if (query?.includes('i0:'))
        return query.includes('after:"comments-cursor"')
          ? (nextBatchResult ?? batchResult)
          : batchResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'sent-message-1',
              created_at: '2026-12-25T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('graphql'))
        return {
          stdout: JSON.stringify({
            data: { repository: { issue: { userContentEdits: null } } },
          }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    },
  };
  return { runner, calls };
};

describe('GhCliInboundTaskRepository candidate lookups', () => {
  it('returns candidates in search order when lookups complete in reverse order', async () => {
    const recorder = recorderFor(
      RECORDED_MESSAGE_COUNT,
      (issueNumber) => (RECORDED_MESSAGE_COUNT + 1 - issueNumber) * 5,
    );

    const candidates = await repositoryWith(
      recorder.runner,
    ).searchOpenTasksMentioningSentMessages(searchScope, sentMessages);

    expect(issueNumbersOf(candidates)).toEqual([1, 2, 3, 4, 5]);
  });

  it('fetches candidate comments and body edits in batches of at most 20 without per-issue lookups', async () => {
    const recorder = recorderFor(101, () => 0);

    await repositoryWith(recorder.runner).searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages.slice(0, 1),
    );

    expect(recorder.batchLookups()).toHaveLength(6);
    expect(recorder.batchLookups().every((batch) => batch.length <= 20)).toBe(
      true,
    );
    expect(
      recorder
        .batchLookups()
        .flat()
        .sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 101 }, (_, index) => index + 1));
    expect(recorder.perIssueLookups()).toEqual([]);
  });

  it('rejects with the failed comment lookup error', async () => {
    const recorder = recorderFor(4, () => 1, 2);

    await expect(
      repositoryWith(recorder.runner).searchOpenTasksMentioningSentMessages(
        searchScope,
        sentMessages,
      ),
    ).rejects.toThrow('boom');
  });

  it('maps a batched rate-limit failure to InboundSearchRateLimitError', async () => {
    const repository = repositoryWith(
      twoIssueSearchRunner({
        stdout: '',
        stderr: 'API rate limit exceeded; refusing until 2026-12-29T16:30:00Z',
        exitCode: 1,
      }),
    );

    await expect(
      repository.searchOpenTasksMentioningSentMessages(
        searchScope,
        sentMessages.slice(0, 2),
      ),
    ).rejects.toBeInstanceOf(InboundSearchRateLimitError);
  });

  it('rejects a batched response with a missing issue instead of using partial data', async () => {
    const repository = repositoryWith(
      twoIssueSearchRunner({
        stdout: JSON.stringify({
          data: {
            i0: { issue: null },
            i1: { issue: { comments: null, userContentEdits: null } },
          },
        }),
        stderr: '',
        exitCode: 0,
      }),
    );

    await expect(
      repository.searchOpenTasksMentioningSentMessages(
        searchScope,
        sentMessages.slice(0, 2),
      ),
    ).rejects.toThrow();
  });

  it('paginates comments in batched requests and falls back for oversized edit histories', async () => {
    const paginated = paginatedBatchRunner(
      {
        stdout: JSON.stringify({
          data: {
            i0: {
              issue: {
                comments: {
                  totalCount: 101,
                  pageInfo: { hasNextPage: true, endCursor: 'comments-cursor' },
                  nodes: [
                    {
                      body: 'sent-message-1',
                      createdAt: '2026-12-25T00:00:00Z',
                    },
                  ],
                },
                userContentEdits: null,
              },
            },
            i1: {
              issue: {
                comments: {
                  totalCount: 1,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
                userContentEdits: {
                  totalCount: 1001,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      createdAt: '2026-12-25T00:00:00Z',
                      diff: 'diff',
                    },
                  ],
                },
              },
            },
          },
        }),
        stderr: '',
        exitCode: 0,
      },
      {
        stdout: JSON.stringify({
          data: {
            i0: {
              issue: {
                comments: {
                  totalCount: 101,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      body: 'sent-message-2',
                      createdAt: '2025-12-25T00:00:00Z',
                    },
                  ],
                },
                userContentEdits: null,
              },
            },
            i1: {
              issue: {
                comments: {
                  totalCount: 1,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
                userContentEdits: null,
              },
            },
          },
        }),
        stderr: '',
        exitCode: 0,
      },
    );

    await repositoryWith(
      paginated.runner,
    ).searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages.slice(0, 2),
    );

    expect(
      paginated.calls.filter((args) =>
        args.some((arg) => arg.endsWith('/comments')),
      ),
    ).toHaveLength(0);
    expect(
      paginated.calls.filter((args) =>
        args.some((arg) => arg.startsWith('query=') && arg.includes('i0:')),
      ),
    ).toHaveLength(2);
    expect(
      paginated.calls.some((args) =>
        args.some((arg) => arg.includes('after:"comments-cursor"')),
      ),
    ).toBe(true);
  });

  it('rejects a batched response with malformed nodes instead of using partial data', async () => {
    const repository = repositoryWith(
      twoIssueSearchRunner({
        stdout: JSON.stringify({
          data: {
            i0: {
              issue: {
                comments: {
                  totalCount: 1,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [{ body: 42, createdAt: '2026-12-25T00:00:00Z' }],
                },
                userContentEdits: null,
              },
            },
            i1: { issue: { comments: null, userContentEdits: null } },
          },
        }),
        stderr: '',
        exitCode: 0,
      }),
    );

    await expect(
      repository.searchOpenTasksMentioningSentMessages(
        searchScope,
        sentMessages.slice(0, 2),
      ),
    ).rejects.toThrow();
  });

  it('does not replace a non-rate-limit batched failure with partial data', async () => {
    const repository = repositoryWith(
      twoIssueSearchRunner({
        stdout: '',
        stderr: 'transport failed',
        exitCode: 1,
      }),
    );

    await expect(
      repository.searchOpenTasksMentioningSentMessages(
        searchScope,
        sentMessages.slice(0, 2),
      ),
    ).rejects.toThrow('transport failed');
  });

  it(`keeps up to ${LOOKUP_CONCURRENCY_LIMIT} candidate lookups in flight at the same time and never more`, async () => {
    const recorder = recorderFor(641, () => 1);

    await repositoryWith(recorder.runner).searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages.slice(0, 1),
    );

    expect(recorder.maxInFlight()).toBe(LOOKUP_CONCURRENCY_LIMIT);
  });
  it('logs the reason and the seconds of a search rate-limit wait before retrying', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const sleeps: number[] = [];
    let searchCalls = 0;
    const runner: LocalCommandRunner = {
      spawnInteractive: () => undefined,
      runCommand: async (_program: string, args: string[]) => {
        if (args.includes('graphql')) return boardEmptyResult;
        if (args.includes('search/issues')) {
          searchCalls += 1;
          if (searchCalls === 1)
            return {
              stdout: '',
              stderr:
                'API rate limit exceeded; refusing until 2026-12-29T16:30:00Z',
              exitCode: 1,
            };
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        }
        return { stdout: '[]', stderr: '', exitCode: 0 };
      },
    };
    const repository = new GhCliInboundTaskRepository(
      runner,
      'example-login',
      undefined,
      new GitHubSearchPacer({
        now: () => Date.parse('2026-12-29T16:28:30Z'),
        sleep: async (milliseconds) => {
          sleeps.push(milliseconds);
        },
      }),
    );

    await repository.searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages.slice(0, 1),
    );

    expect(searchCalls).toBe(2);
    expect(sleeps).toContain(90000);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('waiting 90 seconds'),
    );
    warn.mockRestore();
  });

  it('does not start a concurrent search while a rate-limit wait is active', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    let currentTime = 0;
    let releaseWait: () => void = () => undefined;
    const waitStarted = new Promise<void>((resolve) => {
      releaseWait = resolve;
    });
    const searchCalls: string[][] = [];
    const runner: LocalCommandRunner = {
      spawnInteractive: () => undefined,
      runCommand: async (_program: string, args: string[]) => {
        if (args.includes('graphql')) return boardEmptyResult;
        if (args.includes('search/issues')) {
          searchCalls.push(args);
          if (searchCalls.length === 1) {
            currentTime = GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS;
            return {
              stdout: '',
              stderr:
                'API rate limit exceeded; refusing until 1970-01-01T00:01:00Z',
              exitCode: 1,
            };
          }
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        }
        return { stdout: '[]', stderr: '', exitCode: 0 };
      },
    };
    const pacer = new GitHubSearchPacer({
      now: () => currentTime,
      sleep: async (milliseconds) => {
        if (milliseconds === 60000) {
          await waitStarted;
          currentTime += milliseconds;
          return;
        }
        currentTime += milliseconds;
      },
    });
    const repository = repositoryWith(runner, pacer);
    const firstSearch = repository.searchOpenTasksMentioning(
      searchScope,
      'thread-1',
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const secondSearch = repository.searchOpenTasksMentioning(
      searchScope,
      'thread-2',
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(searchCalls).toHaveLength(1);

    releaseWait();
    await Promise.all([firstSearch, secondSearch]);
    expect(searchCalls).toHaveLength(3);
    warn.mockRestore();
  });

  it('does not send a search already waiting in the pacer when another search is rate limited', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    let currentTime = 0;
    const pendingSleeps: (() => void)[] = [];
    const searchStarts: number[] = [];
    let answerFirstSearch: () => void = () => undefined;
    const firstSearchAnswered = new Promise<void>((resolve) => {
      answerFirstSearch = resolve;
    });
    const emptySearchResult = {
      stdout: JSON.stringify({ total_count: 0, items: [] }),
      stderr: '',
      exitCode: 0,
    };
    const runner: LocalCommandRunner = {
      spawnInteractive: () => undefined,
      runCommand: async (_program: string, args: string[]) => {
        if (args.includes('graphql')) return boardEmptyResult;
        if (!args.includes('search/issues'))
          return { stdout: '[]', stderr: '', exitCode: 0 };
        searchStarts.push(currentTime);
        if (searchStarts.length > 1) return emptySearchResult;
        await firstSearchAnswered;
        return {
          stdout: '',
          stderr:
            'API rate limit exceeded; refusing until 1970-01-01T00:01:00Z',
          exitCode: 1,
        };
      },
    };
    const pacer = new GitHubSearchPacer({
      now: () => currentTime,
      sleep: (milliseconds) =>
        new Promise<void>((resolve) => {
          const wakeAt = currentTime + milliseconds;
          pendingSleeps.push(() => {
            currentTime = Math.max(currentTime, wakeAt);
            resolve();
          });
        }),
    });
    const repository = repositoryWith(runner, pacer);
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

    const searches = Promise.all([
      repository.searchOpenTasksMentioning(searchScope, 'thread-1'),
      repository.searchOpenTasksMentioning(searchScope, 'thread-2'),
    ]);
    await flush();
    currentTime = 500;
    answerFirstSearch();
    await flush();
    while (pendingSleeps.length > 0) {
      pendingSleeps.shift()?.();
      await flush();
    }
    await searches;

    expect(searchStarts.filter((start) => start > 0)).toHaveLength(2);
    expect(searchStarts.filter((start) => start > 0 && start < 60000)).toEqual(
      [],
    );
    warn.mockRestore();
  });

  it('reads a full body edit history once for searches that see the same edit count', async () => {
    const issueLookup = (totalCount: number) => ({
      issue: {
        comments: {
          totalCount: 0,
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
        },
        userContentEdits: {
          totalCount,
          nodes: [{ createdAt: '2026-12-25T00:00:00Z', diff: 'diff' }],
        },
      },
    });
    const paginated = paginatedBatchRunner({
      stdout: JSON.stringify({
        data: { i0: issueLookup(1), i1: issueLookup(1001) },
      }),
      stderr: '',
      exitCode: 0,
    });
    const repository = repositoryWith(paginated.runner);

    await repository.searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages.slice(0, 2),
    );
    await repository.searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages.slice(0, 2),
    );

    expect(
      paginated.calls.filter((args) =>
        args.some((arg) => arg.includes('userContentEdits(first:100')),
      ),
    ).toHaveLength(1);
  });
});
