import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';

const noBodyEditsResponse = {
  stdout: JSON.stringify({
    data: { repository: { issue: { userContentEdits: { totalCount: 0 } } } },
  }),
  stderr: '',
  exitCode: 0,
};

const repositorySearchRunner = (
  searchItems: unknown[],
  commentsByIssueNumber: Record<string, unknown[]> = {},
) =>
  jest.fn(async (_program: string, args: string[]) => {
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
    const commentsPath = args.find((arg) =>
      /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(arg),
    );
    if (commentsPath !== undefined)
      return {
        stdout: JSON.stringify(
          commentsByIssueNumber[commentsPath.split('/')[4]] ?? [],
        ),
        stderr: '',
        exitCode: 0,
      };
    return { stdout: '[]', stderr: '', exitCode: 0 };
  });

describe('GhCliInboundTaskRepository colour-shaped identifier mentions', () => {
  const assigneeLogin = 'hs-test-login';

  it.each([
    {
      name: 'does not return a six-digit colour table entry',
      term: '525252',
      body: '| #525252 |',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a backticked six-digit colour table entry',
      term: '525252',
      body: '| `#525252` |',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return an eight-digit CSS colour entry',
      term: '525252',
      body: 'color: #525252ff',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a backticked colour entry',
      term: '525252',
      body: '`#525252`',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a colour entry in a counted comment',
      term: '525252',
      body: 'No matching identifier in the task body',
      comment: 'Colour reference: #525252',
      expected: [],
    },
    {
      name: 'does not return a colour-named label entry',
      term: '525252',
      body: 'カラー: #525252',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a colour entry in a CSS declaration',
      term: '525252',
      body: 'background: #525252',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a border colour declaration',
      term: '525252',
      body: 'border: #525252',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a fill colour declaration',
      term: '525252',
      body: 'fill: #525252',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a stroke colour declaration',
      term: '525252',
      body: 'stroke: #525252',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a Japanese colour reference label entry',
      term: '525252',
      body: '色: #525252',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a task-tracker comment URL identifier',
      term: '525252',
      body: 'https://github.com/example/tasks/issues/1#issuecomment-525252',
      comment: undefined,
      expected: [],
    },
    {
      name: 'does not return a task-tracker attachment URL identifier',
      term: '525252',
      body: 'https://github.com/user-attachments/files/525252/a.csv',
      comment: undefined,
      expected: [],
    },
    {
      name: 'returns an identifier also written outside a task-tracker URL',
      term: '525252',
      body: 'https://github.com/example/tasks/issues/1#issuecomment-525252\nReference 525252',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'https://github.com/example/tasks/issues/1#issuecomment-525252\nReference 525252',
          summary:
            'https://github.com/example/tasks/issues/1#issuecomment-525252 Reference 525252',
        },
      ],
    },
    {
      name: 'returns an identifier in another site URL path',
      term: '525252',
      body: 'https://example.com/talkrooms/525252',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'https://example.com/talkrooms/525252',
          summary: 'https://example.com/talkrooms/525252',
        },
      ],
    },
    {
      name: 'returns a reference hash identifier',
      term: '482913',
      body: 'Reference #482913 received',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Reference #482913 received',
          summary: 'Reference #482913 received',
        },
      ],
    },
    {
      name: 'returns a ticket hash identifier',
      term: '482913',
      body: 'Ticket #482913',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Ticket #482913',
          summary: 'Ticket #482913',
        },
      ],
    },
    {
      name: 'returns an inquiry hash identifier',
      term: '482913',
      body: 'お問い合わせ #482913',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'お問い合わせ #482913',
          summary: 'お問い合わせ #482913',
        },
      ],
    },
    {
      name: 'returns a colon-labelled hash identifier',
      term: '525252',
      body: '注文番号: #525252',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: '注文番号: #525252',
          summary: '注文番号: #525252',
        },
      ],
    },
    {
      name: 'returns a labelled identifier with a hash',
      term: '525252',
      body: '注文番号 #525252',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: '注文番号 #525252',
          summary: '注文番号 #525252',
        },
      ],
    },
    {
      name: 'returns a labelled identifier without a hash',
      term: '525252',
      body: '受付番号 525252',
      comment: undefined,
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: '受付番号 525252',
          summary: '受付番号 525252',
        },
      ],
    },
  ])('$name', async ({ body, comment, expected, term }) => {
    const runCommand = repositorySearchRunner(
      [
        {
          html_url: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          state: 'open',
          body,
        },
      ],
      comment === undefined
        ? {}
        : {
            '1': [
              {
                body: comment,
                created_at: '2026-12-20T00:01:00Z',
              },
            ],
          },
    );

    await expect(
      new GhCliInboundTaskRepository(
        {
          runCommand,
          spawnInteractive: () => undefined,
        } satisfies LocalCommandRunner,
        assigneeLogin,
      ).searchOpenTasksMentioning('example/tasks', term, {
        includeComments: true,
      }),
    ).resolves.toEqual(expected);
  });
});
