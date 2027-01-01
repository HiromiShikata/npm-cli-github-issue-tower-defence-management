import type { CandidateTask } from '../../domain/entities/inboundMessage/InboundMessage';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundTaskText } from '../../domain/entities/inboundMessage/InboundTaskText';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';

const issueUrl = (issueNumber: number): string =>
  `https://github.com/example/tasks/issues/${issueNumber}`;

const issueNumbersOf = (query: string): number[] =>
  [...query.matchAll(/i\d+: repository\([^)]*\)\{issue\(number:(\d+)\)/g)].map(
    (match) => Number(match[1]),
  );

const candidate = (issueNumber: number, body?: string): CandidateTask => ({
  issueUrl: issueUrl(issueNumber),
  title: `Task ${issueNumber}`,
  ...(body === undefined ? {} : { body }),
});

const graphqlResultFor = (
  issueNumbers: number[],
  conversationKey = 'spaces/AAA',
): string =>
  JSON.stringify({
    data: Object.fromEntries(
      issueNumbers.map((issueNumber, index) => [
        `i${index}`,
        {
          issue: {
            title: `Task ${issueNumber}`,
            body: `Body ${issueNumber}`,
            comments: {
              totalCount: 1,
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  body:
                    issueNumber % 2 === 1
                      ? `From: :robot: report\nGmail スレッド ID=${conversationKey}\nSent: now`
                      : 'Unrelated comment',
                  createdAt: '2026-12-24T00:00:00Z',
                },
              ],
            },
          },
        },
      ]),
    ),
  });

const repositoryWith = (runner: LocalCommandRunner) =>
  new GhCliInboundTaskRepository(runner, 'example-login');

describe('GhCliInboundTaskRepository batch lookups', () => {
  it('returns task texts in URL order with far fewer API calls than per-item REST', async () => {
    const calls: string[][] = [];
    let inFlight = 0;
    let maximumInFlight = 0;
    const runner: LocalCommandRunner = {
      spawnInteractive: () => undefined,
      runCommand: async (_program, args) => {
        calls.push(args);
        inFlight += 1;
        maximumInFlight = Math.max(maximumInFlight, inFlight);
        const query = args
          .find((argument) => argument.startsWith('query='))
          ?.slice('query='.length);
        if (query === undefined)
          throw new Error('expected a batched GraphQL query');
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return {
          stdout: graphqlResultFor(issueNumbersOf(query)),
          stderr: '',
          exitCode: 0,
        };
      },
    };
    const urls = Array.from({ length: 41 }, (_, index) => issueUrl(index + 1));
    const repository = repositoryWith(runner) as unknown as {
      findTaskTextsByIssueUrls(
        urls: string[],
      ): Promise<(InboundTaskText | null)[]>;
    };

    const result = await repository.findTaskTextsByIssueUrls(urls);

    expect(result).toEqual(
      urls.map((url, index) => ({
        issueUrl: url,
        title: `Task ${index + 1}`,
        body: `Body ${index + 1}`,
        inboundWrittenComments: [],
        otherComments: [
          index % 2 === 0
            ? `From: :robot: report\nGmail スレッド ID=spaces/AAA\nSent: now`
            : 'Unrelated comment',
        ],
      })),
    );
    expect(calls).toHaveLength(3);
    expect(calls.length).toBeLessThan(urls.length);
    expect(maximumInFlight).toBeLessThanOrEqual(16);
    expect(calls.every((args) => args.includes('graphql'))).toBe(true);
    expect(
      calls.some((args) =>
        args.some((argument) => argument.includes('/issues/')),
      ),
    ).toBe(false);
  });

  it('filters conversation-recording candidates in input order, skips recorded bodies, and caps concurrent calls', async () => {
    const calls: string[][] = [];
    let inFlight = 0;
    let maximumInFlight = 0;
    const runner: LocalCommandRunner = {
      spawnInteractive: () => undefined,
      runCommand: async (_program, args) => {
        calls.push(args);
        const query = args
          .find((argument) => argument.startsWith('query='))
          ?.slice('query='.length);
        if (query === undefined)
          throw new Error('expected a batched GraphQL query');
        const issueNumbers = issueNumbersOf(query);
        inFlight += 1;
        maximumInFlight = Math.max(maximumInFlight, inFlight);
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return {
          stdout: graphqlResultFor(issueNumbers),
          stderr: '',
          exitCode: 0,
        };
      },
    };
    const tasks = Array.from({ length: 401 }, (_, index) =>
      candidate(
        index + 1,
        index % 4 === 0 ? 'Conversation id: spaces/AAA' : undefined,
      ),
    );
    const repository = repositoryWith(runner) as unknown as {
      filterTasksRecordingConversation(
        candidates: CandidateTask[],
        conversationKey: string,
      ): Promise<CandidateTask[]>;
    };

    const result = await repository.filterTasksRecordingConversation(
      tasks,
      'spaces/AAA',
    );

    expect(result.map((task) => task.issueUrl)).toEqual(
      tasks
        .filter((task) => {
          const issueNumber = Number(task.issueUrl.split('/').pop());
          return issueNumber % 4 === 0 || issueNumber % 2 === 1;
        })
        .map((task) => task.issueUrl),
    );
    expect(calls).toHaveLength(15);
    expect(calls.length).toBeLessThan(tasks.length);
    expect(maximumInFlight).toBeLessThanOrEqual(16);
  });

  it('preserves task text lookup errors', async () => {
    const runner: LocalCommandRunner = {
      spawnInteractive: () => undefined,
      runCommand: async () => ({
        stdout: '',
        stderr: 'rate limit exceeded',
        exitCode: 1,
      }),
    };
    const repository = repositoryWith(runner) as unknown as {
      findTaskTextsByIssueUrls(
        urls: string[],
      ): Promise<(InboundTaskText | null)[]>;
    };

    await expect(
      repository.findTaskTextsByIssueUrls([issueUrl(1)]),
    ).rejects.toThrow('rate limit exceeded');
  });

  it('preserves lookup errors', async () => {
    const runner: LocalCommandRunner = {
      spawnInteractive: () => undefined,
      runCommand: async () => ({
        stdout: '',
        stderr: 'rate limit exceeded',
        exitCode: 1,
      }),
    };
    const repository = repositoryWith(runner) as unknown as {
      filterTasksRecordingConversation(
        candidates: CandidateTask[],
        conversationKey: string,
      ): Promise<CandidateTask[]>;
    };

    await expect(
      repository.filterTasksRecordingConversation([candidate(1)], 'spaces/AAA'),
    ).rejects.toThrow('rate limit exceeded');
  });
});
