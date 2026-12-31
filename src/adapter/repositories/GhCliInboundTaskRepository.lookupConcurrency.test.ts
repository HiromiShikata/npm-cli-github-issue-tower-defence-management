import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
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
  commentLookups: () => number[];
  bodyEditLookups: () => number[];
};

const recorderFor = (
  taskCount: number,
  delayOf: (issueNumber: number) => number,
  failingCommentsIssueNumber?: number,
): LookupRecorder => {
  let inFlight = 0;
  let maxInFlight = 0;
  const commentLookups: number[] = [];
  const bodyEditLookups: number[] = [];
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
        const items = Array.from({ length: taskCount }, (_, index) => {
          const issueNumber = index + 1;
          return {
            html_url: taskUrl(issueNumber),
            title: `Task ${issueNumber}`,
            state: 'open',
            body: `Recipient recipient${issueNumber}@example.com`,
          };
        });
        return {
          stdout: JSON.stringify({ total_count: items.length, items }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (args.includes('graphql')) {
        const numberArgument = args.find((arg) => arg.startsWith('number='));
        const issueNumber = Number(numberArgument?.slice('number='.length));
        bodyEditLookups.push(issueNumber);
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
        commentLookups.push(issueNumber);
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
    commentLookups: () => commentLookups,
    bodyEditLookups: () => bodyEditLookups,
  };
};

const repositoryWith = (
  runner: LocalCommandRunner,
  pacer = new GitHubSearchPacer({ now: () => 0, sleep: async () => undefined }),
) => new GhCliInboundTaskRepository(runner, 'example-login', undefined, pacer);

const issueNumbersOf = (urls: { issueUrl: string }[]): number[] =>
  urls.map(({ issueUrl }) => Number(issueUrl.split('/').pop()));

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

  it('looks up the comments and the body edits of each candidate exactly once', async () => {
    const recorder = recorderFor(12, () => 1);

    await repositoryWith(recorder.runner).searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages,
    );

    expect([...recorder.commentLookups()].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect([...recorder.bodyEditLookups()].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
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

  it(`keeps up to ${LOOKUP_CONCURRENCY_LIMIT} candidate lookups in flight at the same time and never more`, async () => {
    const recorder = recorderFor(40, () => 20);

    await repositoryWith(recorder.runner).searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages,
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
});
