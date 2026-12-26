import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';

const noBodyEditsResponse = {
  stdout: JSON.stringify({
    data: { repository: { issue: { userContentEdits: { totalCount: 0 } } } },
  }),
  stderr: '',
  exitCode: 0,
};

const repositorySearchRunner = (searchItems: unknown[]) =>
  jest.fn(async (_program: string, args: string[]) => {
    if (isBoardRecentItemsCall(args)) return boardEmptyResult;
    if (args.includes('graphql')) return noBodyEditsResponse;
    if (args.includes('search/issues'))
      return {
        stdout: JSON.stringify({
          total_count: searchItems.length,
          items: searchItems,
        }),
        stderr: '',
        exitCode: 0,
      };
    return { stdout: '[]', stderr: '', exitCode: 0 };
  });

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

describe('GhCliInboundTaskRepository hash-written identifier mentions', () => {
  const assigneeLogin = 'hs-test-login';

  it.each([
    {
      name: 'returns a reference hash identifier',
      term: '482913',
      body: 'Reference #482913 received',
    },
    {
      name: 'returns a ticket hash identifier',
      term: '482913',
      body: 'Ticket #482913',
    },
    {
      name: 'returns an inquiry hash identifier',
      term: '482913',
      body: 'お問い合わせ #482913',
    },
    {
      name: 'returns a colon-labelled hash identifier',
      term: '525252',
      body: '注文番号: #525252',
    },
    {
      name: 'returns a labelled identifier with a hash',
      term: '525252',
      body: '注文番号 #525252',
    },
    {
      name: 'returns a labelled identifier without a hash',
      term: '525252',
      body: '受付番号 525252',
    },
    {
      name: 'returns a hash-written identifier in a markdown table cell',
      term: '482913',
      body: '| 注文番号 | #482913 |',
    },
    {
      name: 'returns a hash-written identifier in backticks',
      term: '482913',
      body: '`#482913`',
    },
  ])('$name', async ({ body, term }) => {
    const runCommand = repositorySearchRunner([
      {
        html_url: 'https://github.com/example/tasks/issues/1',
        title: 'Sample task',
        state: 'open',
        body,
      },
    ]);

    await expect(
      new GhCliInboundTaskRepository(
        {
          runCommand,
          spawnInteractive: () => undefined,
        } satisfies LocalCommandRunner,
        assigneeLogin,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        term,
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/1',
        title: 'Sample task',
        body,
        summary: body,
      },
    ]);
  });
});
