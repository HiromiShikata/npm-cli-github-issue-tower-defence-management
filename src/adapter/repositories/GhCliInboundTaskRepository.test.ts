import fs from 'node:fs';

import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundMessage } from '../../domain/entities/inboundMessage/InboundMessage';
import { InboundSearchRateLimitError } from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import {
  inboundNewTaskBodyOf,
  inboundNewTaskTitleOf,
  inboundTaskCommentHeaderOf,
} from '../../domain/services/inboundMessage/inboundTaskComment';
import {
  BOARD_RECENT_ITEMS_MAX_PAGES,
  BOARD_OPEN_ITEMS_MAX_PAGES,
  GhCliInboundTaskRepository,
  RECENT_OPEN_ISSUE_WINDOW_MS,
  searchTermOf,
} from './GhCliInboundTaskRepository';
import { GitHubSearchPacer } from './GitHubSearchPacer';

const noWaitGitHubSearchPacer = new GitHubSearchPacer({
  now: () => 0,
  sleep: async () => undefined,
});

const emptyBoardPageStdout = JSON.stringify({
  data: {
    user: {
      projectV2: {
        items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      },
    },
    organization: {
      projectV2: {
        items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      },
    },
  },
});

const isBoardRecentItemsCall = (args: string[]): boolean =>
  args.some(
    (arg) =>
      arg.startsWith('query=') && arg.includes('InboundBoardRecentItems'),
  );

const isBoardOpenItemsCall = (args: string[]): boolean =>
  args.some(
    (arg) =>
      arg.startsWith('query=') &&
      arg.includes('is:issue is:open') &&
      !arg.includes('InboundBoardRecentItems'),
  );

const boardEmptyResult = {
  stdout: emptyBoardPageStdout,
  stderr: '',
  exitCode: 0,
};

const runnerReturning = (stdout: string, exitCode = 0, stderr = '') => {
  const runCommand = jest.fn(async (_program: string, args: string[]) =>
    isBoardRecentItemsCall(args)
      ? boardEmptyResult
      : {
          stdout: isBoardRecentItemsCall(args)
            ? emptyBoardPageStdout
            : args.includes('search/issues')
              ? stdout
              : args.some(
                    (arg) =>
                      arg.startsWith('repos/') &&
                      arg.includes('/issues?state=open'),
                  )
                ? '[]'
                : stdout,
          stderr,
          exitCode,
        },
  );
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  return { runner, runCommand };
};

const noBodyEditsResponse = {
  stdout: JSON.stringify({
    data: { repository: { issue: { userContentEdits: { totalCount: 0 } } } },
  }),
  stderr: '',
  exitCode: 0,
};

const ingestWrittenComment = (record: string) =>
  [
    'Sender: sender@example.com',
    'Sent at (UTC): 2026-12-20T00:00:00Z',
    'Channel: email',
    'Conversation id: spaces/AAA/threads/T1',
    'Subject: Sample subject',
    '',
    `Body excerpt: ${record}`,
  ].join('\n');

const repositorySearchRunner = (
  searchItems: unknown[],
  commentsByIssueNumber: Record<string, unknown[]> = {},
) =>
  jest.fn(async (_program: string, args: string[]) => {
    if (isBoardRecentItemsCall(args))
      return { stdout: emptyBoardPageStdout, stderr: '', exitCode: 0 };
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

const pagedRepositorySearchRunner = (searchItemsByPage: unknown[][]) => {
  const runCommand = jest.fn(async (_program: string, args: string[]) => {
    if (isBoardRecentItemsCall(args)) return boardEmptyResult;
    if (!args.includes('search/issues'))
      return { stdout: '[]', stderr: '', exitCode: 0 };
    const pageArgument = args.find((arg) => arg.startsWith('page='));
    const page = Number(pageArgument?.slice('page='.length) ?? 1);
    const searchItems = searchItemsByPage[page - 1] ?? [];
    return {
      stdout: JSON.stringify({
        total_count: searchItems.length,
        items: searchItems,
      }),
      stderr: '',
      exitCode: 0,
    };
  });
  return runCommand;
};

describe('searchTermOf', () => {
  it.each([
    { name: 'plain id is kept', input: 'thread-1', expected: 'thread-1' },
    {
      name: 'quotes and newlines are removed',
      input: 'a"b\nc',
      expected: 'a b c',
    },
  ])('$name', ({ input, expected }) => {
    expect(searchTermOf(input)).toBe(expected);
  });
});

describe('GhCliInboundTaskRepository', () => {
  const assigneeLogin = 'hs-test-login';

  it('records a conversation when the candidate body has its exact record line', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    const candidate = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/1',
      title: 'Task 1',
      body: 'Conversation id: spaces/AAA/threads/T1\nother text',
    };

    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(candidate, 'spaces/AAA/threads/T1'),
    ).resolves.toBe(true);
    expect(runCommand).not.toHaveBeenCalled();
  });

  const inboundMessage: InboundMessage = {
    messageId: 'message-1',
    channel: 'slack',
    conversationId: 'conversation-1',
    senderAddress: 'sender@example.com',
    senderDisplayName: null,
    sentAtIso: '2026-12-13T00:00:00.000Z',
    subject: 'Example subject',
    body: 'Example body',
    labelIds: [],
    isSentByMailbox: false,
  };
  const inboundHeader = [
    `Sender: ${inboundMessage.senderAddress}`,
    `Sent at (UTC): ${inboundMessage.sentAtIso}`,
    `Channel: ${inboundMessage.channel}`,
    `Conversation id: ${inboundMessage.conversationId}`,
    `Subject: ${inboundMessage.subject}`,
  ].join('\n');

  it.each([
    {
      name: 'returns true for a created task body',
      body: inboundNewTaskBodyOf(inboundMessage),
      expected: true,
    },
    {
      name: 'returns false for a non-created body containing the header',
      body: `Existing task note\n${inboundHeader}`,
      expected: false,
    },
    {
      name: 'returns false when the issue body is null',
      body: null,
      expected: false,
    },
  ])('$name', async ({ body, expected }) => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes(`repos/example-org/example-tasks/issues/1`))
        return {
          stdout: JSON.stringify({ body }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.issueCreatedFromInboundMessage?.(issueUrl, inboundMessage),
    ).resolves.toBe(expected);
  });

  it('finds an inbound record in an issue body or comment only when all header lines match', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url: issueUrl,
                title: 'Recorded issue',
                body: `Intro\n${inboundHeader}`,
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('repos/example-org/example-tasks/issues/1'))
        return {
          stdout: JSON.stringify({ body: `Intro\n${inboundHeader}` }),
          stderr: '',
          exitCode: 0,
        };
      return {
        stdout: JSON.stringify([
          { body: 'No matching header', created_at: '2026-12-13T01:00:00Z' },
        ]),
        stderr: '',
        exitCode: 0,
      };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      repository.inboundMessageRecordedOn?.(issueUrl, inboundMessage),
    ).resolves.toBe(true);

    const noMatchRunner = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url: issueUrl,
                title: 'Unrecorded issue',
                body: 'Sender: someone@example.com',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('repos/example-org/example-tasks/issues/1'))
        return {
          stdout: JSON.stringify({ body: 'Sender: someone@example.com' }),
          stderr: '',
          exitCode: 0,
        };
      return {
        stdout: JSON.stringify([
          {
            body: 'Sender: someone@example.com',
            created_at: '2026-12-13T01:00:00Z',
          },
        ]),
        stderr: '',
        exitCode: 0,
      };
    });
    const noMatchRepository = new GhCliInboundTaskRepository(
      { runCommand: noMatchRunner, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      noMatchRepository.inboundMessageRecordedOn?.(issueUrl, inboundMessage),
    ).resolves.toBe(false);
  });

  it('finds a record in the issue body by a direct issue read even when code search returns no hit for the issue', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const header = inboundTaskCommentHeaderOf(inboundMessage);
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('repos/example-org/example-tasks/issues/1'))
        return {
          stdout: JSON.stringify({ body: `Intro\n${header}` }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.inboundMessageRecordedOn?.(issueUrl, inboundMessage),
    ).resolves.toBe(true);
  });

  it('returns false when the direct issue body and comments do not contain the inbound record header', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('repos/example-org/example-tasks/issues/1'))
        return {
          stdout: JSON.stringify({ body: 'No inbound record here' }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.inboundMessageRecordedOn?.(issueUrl, inboundMessage),
    ).resolves.toBe(false);
  });

  it('propagates a direct issue read failure', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('repos/example-org/example-tasks/issues/1'))
        return {
          stdout: '',
          stderr: 'gh: Not Found (HTTP 404)',
          exitCode: 1,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.inboundMessageRecordedOn?.(issueUrl, inboundMessage),
    ).rejects.toThrow('gh: Not Found (HTTP 404)');
  });

  it('finds a matching issue by exact inbound title and complete header across states', async () => {
    const title = inboundNewTaskTitleOf(inboundMessage);
    const items = [
      {
        html_url: 'https://github.com/example-org/example-tasks/pull/1',
        title,
        body: inboundHeader,
        pull_request: {
          url: 'https://api.github.com/repos/example-org/example-tasks/pulls/1',
        },
        state: 'open',
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/2',
        title,
        body: inboundHeader,
        state: 'closed',
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/3',
        title,
        body: 'Sender: sender@example.com',
        state: 'open',
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/4',
        title: 'Different title',
        body: inboundHeader,
        state: 'open',
      },
    ];
    const runCommand = jest.fn(async (_program: string, _args: string[]) => ({
      stdout: JSON.stringify(items),
      stderr: '',
      exitCode: 0,
    }));
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      repository.findTaskCreatedFromInboundMessage?.({
        taskRepository: 'example-org/example-tasks',
        message: inboundMessage,
      }),
    ).resolves.toEqual({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
      title,
      body: inboundHeader,
    });
  });

  it('searches sender records and keeps only an exact sender line', async () => {
    const runCommand = repositorySearchRunner([
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/1',
        title: 'Exact sender',
        body: 'Sender: sender@example.com\nother text',
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/2',
        title: 'Other sender',
        body: 'Sender: other@example.com',
      },
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/3',
        title: 'Mention only',
        body: 'The text mentions sender@example.com elsewhere',
      },
    ]);
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.searchOpenTasksRecordingSender(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'sender@example.com',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        title: 'Exact sender',
        body: 'Sender: sender@example.com\nother text',
        summary: 'Sender: sender@example.com other text',
      },
    ]);
    expect(runCommand).toHaveBeenNthCalledWith(1, 'gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      'q=project:example-org/7 is:issue is:open "Sender: sender@example.com" in:body',
      '-f',
      'sort=updated',
      '-f',
      'order=desc',
      '-f',
      'per_page=100',
      '-f',
      'page=1',
    ]);
  });

  it('searches every page and returns the oldest waiting sender task', async () => {
    const pageOneItems = Array.from({ length: 100 }, (_, index) => ({
      html_url: `https://github.com/example-org/example-tasks/issues/${index + 1}`,
      title: `Other sender ${index + 1}`,
      body: 'Sender: other@example.com',
    }));
    const pageTwoItems = [
      ...Array.from({ length: 49 }, (_, index) => ({
        html_url: `https://github.com/example-org/example-tasks/issues/${index + 101}`,
        title: `Other sender ${index + 101}`,
        body: 'Sender: other@example.com',
      })),
      {
        html_url: 'https://github.com/example-org/example-tasks/issues/150',
        title: 'Waiting task',
        body: 'Sender: sender@example.com\nNext action: wait',
      },
    ];
    const runCommand = pagedRepositorySearchRunner([
      pageOneItems,
      pageTwoItems,
    ]);
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.searchOpenTasksRecordingSender(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'sender@example.com',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/150',
        title: 'Waiting task',
        body: 'Sender: sender@example.com\nNext action: wait',
        summary: 'Sender: sender@example.com Next action: wait',
      },
    ]);
    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand).toHaveBeenNthCalledWith(1, 'gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      'q=project:example-org/7 is:issue is:open "Sender: sender@example.com" in:body',
      '-f',
      'sort=updated',
      '-f',
      'order=desc',
      '-f',
      'per_page=100',
      '-f',
      'page=1',
    ]);
    expect(runCommand).toHaveBeenNthCalledWith(2, 'gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      'q=project:example-org/7 is:issue is:open "Sender: sender@example.com" in:body',
      '-f',
      'sort=updated',
      '-f',
      'order=desc',
      '-f',
      'per_page=100',
      '-f',
      'page=2',
    ]);
  });

  it('stops after a search page has fewer than 100 items', async () => {
    const runCommand = pagedRepositorySearchRunner([
      [
        {
          html_url: 'https://github.com/example-org/example-tasks/issues/1',
          title: 'Waiting task',
          body: 'Sender: sender@example.com',
        },
      ],
    ]);
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.searchOpenTasksRecordingSender(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'sender@example.com',
      ),
    ).resolves.toHaveLength(1);
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it('fails after the tenth full search page instead of dropping results', async () => {
    const searchItemsByPage = Array.from({ length: 10 }, (_, pageIndex) =>
      Array.from({ length: 100 }, (_, itemIndex) => ({
        html_url: `https://github.com/example-org/example-tasks/issues/${pageIndex * 100 + itemIndex + 1}`,
        title: `Other sender ${pageIndex * 100 + itemIndex + 1}`,
        body: 'Sender: other@example.com',
      })),
    );
    const runCommand = pagedRepositorySearchRunner(searchItemsByPage);
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.searchOpenTasksRecordingSender(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'sender@example.com',
      ),
    ).rejects.toThrow(
      'sender search has more than 1000 results for sender@example.com',
    );
    expect(runCommand).toHaveBeenCalledTimes(10);
    expect(runCommand).not.toHaveBeenNthCalledWith(11, 'gh', expect.anything());
  });

  it('records a conversation when the candidate body has a line in the same space', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    const candidate = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/1',
      title: 'Task 1',
      body: 'Conversation id: spaces/AAA/threads/T9\nother text',
    };

    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(candidate, 'spaces/AAA'),
    ).resolves.toBe(true);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('does not match a space key that is only a prefix of another space', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    const candidate = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/1',
      title: 'Task 1',
      body: 'Conversation id: spaces/AAA/threads/T9\nother text',
    };

    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(candidate, 'spaces/AA'),
    ).resolves.toBe(false);
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it('records a conversation when only a candidate comment has its exact record line', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'Conversation id: spaces/AAA/threads/T1',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });
    const candidate = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/1',
      title: 'Task 1',
      body: 'No conversation record in body',
    };

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(candidate, 'spaces/AAA/threads/T1'),
    ).resolves.toBe(true);
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'does not record an ingest-written comment',
      body: 'No conversation record in body',
      comment: ingestWrittenComment('spaces/AAA/threads/T1'),
      expected: false,
    },
    {
      name: 'records a human-written comment',
      body: 'No conversation record in body',
      comment: 'Conversation id: spaces/AAA/threads/T1',
      expected: true,
    },
    {
      name: 'records a body line',
      body: 'Conversation id: spaces/AAA/threads/T1',
      comment: 'Human note without a conversation record',
      expected: true,
    },
  ])('$name as a conversation record', async ({ body, comment, expected }) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            { body: comment, created_at: '2026-12-20T00:01:00Z' },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body,
        },
        'spaces/AAA/threads/T1',
      ),
    ).resolves.toBe(expected);
  });

  it.each([
    {
      name: 'records an agent-written table comment',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '| 送信 | synthetic message |',
        '| スレッド | thread-001 |',
      ].join('\n'),
      expected: true,
    },
    {
      name: 'records an agent-written table comment with a backticked thread',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '| 送信 | synthetic message |',
        '| スレッド | `thread-001` |',
      ].join('\n'),
      expected: true,
    },
    {
      name: 'records an agent-written labelled-line comment',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '- 送信: synthetic message',
        '- スレッド ID: thread-001',
      ].join('\n'),
      expected: true,
    },
    {
      name: 'records an agent-written sent-mail line with the Gmail thread id inline',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '- メール: To=recipient@example.com、Cc=cc@example.com、件名=Re: synthetic subject、Gmail スレッド ID=thread-001、返信先 Message-ID=<synthetic@mail.example.com>',
      ].join('\n'),
      expected: true,
    },
    {
      name: 'does not record an inline thread id on a line without a recipient',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '- メール: 件名=Re: synthetic subject、Gmail スレッド ID=thread-001',
      ].join('\n'),
      expected: false,
    },
    {
      name: 'does not record an investigation sentence with a send row',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '| 送信 | synthetic message |',
        '会話 ID thread-001 で一致した',
      ].join('\n'),
      expected: false,
    },
    {
      name: 'does not record an agent thread field without a send field',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '| スレッド | thread-001 |',
      ].join('\n'),
      expected: false,
    },
    {
      name: 'does not record a different agent thread value',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        '| 送信 | synthetic message |',
        '| スレッド | thread-0012 |',
      ].join('\n'),
      expected: false,
    },
    {
      name: 'does not record an ingest-written comment with both fields',
      comment: ingestWrittenComment(
        ['| 送信 | synthetic message |', '| スレッド | thread-001 |'].join(
          '\n',
        ),
      ),
      expected: false,
    },
  ])('$name as a conversation record', async ({ comment, expected }) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            { body: comment, created_at: '2026-12-20T00:01:00Z' },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Synthetic task',
          body: 'No conversation record in body',
        },
        'thread-001',
      ),
    ).resolves.toBe(expected);
  });

  it.each([
    {
      name: 'matches a full thread id line in an agent report to its space key',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        'Conversation id: spaces/AAA/threads/T1',
        'Replied in the thread.',
      ].join('\n'),
      expected: true,
    },
    {
      name: 'does not match a thread id line of another space in an agent report',
      comment: [
        'From: :robot: general (claude-opus-5-5)',
        '',
        'Conversation id: spaces/AAAB/threads/T1',
        'Replied in the thread.',
      ].join('\n'),
      expected: false,
    },
  ])('$name', async ({ comment, expected }) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            { body: comment, created_at: '2026-12-20T00:01:00Z' },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Synthetic task',
          body: 'No conversation record in body',
        },
        'spaces/AAA',
      ),
    ).resolves.toBe(expected);
  });

  it('does not record a conversation when neither body nor comments has its exact record line', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'Conversation id: spaces/BBB/threads/T2',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });
    const candidate = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/1',
      title: 'Task 1',
      body: 'Conversation id: spaces/BBB/threads/T2',
    };

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(candidate, 'spaces/AAA/threads/T1'),
    ).resolves.toBe(false);
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it('returns false and runs no command for an empty conversation id', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    const candidate = {
      issueUrl: 'https://github.com/example-owner/example-repo/issues/1',
      title: 'Task 1',
      body: 'Conversation id: spaces/AAA/threads/T1',
    };

    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(candidate, '  \n'),
    ).resolves.toBe(false);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('rejects an empty assignee login: %j', (login) => {
    const { runner } = runnerReturning('{}');
    expect(
      () =>
        new GhCliInboundTaskRepository(
          runner,
          login,
          undefined,
          noWaitGitHubSearchPacer,
        ),
    ).toThrow(Error);
  });

  it('searches open issues of the task repository and returns their URLs and titles', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({
        total_count: 1,
        items: [
          { html_url: 'https://github.com/o/r/issues/7', title: 'Task 7' },
        ],
      }),
    );
    const tasks = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );
    expect(tasks).toEqual([
      { issueUrl: 'https://github.com/o/r/issues/7', title: 'Task 7' },
    ]);
    expect(runCommand.mock.calls[0][1]).toContain(
      'q=project:o/7 is:issue is:open "thread-1" in:body',
    );
    expect(runCommand.mock.calls[0][1]).not.toContain('in:comments');
  });

  it('keeps the default candidate limit and request count', async () => {
    const searchItems = Array.from({ length: 10 }, (_, index) => ({
      html_url: `https://github.com/o/r/issues/${index + 1}`,
      title: `Task ${index + 1}`,
      body: `thread-1 in task ${index + 1}`,
    }));
    const runCommand = pagedRepositorySearchRunner([searchItems]);

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toHaveLength(10);

    const searchCalls = runCommand.mock.calls.filter(([, args]) =>
      args.includes('search/issues'),
    );
    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0][1]).toContain('per_page=10');
    expect(searchCalls[0][1]).not.toContain('page=');
  });

  it('returns all matching pages when the meeting-notes name search limit is 1000', async () => {
    const searchItemsByPage = [
      ...Array.from({ length: 2 }, (_, pageIndex) =>
        Array.from({ length: 100 }, (_, itemIndex) => {
          const issueNumber = pageIndex * 100 + itemIndex + 1;
          return {
            html_url: `https://github.com/o/r/issues/${issueNumber}`,
            title: `Matching task ${issueNumber}`,
            body: 'QZX appears in this task',
          };
        }),
      ),
      Array.from({ length: 30 }, (_, itemIndex) => {
        const issueNumber = 201 + itemIndex;
        return {
          html_url: `https://github.com/o/r/issues/${issueNumber}`,
          title: `Matching task ${issueNumber}`,
          body: 'QZX appears in this task',
        };
      }),
    ];
    const runCommand = pagedRepositorySearchRunner(searchItemsByPage);

    const tasks = await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'QZX',
      { limit: 1000 },
    );

    expect(tasks).toHaveLength(230);
    expect(tasks.map(({ issueUrl }) => issueUrl)).toEqual(
      Array.from(
        { length: 230 },
        (_, index) => `https://github.com/o/r/issues/${index + 1}`,
      ),
    );

    const searchCalls = runCommand.mock.calls.filter(([, args]) =>
      args.includes('search/issues'),
    );
    expect(searchCalls).toHaveLength(3);
    for (const [index, [, args]] of searchCalls.entries()) {
      expect(args).toContain('per_page=100');
      expect(args).toContain(`page=${index + 1}`);
    }
  });

  it('searches bodies and comments when comment inclusion is requested', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 0, items: [] }),
    );

    await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      '12345678',
      { includeComments: true },
    );

    expect(runCommand.mock.calls[0][1]).toContain(
      'q=project:o/7 is:issue is:open "12345678" in:body,comments',
    );
  });

  it.each([
    {
      name: 'excludes an ingest-written comment identifier',
      body: 'Task body without the identifier',
      comment: ingestWrittenComment('12345678'),
      expected: [],
    },
    {
      name: 'returns an identifier in a human-written comment',
      body: 'Task body without the identifier',
      comment: 'Human note about identifier 12345678',
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Task body without the identifier',
          summary: 'Task body without the identifier',
        },
      ],
    },
    {
      name: 'returns an identifier in the task body',
      body: 'Task body records identifier 12345678',
      comment: 'Human note without the identifier',
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Task body records identifier 12345678',
          summary: 'Task body records identifier 12345678',
        },
      ],
    },
  ])(
    '$name when searching comments for an identifier',
    async ({ body, comment, expected }) => {
      const runCommand = repositorySearchRunner(
        [
          {
            html_url: 'https://github.com/example/tasks/issues/1',
            title: 'Sample task',
            state: 'open',
            body,
          },
        ],
        { '1': [{ body: comment, created_at: '2026-12-20T00:01:00Z' }] },
      );

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioning(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          '12345678',
          {
            includeComments: true,
          },
        ),
      ).resolves.toEqual(expected);
    },
  );

  it('attaches only the non-inbound comment bodies to each returned task when comment bodies are requested', async () => {
    const runCommand = repositorySearchRunner(
      [
        {
          html_url: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          state: 'open',
          body: 'Task body mentions 株式会社見本鉄工',
        },
      ],
      {
        '1': [
          {
            body: 'Human note about 株式会社見本鉄工',
            created_at: '2026-12-20T00:01:00Z',
          },
          {
            body: ingestWrittenComment('09000000001'),
            created_at: '2026-12-20T00:02:00Z',
          },
        ],
      },
    );

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        '株式会社',
        { includeComments: true, includeCommentBodies: true },
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        issueUrl: 'https://github.com/example/tasks/issues/1',
        commentBodies: ['Human note about 株式会社見本鉄工'],
      }),
    ]);
  });

  it('returns a task when an inbound-written comment contains the caller phone number and inbound comments are included', async () => {
    const runCommand = repositorySearchRunner(
      [
        {
          html_url: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          state: 'open',
          body: 'Task body without the phone number',
        },
      ],
      {
        '1': [
          {
            body: ingestWrittenComment('09000000001'),
            created_at: '2026-12-20T00:01:00Z',
          },
        ],
      },
    );

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        '09000000001',
        {
          includeComments: true,
          includeInboundWrittenComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/1',
        title: 'Sample task',
        body: 'Task body without the phone number',
        summary: 'Task body without the phone number',
      },
    ]);
  });

  it.each([
    'From: :robot: developer (model)\n\n- 発信者 09000000001 から折り返し待ち',
    'From: :robot: developer (model)\n\n電話番号: 09000000001',
    'From: :robot: developer (model)\n\n- 相手の番号は 09000000001 です',
  ])(
    'returns a task when an agent-written comment contains the caller phone number: %s',
    async (comment) => {
      const runCommand = repositorySearchRunner(
        [
          {
            html_url: 'https://github.com/example/tasks/issues/1',
            title: 'Sample task',
            state: 'open',
            body: 'Task body without the phone number',
          },
        ],
        {
          '1': [{ body: comment, created_at: '2026-12-20T00:01:00Z' }],
        },
      );

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioning(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          '09000000001',
          {
            includeComments: true,
            includeInboundWrittenComments: true,
          },
        ),
      ).resolves.toEqual([
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Task body without the phone number',
          summary: 'Task body without the phone number',
        },
      ]);
    },
  );

  it('does not return an inbound-written comment match without inbound comment inclusion', async () => {
    const runCommand = repositorySearchRunner(
      [
        {
          html_url: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          state: 'open',
          body: 'Task body without the phone number',
        },
      ],
      {
        '1': [
          {
            body: ingestWrittenComment('09000000001'),
            created_at: '2026-12-20T00:01:00Z',
          },
        ],
      },
    );

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        '09000000001',
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([]);
  });

  it('searches platform identifiers in inbound-record comments when enabled', async () => {
    const identifier = '900001';
    const candidate = {
      issueUrl: 'https://github.com/example/tasks/issues/1',
      title: 'Sample task',
      body: 'Task body without the identifier',
      summary: 'Task body without the identifier',
    };
    const search = async (
      issue: unknown,
      comment: unknown,
      options: {
        includeComments: boolean;
        includeInboundWrittenComments?: boolean;
      },
      useAnySearch = false,
    ) => {
      const runCommand = repositorySearchRunner(
        [
          {
            html_url: candidate.issueUrl,
            title: candidate.title,
            state: 'open',
            body: issue,
          },
        ],
        { '1': [{ body: comment, created_at: '2026-12-20T00:01:00Z' }] },
      );
      const repository = new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      );
      return useAnySearch
        ? repository.searchOpenTasksMentioningAny(
            {
              taskRepository: 'example/tasks',
              projectUrl: 'https://github.com/users/example/projects/7',
            },
            [identifier],
            options,
          )
        : repository.searchOpenTasksMentioning(
            {
              taskRepository: 'example/tasks',
              projectUrl: 'https://github.com/users/example/projects/7',
            },
            identifier,
            options,
          );
    };

    await expect(
      search(
        'Task body without the identifier',
        ingestWrittenComment(identifier),
        { includeComments: true, includeInboundWrittenComments: true },
      ),
    ).resolves.toEqual([candidate]);
    await expect(
      search(
        'Task body without the identifier',
        ingestWrittenComment(identifier),
        { includeComments: true },
      ),
    ).resolves.toEqual([]);
    await expect(
      search(
        `Task body records ${identifier}`,
        'Ordinary note without the identifier',
        {
          includeComments: true,
        },
        true,
      ),
    ).resolves.toEqual([
      {
        ...candidate,
        body: `Task body records ${identifier}`,
        summary: `Task body records ${identifier}`,
      },
    ]);
    await expect(
      search(
        'Task body without the identifier',
        `Ordinary note mentions ${identifier}`,
        { includeComments: true },
        true,
      ),
    ).resolves.toEqual([candidate]);
  });

  it('searches titles and bodies when title inclusion is requested', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 0, items: [] }),
    );

    await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'PROJ-374',
      { includeTitle: true },
    );

    expect(runCommand).toHaveBeenNthCalledWith(1, 'gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      'q=project:o/7 is:issue is:open "PROJ-374" in:title,body',
      '-f',
      'sort=updated',
      '-f',
      'order=desc',
      '-f',
      'per_page=10',
    ]);
  });

  it('returns a recent open task whose title contains the term', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : {
            stdout: args.includes('search/issues')
              ? JSON.stringify({ total_count: 0, items: [] })
              : JSON.stringify([
                  {
                    html_url: 'https://github.com/o/r/issues/374',
                    title: 'PROJ-374 sample task',
                    state: 'open',
                    body: 'sample body',
                  },
                ]),
            stderr: '',
            exitCode: 0,
          },
    );

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'PROJ-374',
        { includeTitle: true },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/374',
        title: 'PROJ-374 sample task',
        body: 'sample body',
        summary: 'sample body',
      },
    ]);
  });

  it.each([
    {
      name: 'matches an ASCII name in a human-written comment',
      term: 'QZX',
      body: 'Waiting task body without the name',
      title: 'Waiting task',
      comment: 'QZX replied in the talk room.',
      expected: true,
    },
    {
      name: 'matches an ASCII name in the title with a separator',
      term: 'QZX',
      body: 'Waiting task body',
      title: 'QZX follow-up waiting task',
      comment: 'No name in this comment.',
      expected: true,
    },
    {
      name: 'matches a talk-room number in a human-written comment',
      term: '12345678',
      body: 'Waiting task body',
      title: 'Waiting task',
      comment: 'Talk room No:12345678 received a reply.',
      expected: true,
    },
    {
      name: 'does not match an ASCII name embedded in another identifier',
      term: 'QZX',
      body: 'Waiting task body contains QZXX only',
      title: 'Waiting task',
      comment: 'xqzx1 is unrelated.',
      expected: false,
    },
    {
      name: 'keeps substring matching for a non-ASCII corporate name',
      term: '株式会社サンプル商事',
      body: 'Waiting task body',
      title: 'Waiting task',
      comment: '株式会社サンプル商事から返信がありました。',
      expected: true,
    },
    {
      name: 'matches a Japanese person name with an honorific in a comment',
      term: '佐藤',
      body: 'Waiting task body',
      title: 'Waiting task',
      comment: '佐藤様から返信がありました。',
      expected: true,
    },
    {
      name: 'does not match a Japanese person name without an honorific',
      term: '佐藤',
      body: 'Waiting task body',
      title: 'Waiting task',
      comment: '佐藤から返信がありました。',
      expected: false,
    },
  ])(
    '$name with counterparty-name matching enabled',
    async ({ term, body, title, comment, expected }) => {
      const runCommand = repositorySearchRunner(
        [
          {
            html_url: 'https://github.com/example/tasks/issues/1',
            title,
            state: 'open',
            body,
          },
        ],
        { '1': [{ body: comment, created_at: '2026-12-20T00:01:00Z' }] },
      );

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioning(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          term,
          {
            includeTitle: true,
            includeComments: true,
            matchAsCounterpartyName: true,
          },
        ),
      ).resolves.toEqual(
        expected
          ? [
              {
                issueUrl: 'https://github.com/example/tasks/issues/1',
                title,
                body,
                summary: body,
              },
            ]
          : [],
      );
    },
  );

  it.each([
    {
      name: 'returns an issue found only in the recent REST list',
      searchItems: [],
      recentItems: [
        {
          html_url: 'https://github.com/o/r/issues/20',
          title: 'Recent task',
          state: 'open',
          body: 'From: :robot: general (test-model)\n\nRecent thread-1 report',
        },
      ],
      expected: [
        {
          issueUrl: 'https://github.com/o/r/issues/20',
          title: 'Recent task',
          body: 'From: :robot: general (test-model)\n\nRecent thread-1 report',
          summary: 'Recent thread-1 report',
        },
      ],
    },
    {
      name: 'merges an issue found in both sources exactly once',
      searchItems: [
        {
          html_url: 'https://github.com/o/r/issues/21',
          title: 'Duplicate task',
          body: 'thread-1 from search',
        },
      ],
      recentItems: [
        {
          html_url: 'https://github.com/o/r/issues/21',
          title: 'Duplicate task',
          state: 'open',
          body: 'thread-1 from recent list',
        },
      ],
      expected: [
        {
          issueUrl: 'https://github.com/o/r/issues/21',
          title: 'Duplicate task',
          body: 'thread-1 from recent list',
          summary: 'thread-1 from recent list',
        },
      ],
    },
    {
      name: 'excludes a recent issue whose body does not contain the term',
      searchItems: [],
      recentItems: [
        {
          html_url: 'https://github.com/o/r/issues/22',
          title: 'Unrelated task',
          state: 'open',
          body: 'another conversation',
        },
      ],
      expected: [],
    },
    {
      name: 'skips a pull request whose body contains the term',
      searchItems: [],
      recentItems: [
        {
          html_url: 'https://github.com/o/r/pull/23',
          title: 'Matching pull request',
          state: 'open',
          body: 'thread-1',
          pull_request: { url: 'https://api.github.com/repos/o/r/pulls/23' },
        },
      ],
      expected: [],
    },
  ])('$name', async ({ searchItems, recentItems, expected }) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : {
            stdout: isBoardRecentItemsCall(args)
              ? emptyBoardPageStdout
              : args.includes('search/issues')
                ? JSON.stringify({
                    total_count: searchItems.length,
                    items: searchItems,
                  })
                : JSON.stringify(recentItems),
            stderr: '',
            exitCode: 0,
          },
    );
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      repository.searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual(expected);
  });

  it('uses the injected clock minus the recent issue window for the REST request', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 0, items: [] }),
    );
    const clock = () => new Date('2026-12-19T15:00:00Z');
    await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      clock,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );
    expect(runCommand.mock.calls[1]).toEqual([
      'gh',
      [
        'api',
        'repos/o/r/issues?state=open&since=2026-12-19T14:50:00.000Z&per_page=100',
      ],
    ]);
    expect(
      new Date(clock().getTime() - RECENT_OPEN_ISSUE_WINDOW_MS).toISOString(),
    ).toBe('2026-12-19T14:50:00.000Z');
  });

  const boardPageResult = (
    nodes: unknown[],
    pageInfo: { hasNextPage: boolean; endCursor: string | null } = {
      hasNextPage: false,
      endCursor: null,
    },
    ownerField: 'user' | 'organization' = 'user',
  ) => ({
    stdout: JSON.stringify({
      data: { [ownerField]: { projectV2: { items: { pageInfo, nodes } } } },
    }),
    stderr: '',
    exitCode: 0,
  });

  const boardIssueNode = (issue: {
    url: string;
    title: string;
    body: string | null;
    state: string;
    updatedAt: string;
  }) => ({
    content: {
      __typename: 'Issue',
      url: issue.url,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      createdAt: issue.updatedAt,
      updatedAt: issue.updatedAt,
    },
  });

  it('returns an open board issue in another repository that the search index has not returned yet', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args))
        return boardPageResult([
          boardIssueNode({
            url: 'https://github.com/example-org/other-repo/issues/31',
            title: 'Other repository task',
            body: 'thread-1 request',
            state: 'OPEN',
            updatedAt: '2026-12-19T14:59:00Z',
          }),
        ]);
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        () => new Date('2026-12-19T15:00:00Z'),
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-org/other-repo/issues/31',
        title: 'Other repository task',
        body: 'thread-1 request',
        summary: 'thread-1 request',
      },
    ]);
  });

  it('keeps only open issues updated inside the recent window from the board listing', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args))
        return boardPageResult([
          boardIssueNode({
            url: 'https://github.com/example-org/other-repo/issues/41',
            title: 'Closed task',
            body: 'thread-1 closed',
            state: 'CLOSED',
            updatedAt: '2026-12-19T14:59:00Z',
          }),
          boardIssueNode({
            url: 'https://github.com/example-org/other-repo/issues/42',
            title: 'Stale task',
            body: 'thread-1 stale',
            state: 'OPEN',
            updatedAt: '2026-12-19T14:49:59Z',
          }),
          {
            content: {
              __typename: 'PullRequest',
              url: 'https://github.com/example-org/other-repo/pull/43',
              title: 'Pull request',
              body: 'thread-1 pull request',
              state: 'OPEN',
              createdAt: '2026-12-19T14:59:00Z',
              updatedAt: '2026-12-19T14:59:00Z',
            },
          },
          { content: null },
          boardIssueNode({
            url: 'https://github.com/example-org/other-repo/issues/44',
            title: 'Open task',
            body: 'thread-1 open',
            state: 'OPEN',
            updatedAt: '2026-12-19T14:50:00Z',
          }),
        ]);
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        () => new Date('2026-12-19T15:00:00Z'),
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-org/other-repo/issues/44',
        title: 'Open task',
        body: 'thread-1 open',
        summary: 'thread-1 open',
      },
    ]);
  });

  it('follows the board cursor until the last page of recent items', async () => {
    const boardCalls: string[][] = [];
    const boardIssue = (issueNumber: number) =>
      boardIssueNode({
        url: `https://github.com/example-org/other-repo/issues/${issueNumber}`,
        title: `Board task ${issueNumber}`,
        body: 'thread-1 page',
        state: 'OPEN',
        updatedAt: '2026-12-19T14:59:00Z',
      });
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) {
        boardCalls.push(args);
        return args.includes('after=cursor-1')
          ? boardPageResult([boardIssue(52)])
          : boardPageResult([boardIssue(51)], {
              hasNextPage: true,
              endCursor: 'cursor-1',
            });
      }
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        () => new Date('2026-12-19T15:00:00Z'),
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-org/other-repo/issues/51',
        title: 'Board task 51',
        body: 'thread-1 page',
        summary: 'thread-1 page',
      },
      {
        issueUrl: 'https://github.com/example-org/other-repo/issues/52',
        title: 'Board task 52',
        body: 'thread-1 page',
        summary: 'thread-1 page',
      },
    ]);
    expect(boardCalls).toHaveLength(2);
    expect(boardCalls[1]).toContain('after=cursor-1');
  });

  it('fails instead of truncating when the board has more recent-item pages than the limit', async () => {
    const boardCalls: string[][] = [];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) {
        boardCalls.push(args);
        return boardPageResult([], { hasNextPage: true, endCursor: 'next' });
      }
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        () => new Date('2026-12-19T15:00:00Z'),
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).rejects.toThrow(
      `more than ${BOARD_RECENT_ITEMS_MAX_PAGES} pages of items`,
    );
    expect(boardCalls).toHaveLength(BOARD_RECENT_ITEMS_MAX_PAGES);
  });

  it('queries the organization root and the window date for an organization board', async () => {
    const boardCalls: string[][] = [];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) {
        boardCalls.push(args);
        return boardPageResult([], undefined, 'organization');
      }
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      () => new Date('2026-12-19T15:00:00Z'),
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/orgs/example-org/projects/7',
      },
      'thread-1',
    );
    expect(boardCalls).toHaveLength(1);
    expect(boardCalls[0]).toEqual(
      expect.arrayContaining([
        'owner=example-org',
        'number=7',
        'searchQuery=is:issue is:open updated:>=2026-12-19',
      ]),
    );
    expect(
      boardCalls[0].some(
        (arg) =>
          arg.startsWith('query=') &&
          arg.includes('organization(login: $owner)'),
      ),
    ).toBe(true);
  });

  it('throws a plain error when the board listing command fails without a rate limit', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args))
        return {
          stdout: '',
          stderr: 'gh: Could not resolve to a User (HTTP 404)',
          exitCode: 1,
        };
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const error = await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      () => new Date('2026-12-19T15:00:00Z'),
      noWaitGitHubSearchPacer,
    )
      .searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
    expect(String(error)).toContain('Could not resolve to a User');
  });

  it('throws an inbound search rate-limit error when the board listing is rate limited', async () => {
    const boardRateLimitStderr =
      'gh wrapper: GitHub REST core quota has 0 left; refusing until 2026-12-19T16:00:00Z. Wait until then.';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args))
        return { stdout: '', stderr: boardRateLimitStderr, exitCode: 1 };
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const error = await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      () => new Date('2026-12-19T15:00:00Z'),
      noWaitGitHubSearchPacer,
    )
      .searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboundSearchRateLimitError);
    expect(error).toMatchObject({
      resetAtEpochSeconds: Date.parse('2026-12-19T16:00:00Z') / 1000,
    });
  });

  it('throws when the board response does not have the expected shape', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args))
        return { stdout: '{"data":{"user":null}}', stderr: '', exitCode: 0 };
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        () => new Date('2026-12-19T15:00:00Z'),
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).rejects.toThrow('project board response has an unexpected shape at user');
  });

  describe('listOpenBoardTasks', () => {
    const openBoardPageResult = (
      nodes: unknown[],
      pageInfo: { hasNextPage: boolean; endCursor: string | null } = {
        hasNextPage: false,
        endCursor: null,
      },
      ownerField: 'user' | 'organization' = 'user',
    ) => ({
      stdout: JSON.stringify({
        data: {
          [ownerField]: {
            projectV2: { items: { pageInfo, nodes } },
          },
        },
      }),
      stderr: '',
      exitCode: 0,
    });

    const openBoardIssueNode = (issue: {
      url: string;
      title: string;
      body: string | null;
      comments: {
        totalCount: number;
        nodes: { body: string; createdAt: string }[];
      };
    }) => ({
      content: {
        __typename: 'Issue',
        url: issue.url,
        title: issue.title,
        body: issue.body,
        state: 'OPEN',
        updatedAt: '2026-12-19T14:59:00Z',
        comments: issue.comments,
      },
    });

    it('paginates every open board issue and returns non-inbound comment bodies', async () => {
      const boardCalls: string[][] = [];
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardOpenItemsCall(args)) {
          boardCalls.push(args);
          return args.includes('after=cursor-1')
            ? openBoardPageResult([
                openBoardIssueNode({
                  url: 'https://github.com/example-org/other-repo/issues/52',
                  title: 'Second board task',
                  body: 'body two',
                  comments: {
                    totalCount: 1,
                    nodes: [
                      {
                        body: 'ordinary comment',
                        createdAt: '2026-12-19T00:00:00Z',
                      },
                    ],
                  },
                }),
              ])
            : openBoardPageResult(
                [
                  openBoardIssueNode({
                    url: 'https://github.com/example-org/other-repo/issues/51',
                    title: 'First board task',
                    body: 'body one',
                    comments: {
                      totalCount: 3,
                      nodes: [
                        {
                          body: 'ordinary comment',
                          createdAt: '2026-12-19T00:00:00Z',
                        },
                        {
                          body: `${inboundHeader}\n\nInbound message body`,
                          createdAt: '2026-12-19T00:01:00Z',
                        },
                      ],
                    },
                  }),
                ],
                { hasNextPage: true, endCursor: 'cursor-1' },
              );
        }
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              { body: 'ordinary comment', created_at: '2026-12-19T00:00:00Z' },
              {
                body: `${inboundHeader}\n\nInbound message body`,
                created_at: '2026-12-19T00:01:00Z',
              },
              { body: 'overflow comment', created_at: '2026-12-19T00:02:00Z' },
            ]),
            stderr: '',
            exitCode: 0,
          };
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).listOpenBoardTasks({
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        }),
      ).resolves.toEqual([
        {
          issueUrl: 'https://github.com/example-org/other-repo/issues/51',
          title: 'First board task',
          body: 'body one',
          commentBodies: ['ordinary comment', 'overflow comment'],
          commentRecords: [
            {
              createdAtIso: '2026-12-19T00:00:00Z',
              body: 'ordinary comment',
            },
            {
              createdAtIso: '2026-12-19T00:01:00Z',
              body: `${inboundHeader}\n\nInbound message body`,
            },
            {
              createdAtIso: '2026-12-19T00:02:00Z',
              body: 'overflow comment',
            },
          ],
        },
        {
          issueUrl: 'https://github.com/example-org/other-repo/issues/52',
          title: 'Second board task',
          body: 'body two',
          commentBodies: ['ordinary comment'],
          commentRecords: [
            {
              createdAtIso: '2026-12-19T00:00:00Z',
              body: 'ordinary comment',
            },
          ],
        },
      ]);
      expect(boardCalls).toHaveLength(2);
      expect(boardCalls[1]).toContain('after=cursor-1');
    });

    it('gives each board task its comment creation times from the listing when every comment is listed', async () => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardOpenItemsCall(args))
          return openBoardPageResult([
            openBoardIssueNode({
              url: 'https://github.com/example-org/other-repo/issues/61',
              title: 'Board task with dated comments',
              body: 'body sixty-one',
              comments: {
                totalCount: 2,
                nodes: [
                  {
                    body: 'first dated comment',
                    createdAt: '2026-12-20T09:00:00Z',
                  },
                  {
                    body: 'second dated comment',
                    createdAt: '2026-12-22T10:00:00Z',
                  },
                ],
              },
            }),
          ]);
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).listOpenBoardTasks({
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        }),
      ).resolves.toEqual([
        {
          issueUrl: 'https://github.com/example-org/other-repo/issues/61',
          title: 'Board task with dated comments',
          body: 'body sixty-one',
          commentBodies: ['first dated comment', 'second dated comment'],
          commentRecords: [
            {
              createdAtIso: '2026-12-20T09:00:00Z',
              body: 'first dated comment',
            },
            {
              createdAtIso: '2026-12-22T10:00:00Z',
              body: 'second dated comment',
            },
          ],
        },
      ]);
      expect(
        runCommand.mock.calls.some(([, args]) =>
          args.some((arg) => arg.endsWith('/comments')),
        ),
      ).toBe(false);
    });

    it('reuses the listed comment times when a whitespace-insensitive search returns a board-only match', async () => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardOpenItemsCall(args))
          return openBoardPageResult([
            openBoardIssueNode({
              url: 'https://github.com/example-org/other-repo/issues/62',
              title: 'Unrelated title',
              body: 'Unrelated body',
              comments: {
                totalCount: 1,
                nodes: [
                  {
                    body: 'Sample Cleaning Store North asked for a callback.',
                    createdAt: '2026-12-22T10:00:00Z',
                  },
                ],
              },
            }),
          ]);
        if (isBoardRecentItemsCall(args))
          return { stdout: emptyBoardPageStdout, stderr: '', exitCode: 0 };
        if (args.includes('search/issues'))
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });

      const tasks = await new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'SampleCleaningStoreNorth',
        {
          includeTitle: true,
          includeComments: true,
          includeCommentBodies: true,
          ignoreWhitespace: true,
        },
      );

      expect(tasks).toEqual([
        expect.objectContaining({
          issueUrl: 'https://github.com/example-org/other-repo/issues/62',
          commentRecords: [
            {
              createdAtIso: '2026-12-22T10:00:00Z',
              body: 'Sample Cleaning Store North asked for a callback.',
            },
          ],
        }),
      ]);
      expect(
        runCommand.mock.calls.some(([, args]) =>
          args.some((arg) => arg.endsWith('/comments')),
        ),
      ).toBe(false);
    });

    it('fails instead of truncating when the open board has too many pages', async () => {
      const boardCalls: string[][] = [];
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardOpenItemsCall(args)) {
          boardCalls.push(args);
          return openBoardPageResult([], {
            hasNextPage: true,
            endCursor: 'next',
          });
        }
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).listOpenBoardTasks({
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        }),
      ).rejects.toThrow(
        `more than ${BOARD_OPEN_ITEMS_MAX_PAGES} pages of items`,
      );
      expect(boardCalls).toHaveLength(BOARD_OPEN_ITEMS_MAX_PAGES);
    });
  });

  it('returns null when the exact-title issue is closed', async () => {
    const { runner } = runnerReturning(
      JSON.stringify([
        {
          html_url: 'https://github.com/o/r/issues/11',
          title: '連絡の記録（宛先なし） 2026-12-13',
          state: 'closed',
        },
      ]),
    );
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).findTaskByExactTitleUpdatedSince({
        taskRepository: 'o/r',
        title: '連絡の記録（宛先なし） 2026-12-13',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).resolves.toBeNull();
  });

  it('returns the exact-title open issue while excluding pull requests and near titles', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify([
        {
          html_url: 'https://github.com/o/r/issues/11',
          title: '連絡の記録（宛先なし） 2026-12-13',
          state: 'open',
        },
        {
          html_url: 'https://github.com/o/r/pull/12',
          title: '連絡の記録（宛先なし） 2026-12-13',
          pull_request: { url: 'https://api.github.com/repos/o/r/pulls/12' },
        },
        {
          html_url: 'https://github.com/o/r/issues/13',
          title: '連絡の記録（宛先なし） 2026-12-14',
          state: 'open',
        },
      ]),
    );
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).findTaskByExactTitleUpdatedSince({
        taskRepository: 'o/r',
        title: '連絡の記録（宛先なし） 2026-12-13',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).resolves.toEqual({
      issueUrl: 'https://github.com/o/r/issues/11',
      title: '連絡の記録（宛先なし） 2026-12-13',
    });
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand).toHaveBeenCalledWith('gh', [
      'api',
      '--paginate',
      'repos/o/r/issues?state=all&since=2026-12-13T00:00:00Z&per_page=100',
      '--jq',
      expect.any(String),
    ]);
  });

  it('returns null when no exact-title issue matches', async () => {
    const { runner } = runnerReturning(
      JSON.stringify([
        {
          html_url: 'https://github.com/o/r/issues/13',
          title: 'another title',
        },
      ]),
    );
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).findTaskByExactTitleUpdatedSince({
        taskRepository: 'o/r',
        title: 'target title',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).resolves.toBeNull();
  });

  it('returns a compact body summary without the report prefix', async () => {
    const { runner } = runnerReturning(
      JSON.stringify({
        total_count: 1,
        items: [
          {
            html_url: 'https://github.com/o/r/issues/8',
            title: 'Task 8',
            body: 'From: :robot: general (test-model)\n\n  First   line\nsecond line',
          },
        ],
      }),
    );
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/8',
        title: 'Task 8',
        body: 'From: :robot: general (test-model)\n\n  First   line\nsecond line',
        summary: 'First line second line',
      },
    ]);
  });

  it('summarizes a calendar-template body by its goal section', async () => {
    const body = [
      'https://contacts.example.com/synthetic',
      '---',
      '[edit this template](https://www.google.com/calendar/event?eid=SYNTHETIC)',
      '',
      '',
      '## ゴール',
      '- Deliver the synthetic report to Example Counterparty by 2026-12-31',
      '',
      '## 次のアクション',
      '- Prepare the synthetic draft',
    ].join('\n');
    const { runner } = runnerReturning(
      JSON.stringify({
        total_count: 1,
        items: [
          {
            html_url: 'https://github.com/o/r/issues/9',
            title: 'Task 9',
            body,
          },
        ],
      }),
    );
    const result = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );
    expect(result[0]?.summary).toBe(
      '- Deliver the synthetic report to Example Counterparty by 2026-12-31',
    );
  });

  it('summarizes each body by the pinned rules for bodies without a goal section', async () => {
    const cases: {
      name: string;
      body: string | null;
      expectedSummary: string;
    }[] = [
      {
        name: 'strips the report prefix and collapses whitespace',
        body: 'From: :robot: general (test-model)\n  First   line\nsecond line',
        expectedSummary: 'First line second line',
      },
      {
        name: 'keeps the first 200 characters',
        body: 'a'.repeat(250),
        expectedSummary: 'a'.repeat(200),
      },
      {
        name: 'collapses template boilerplate when there is no goal heading',
        body: [
          'https://contacts.example.com/synthetic',
          '---',
          '[edit this template](https://www.google.com/calendar/event?eid=SYNTHETIC)',
          '',
          'Some text',
        ].join('\n'),
        expectedSummary:
          'https://contacts.example.com/synthetic --- [edit this template](https://www.google.com/calendar/event?eid=SYNTHETIC) Some text',
      },
      {
        name: 'treats a level 3 goal heading as a near miss',
        body: '### ゴール\n- Synthetic bullet',
        expectedSummary: '### ゴール - Synthetic bullet',
      },
      {
        name: 'treats a goal heading with a suffix as a near miss',
        body: '## ゴールの確認\n- Synthetic bullet',
        expectedSummary: '## ゴールの確認 - Synthetic bullet',
      },
      {
        name: 'returns an empty summary for an empty body',
        body: '',
        expectedSummary: '',
      },
      {
        name: 'returns an empty summary for a null body',
        body: null,
        expectedSummary: '',
      },
      {
        name: 'treats an empty goal section as absent',
        body: '## ゴール\n\n\n## 次のアクション\n- Synthetic action',
        expectedSummary: '## ゴール ## 次のアクション - Synthetic action',
      },
    ];
    for (const { name, body, expectedSummary } of cases) {
      const { runner } = runnerReturning(
        JSON.stringify({
          total_count: 1,
          items: [
            {
              html_url: 'https://github.com/o/r/issues/10',
              title: 'Task 10',
              body,
            },
          ],
        }),
      );
      const result = await new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      );
      expect({ name, summary: result[0]?.summary }).toEqual({
        name,
        summary: expectedSummary,
      });
    }
  });

  it('returns the most recently updated bounded candidates when many matches exist', async () => {
    const items = Array.from({ length: 10 }, (_unused, index) => ({
      html_url: `https://github.com/o/r/issues/${index + 1}`,
      title: `Task ${index + 1}`,
    }));
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 500, items }),
    );
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'x',
      ),
    ).resolves.toEqual(
      items.map(({ html_url: issueUrl, title }) => ({ issueUrl, title })),
    );
    expect(runCommand.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['sort=updated', 'order=desc', 'per_page=10']),
    );
  });

  it('returns more than ten matches with a limit while keeping the default bound', async () => {
    const items = Array.from({ length: 25 }, (_unused, index) => ({
      html_url: `https://github.com/o/r/issues/${index + 1}`,
      title: `Atlas task ${index + 1}`,
    }));
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: items.length, items }),
    );
    const repository = new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'Atlas',
        {
          includeTitle: true,
          limit: 100,
        },
      ),
    ).resolves.toHaveLength(25);
    expect(runCommand.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['sort=updated', 'order=desc', 'per_page=100']),
    );

    await expect(
      repository.searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'Atlas',
        {
          includeTitle: true,
        },
      ),
    ).resolves.toHaveLength(10);
    expect(runCommand.mock.calls[3][1]).toEqual(
      expect.arrayContaining(['sort=updated', 'order=desc', 'per_page=10']),
    );
  });

  it('does not search for an empty term', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    expect(
      await new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        '  ',
      ),
    ).toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('returns no recording matches and runs no command for a blank conversation id', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksRecordingConversation(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        '  \r\n',
      ),
    ).resolves.toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'returns a conversation record in the task body',
      body: 'Conversation id: spaces/AAA/threads/T1',
      comment: 'Human note without a conversation record',
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Conversation id: spaces/AAA/threads/T1',
          summary: 'Conversation id: spaces/AAA/threads/T1',
        },
      ],
    },
  ])(
    '$name when searching for a recorded conversation',
    async ({ body, comment, expected }) => {
      const runCommand = repositorySearchRunner(
        [
          {
            html_url: 'https://github.com/example/tasks/issues/1',
            title: 'Sample task',
            state: 'open',
            body,
          },
        ],
        { '1': [{ body: comment, created_at: '2026-12-20T00:01:00Z' }] },
      );

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksRecordingConversation(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          'spaces/AAA/threads/T1',
        ),
      ).resolves.toEqual(expected);
    },
  );

  it('keeps only issues whose body has the exact conversation record line', async () => {
    const bodyWithRecord = [
      'From: :robot: general (test-model)',
      'Conversation id: thread-1  \r',
      'other text',
    ].join('\n');
    const bodyWithoutRecord =
      'Conversation id: thread-1X\nquoted Conversation id: thread-1';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (
        args.some((arg) =>
          /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(arg),
        )
      )
        return { stdout: '[]', stderr: '', exitCode: 0 };
      if (
        args.some(
          (arg) =>
            arg.startsWith('repos/') && arg.includes('/issues?state=open'),
        )
      )
        return { stdout: '[]', stderr: '', exitCode: 0 };
      if (!args.includes('search/issues'))
        throw new Error(`unexpected command: ${args.join(' ')}`);
      return {
        stdout: JSON.stringify({
          total_count: 3,
          items: [
            {
              html_url: 'https://github.com/o/r/issues/1',
              title: 'Body match',
              body: bodyWithRecord,
            },
            {
              html_url: 'https://github.com/o/r/issues/2',
              title: 'Other record',
              body: bodyWithoutRecord,
            },
            {
              html_url: 'https://github.com/o/r/issues/3',
              title: 'Mention only',
              body: 'The text mentions thread-1 but is not a record line',
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
      };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      repository.searchOpenTasksRecordingConversation(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/1',
        title: 'Body match',
        body: bodyWithRecord,
        summary: 'Conversation id: thread-1 other text',
      },
    ]);
    expect(runCommand).toHaveBeenNthCalledWith(1, 'gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      'q=project:o/7 is:issue is:open "thread-1" in:body',
      '-f',
      'sort=updated',
      '-f',
      'order=desc',
      '-f',
      'per_page=100',
    ]);
    expect(runCommand).toHaveBeenCalledTimes(5);
  });

  it('returns the task with the earliest mention of a sent message id', async () => {
    const sentMessageId = 'a1b2c3d4e5f60001';
    const searchItems = [
      {
        html_url: 'https://github.com/example/tasks/issues/1001',
        title: 'Earlier comment mention',
        state: 'open',
        body: 'Body without the sent message id',
        created_at: '2026-12-18T15:49:55Z',
      },
      {
        html_url: 'https://github.com/example/tasks/issues/1003',
        title: 'Later comment mention',
        state: 'open',
        body: 'Body without the sent message id',
        created_at: '2026-12-19T21:41:04Z',
      },
    ];
    const commentsByIssueNumber: Record<string, unknown[]> = {
      '1001': [
        {
          body: `同じスレッドで送信済みのメッセージ ${sentMessageId} を記録した。`,
          created_at: '2026-12-18T15:49:55Z',
        },
      ],
      '1003': [
        {
          body: `後から ${sentMessageId} を引用した。`,
          created_at: '2026-12-19T21:41:04Z',
        },
      ],
    };
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('graphql')) return noBodyEditsResponse;
      if (args.includes('search/issues')) {
        return {
          stdout: JSON.stringify({
            total_count: searchItems.length,
            items: searchItems,
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      const commentsPath = args.find((arg) =>
        /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(arg),
      );
      if (commentsPath !== undefined) {
        return {
          stdout: JSON.stringify(
            commentsByIssueNumber[commentsPath.split('/')[4]] ?? [],
          ),
          stderr: '',
          exitCode: 0,
        };
      }
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [{ sentMessageId, sentAtIso: '2026-12-18T15:00:00Z' }],
      ),
    ).resolves.toEqual([
      {
        issueUrl: searchItems[0].html_url,
        title: searchItems[0].title,
        body: searchItems[0].body,
        mentionExcerpts: [expect.stringContaining(sentMessageId)],
      },
    ]);
    expect(runCommand.mock.calls[0][1].join(' ')).toContain(
      `"${sentMessageId}"`,
    );
    expect(runCommand.mock.calls[0][1].join(' ')).not.toContain(' in:');
  });

  it.each([
    {
      name: 'excludes an ingest-written sent-message record',
      body: 'Task body without the sent message id',
      comment: ingestWrittenComment('a1b2c3d4e5f60001'),
      expected: [],
    },
    {
      name: 'returns a sent-message id in a human-written comment',
      body: 'Task body without the sent message id',
      comment: 'Human note about a1b2c3d4e5f60001',
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Task body without the sent message id',
          mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60001')],
        },
      ],
    },
    {
      name: 'returns a sent-message id in the task body',
      body: 'Task body records a1b2c3d4e5f60001',
      comment: 'Human note without the sent message id',
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'Sample task',
          body: 'Task body records a1b2c3d4e5f60001',
          mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60001')],
        },
      ],
    },
  ])(
    '$name when searching sent-message records',
    async ({ body, comment, expected }) => {
      const sentMessageId = 'a1b2c3d4e5f60001';
      const runCommand = repositorySearchRunner(
        [
          {
            html_url: 'https://github.com/example/tasks/issues/1',
            title: 'Sample task',
            state: 'open',
            body,
            created_at: '2026-12-20T00:02:00Z',
          },
        ],
        { '1': [{ body: comment, created_at: '2026-12-20T00:03:00Z' }] },
      );

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioningSentMessages(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          [{ sentMessageId, sentAtIso: '2026-12-19T00:00:00Z' }],
        ),
      ).resolves.toEqual(expected);
    },
  );

  it('returns every open task recording a thread after its earliest sent message and excludes earlier or ingest-only mentions', async () => {
    const threadId = 'thread0000000001';
    const sentMessages = [
      { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
      { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
    ];
    const searchItems = [
      {
        html_url: 'https://github.com/example/tasks/issues/1',
        title: 'Task A',
        state: 'open',
        body: 'Task body without a sent message id',
        created_at: '2026-12-20T00:01:00Z',
      },
      {
        html_url: 'https://github.com/example/tasks/issues/2',
        title: 'Task B',
        state: 'open',
        body: `Task body records ${threadId}`,
        created_at: '2026-12-23T00:00:00Z',
      },
      {
        html_url: 'https://github.com/example/tasks/issues/3',
        title: 'Task C',
        state: 'open',
        body: 'Task body without a sent message id',
        created_at: '2026-12-19T23:59:00Z',
      },
      {
        html_url: 'https://github.com/example/tasks/issues/4',
        title: 'Task D',
        state: 'open',
        body: 'Task body without a sent message id',
        created_at: '2026-12-20T00:03:00Z',
      },
    ];
    const commentsByIssueNumber = {
      '1': [
        {
          body: `Human sent-record note for ${threadId}`,
          created_at: '2026-12-20T03:00:00Z',
        },
      ],
      '2': [],
      '3': [
        {
          body: `Human sent-record note for ${threadId}`,
          created_at: '2026-12-19T23:59:00Z',
        },
      ],
      '4': [
        {
          body: ingestWrittenComment(threadId),
          created_at: '2026-12-23T00:00:00Z',
        },
      ],
    };
    const runCommand = repositorySearchRunner(
      searchItems,
      commentsByIssueNumber,
    );

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningConversationAfterSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        threadId,
        sentMessages,
      ),
    ).resolves.toEqual([
      {
        issueUrl: searchItems[0].html_url,
        title: searchItems[0].title,
        body: searchItems[0].body,
        mentionExcerpts: [expect.stringContaining(threadId)],
      },
      {
        issueUrl: searchItems[1].html_url,
        title: searchItems[1].title,
        body: searchItems[1].body,
        mentionExcerpts: [expect.stringContaining(threadId)],
      },
    ]);
    expect(runCommand.mock.calls[0][1].join(' ')).toContain(`"${threadId}"`);

    const blankConversationRunCommand = jest.fn(
      async (_program: string, _args: string[]) => ({
        stdout: '[]',
        stderr: '',
        exitCode: 0,
      }),
    );
    await expect(
      new GhCliInboundTaskRepository(
        {
          runCommand: blankConversationRunCommand,
          spawnInteractive: () => undefined,
        },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningConversationAfterSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        '   ',
        sentMessages,
      ),
    ).resolves.toEqual([]);
    expect(blankConversationRunCommand).not.toHaveBeenCalled();
  });

  it('returns the conversation excerpt from an earlier body revision', async () => {
    const threadId = 'thread0000000001';
    const earlierBody = `Earlier body records ${threadId}`;
    const currentBody = 'Current body no longer records the thread';
    const issueUrl = 'https://github.com/example/tasks/issues/5';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url: issueUrl,
                title: 'Task E',
                state: 'open',
                body: currentBody,
                created_at: '2026-12-20T00:03:00Z',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('graphql'))
        return editsGraphqlResponse(
          1,
          finalEditPage([
            {
              createdAt: '2026-12-20T00:00:00Z',
              diff: earlierBody,
            },
          ]),
        );
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningConversationAfterSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        threadId,
        [
          {
            sentMessageId: 'message0000000001',
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).resolves.toEqual([
      {
        issueUrl,
        title: 'Task E',
        body: currentBody,
        mentionExcerpts: [expect.stringContaining(threadId)],
      },
    ]);
  });

  it('sets mention excerpts for both conversation-id and sent-message-id search results', async () => {
    const threadId = 'thread0000000001';
    const sentMessageId = 'message0000000001';
    const searchItems = [
      {
        html_url: 'https://github.com/example/tasks/issues/6',
        title: 'Task F',
        state: 'open',
        body: `Task records ${sentMessageId} and ${threadId}`,
        created_at: '2026-12-20T00:03:00Z',
      },
    ];
    const runCommand = repositorySearchRunner(searchItems, { '6': [] });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    const conversationTasks: Array<{
      issueUrl: string;
      title: string;
      mentionExcerpts?: string[];
    }> =
      await repository.searchOpenTasksMentioningConversationAfterSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        threadId,
        [{ sentMessageId, sentAtIso: '2026-12-20T00:00:00Z' }],
      );
    expect(conversationTasks).toHaveLength(1);
    expect(Array.isArray(conversationTasks[0].mentionExcerpts)).toBe(true);
    const sentMessageTasks: Array<{
      issueUrl: string;
      title: string;
      mentionExcerpts?: string[];
    }> = await repository.searchOpenTasksMentioningSentMessages(
      {
        taskRepository: 'example/tasks',
        projectUrl: 'https://github.com/users/example/projects/7',
      },
      [{ sentMessageId, sentAtIso: '2026-12-20T00:00:00Z' }],
    );
    expect(sentMessageTasks).toHaveLength(1);
    expect(Array.isArray(sentMessageTasks[0].mentionExcerpts)).toBe(true);
    expect(sentMessageTasks[0].mentionExcerpts).toEqual([
      expect.stringContaining(sentMessageId),
    ]);
  });

  it('returns the full body for a sent-record task containing a tracker key', async () => {
    const sentMessageId = 'a1b2c3d4e5f60001';
    const body = 'sample body PROJECTA-374 sample tail';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('graphql')) return noBodyEditsResponse;
      if (args.includes('search/issues')) {
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url: 'https://github.com/o/r/issues/7',
                title: 'PROJECTB-7 sample task',
                state: 'open',
                body,
                created_at: '2026-12-18T15:49:55Z',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      return {
        stdout: JSON.stringify([
          {
            body: `sample sent record ${sentMessageId}`,
            created_at: '2026-12-18T15:49:55Z',
          },
        ]),
        stderr: '',
        exitCode: 0,
      };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        [{ sentMessageId, sentAtIso: '2026-12-18T15:00:00Z' }],
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/7',
        title: 'PROJECTB-7 sample task',
        body,
        mentionExcerpts: [expect.stringContaining(sentMessageId)],
      },
    ]);
  });

  it('preserves the full body when a tracker key appears after the compact summary', async () => {
    const body = `${'x'.repeat(220)} PROJECTA-374`;
    const { runner } = runnerReturning(
      JSON.stringify({
        total_count: 1,
        items: [
          {
            html_url: 'https://github.com/o/r/issues/374',
            title: 'Tracker task',
            body,
          },
        ],
      }),
    );

    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'PROJECTA-374',
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        issueUrl: 'https://github.com/o/r/issues/374',
        title: 'Tracker task',
        body,
      }),
    ]);
  });

  it.each([
    {
      name: 'uses the earliest open mention when the earliest mention is closed',
      searchItems: [
        {
          html_url: 'https://github.com/example/tasks/issues/101',
          title: 'Closed owner',
          state: 'closed',
          body: 'No sent id in body',
          created_at: '2026-12-18T15:49:55Z',
        },
        {
          html_url: 'https://github.com/example/tasks/issues/102',
          title: 'Open later mention',
          state: 'open',
          body: 'a1b2c3d4e5f60001',
          created_at: '2026-12-19T21:41:04Z',
        },
      ],
      commentsByIssueNumber: {
        '101': [
          {
            body: 'a1b2c3d4e5f60001',
            created_at: '2026-12-18T15:49:55Z',
          },
        ],
        '102': [],
      },
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/102',
          title: 'Open later mention',
          body: 'a1b2c3d4e5f60001',
          mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60001')],
        },
      ],
    },
    {
      name: 'returns an open earliest owner',
      searchItems: [
        {
          html_url: 'https://github.com/example/tasks/issues/101',
          title: 'Open owner',
          state: 'open',
          body: 'No sent id in body',
          created_at: '2026-12-18T15:49:55Z',
        },
        {
          html_url: 'https://github.com/example/tasks/issues/102',
          title: 'Open later mention',
          state: 'open',
          body: 'a1b2c3d4e5f60001',
          created_at: '2026-12-19T21:41:04Z',
        },
      ],
      commentsByIssueNumber: {
        '101': [
          {
            body: 'a1b2c3d4e5f60001',
            created_at: '2026-12-18T15:49:55Z',
          },
        ],
        '102': [],
      },
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/101',
          title: 'Open owner',
          body: 'No sent id in body',
          mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60001')],
        },
      ],
    },
  ])('$name', async ({ searchItems, commentsByIssueNumber, expected }) => {
    const commentsOfIssue: Record<string, unknown[]> = commentsByIssueNumber;
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: searchItems.length,
            items: searchItems,
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.includes('graphql'))
        return {
          stdout: JSON.stringify({
            data: {
              repository: { issue: { userContentEdits: { totalCount: 0 } } },
            },
          }),
          stderr: '',
          exitCode: 0,
        };
      const commentsPath = args.find((arg) =>
        /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(arg),
      );
      return {
        stdout: JSON.stringify(
          commentsOfIssue[commentsPath?.split('/')[4] ?? ''] ?? [],
        ),
        stderr: '',
        exitCode: 0,
      };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: 'a1b2c3d4e5f60001',
            sentAtIso: '2026-12-18T15:00:00Z',
          },
        ],
      ),
    ).resolves.toEqual(expected);
  });

  it('returns the earliest open owner for each sent id and excludes a later task quoting both', async () => {
    const searchItems = [
      {
        html_url: 'https://github.com/example/tasks/issues/101',
        title: 'Owner A',
        state: 'open',
        body: 'No sent id in body',
        created_at: '2026-12-18T15:49:55Z',
      },
      {
        html_url: 'https://github.com/example/tasks/issues/102',
        title: 'Owner B',
        state: 'open',
        body: 'No sent id in body',
        created_at: '2026-12-18T16:02:10Z',
      },
      {
        html_url: 'https://github.com/example/tasks/issues/103',
        title: 'Later quote',
        state: 'open',
        body: 'No sent ids in body',
        created_at: '2026-12-19T21:41:04Z',
      },
    ];
    const commentsByIssueNumber: Record<string, unknown[]> = {
      '101': [{ body: 'a1b2c3d4e5f60001', created_at: '2026-12-18T15:49:55Z' }],
      '102': [{ body: 'a1b2c3d4e5f60002', created_at: '2026-12-18T16:02:10Z' }],
      '103': [
        {
          body: 'a1b2c3d4e5f60001 a1b2c3d4e5f60002',
          created_at: '2026-12-19T21:41:04Z',
        },
      ],
    };
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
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
      const commentsPath = args.find((arg) =>
        /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(arg),
      );
      return {
        stdout: JSON.stringify(
          commentsByIssueNumber[commentsPath?.split('/')[4] ?? ''] ?? [],
        ),
        stderr: '',
        exitCode: 0,
      };
    });

    const result = await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioningSentMessages(
      {
        taskRepository: 'example/tasks',
        projectUrl: 'https://github.com/users/example/projects/7',
      },
      [
        {
          sentMessageId: 'a1b2c3d4e5f60001',
          sentAtIso: '2026-12-18T15:00:00Z',
        },
        {
          sentMessageId: 'a1b2c3d4e5f60002',
          sentAtIso: '2026-12-18T15:00:00Z',
        },
      ],
    );

    expect(result).toEqual(
      expect.arrayContaining([
        {
          issueUrl: searchItems[0].html_url,
          title: searchItems[0].title,
          body: searchItems[0].body,
          mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60001')],
        },
        {
          issueUrl: searchItems[1].html_url,
          title: searchItems[1].title,
          body: searchItems[1].body,
          mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60002')],
        },
      ]),
    );
    expect(result).toHaveLength(2);
    expect(result).not.toEqual(
      expect.arrayContaining([
        { issueUrl: searchItems[2].html_url, title: searchItems[2].title },
      ]),
    );
  });

  it.each([
    ['| Gmail のメッセージ | a1b2c3d4e5f60003 |', 'a1b2c3d4e5f60003'],
    ['| スレッド | a1b2c3d4e5f60004 |', 'a1b2c3d4e5f60004'],
    ['スレッド ID は `a1b2c3d4e5f60004` です。', 'a1b2c3d4e5f60004'],
    ['送信済みのメッセージ a1b2c3d4e5f60005', 'a1b2c3d4e5f60005'],
    ['| Gmail スレッド ID | `a1b2c3d4e5f60006` |', 'a1b2c3d4e5f60006'],
    ['| Gmail メッセージ ID | `a1b2c3d4e5f60007` |', 'a1b2c3d4e5f60007'],
    [
      '| example recipient email | Gmail id a1b2c3d4e5f60008、SENT |',
      'a1b2c3d4e5f60008',
    ],
  ])(
    'returns an issue for the free-form mention %s',
    async (commentBody, sentMessageId) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) =>
        isBoardRecentItemsCall(args)
          ? boardEmptyResult
          : args.includes('graphql')
            ? noBodyEditsResponse
            : args.includes('search/issues')
              ? {
                  stdout: JSON.stringify({
                    total_count: 1,
                    items: [
                      {
                        html_url: 'https://github.com/o/r/issues/40',
                        title: 'Free-form mention',
                        state: 'open',
                        body: 'No sent message id in body',
                        created_at: '2026-12-19T00:00:00Z',
                      },
                    ],
                  }),
                  stderr: '',
                  exitCode: 0,
                }
              : {
                  stdout: JSON.stringify([
                    {
                      body: commentBody,
                      created_at: '2026-12-19T00:01:00Z',
                    },
                  ]),
                  stderr: '',
                  exitCode: 0,
                },
      );
      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioningSentMessages(
          {
            taskRepository: 'o/r',
            projectUrl: 'https://github.com/users/o/projects/7',
          },
          [{ sentMessageId, sentAtIso: '2026-12-19T00:00:00Z' }],
        ),
      ).resolves.toEqual([
        {
          issueUrl: 'https://github.com/o/r/issues/40',
          title: 'Free-form mention',
          body: 'No sent message id in body',
          mentionExcerpts: [expect.stringContaining(sentMessageId)],
        },
      ]);
    },
  );

  it.each([
    {
      name: 'excludes an item without a state field',
      item: {
        html_url: 'https://github.com/example/tasks/issues/104',
        title: 'Missing state',
        body: 'No id in body',
        created_at: '2026-12-20T00:03:00Z',
      },
      expected: [],
    },
    {
      name: 'excludes a closed item',
      item: {
        html_url: 'https://github.com/example/tasks/issues/105',
        title: 'Closed task',
        state: 'closed',
        body: 'No id in body',
        created_at: '2026-12-20T00:03:00Z',
      },
      expected: [],
    },
  ])('$name', async ({ item, expected }) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('graphql')
          ? noBodyEditsResponse
          : args.includes('search/issues')
            ? {
                stdout: JSON.stringify({ total_count: 1, items: [item] }),
                stderr: '',
                exitCode: 0,
              }
            : {
                stdout: JSON.stringify([
                  {
                    body: 'a1b2c3d4e5f60001',
                    created_at: '2026-12-20T00:03:00Z',
                  },
                ]),
                stderr: '',
                exitCode: 0,
              },
    );
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: 'a1b2c3d4e5f60001',
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).resolves.toEqual(expected);
  });

  it('returns a body mention created within the window', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('graphql')
          ? noBodyEditsResponse
          : args.includes('search/issues')
            ? {
                stdout: JSON.stringify({
                  total_count: 1,
                  items: [
                    {
                      html_url: 'https://github.com/example/tasks/issues/106',
                      title: 'Body recorder',
                      state: 'open',
                      body: 'a1b2c3d4e5f60001',
                      created_at: '2026-12-20T00:03:00Z',
                    },
                  ],
                }),
                stderr: '',
                exitCode: 0,
              }
            : args.includes('graphql')
              ? {
                  stdout: JSON.stringify({
                    data: {
                      repository: {
                        issue: { userContentEdits: { totalCount: 0 } },
                      },
                    },
                  }),
                  stderr: '',
                  exitCode: 0,
                }
              : { stdout: '[]', stderr: '', exitCode: 0 },
    );
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: 'a1b2c3d4e5f60001',
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/106',
        title: 'Body recorder',
        body: 'a1b2c3d4e5f60001',
        mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60001')],
      },
    ]);
  });

  type EditNode = { createdAt: string; diff: string | null };
  type EditPage = {
    nodes: EditNode[];
    hasNextPage: boolean;
    endCursor: string | null;
  };
  const finalEditPage = (nodes: EditNode[]): EditPage => ({
    nodes,
    hasNextPage: false,
    endCursor: null,
  });
  const editsGraphqlResponse = (totalCount: number, page: EditPage) => ({
    stdout: JSON.stringify({
      data: {
        repository: {
          issue: {
            userContentEdits: {
              totalCount,
              pageInfo: {
                hasNextPage: page.hasNextPage,
                endCursor: page.endCursor,
              },
              nodes: page.nodes,
            },
          },
        },
      },
    }),
    stderr: '',
    exitCode: 0,
  });
  const bodyRecorderSearchResponse = (body: string) => ({
    stdout: JSON.stringify({
      total_count: 1,
      items: [
        {
          html_url: 'https://github.com/example/tasks/issues/110',
          title: 'Body recorder',
          state: 'open',
          body,
          created_at: '2026-12-20T00:03:00Z',
        },
      ],
    }),
    stderr: '',
    exitCode: 0,
  });
  const snapshotSentId = 'a1b2c3d4e5f60002';
  const idInBody = `Body mentions ${snapshotSentId}`;
  const idAbsentFromBody = 'Body without the sent id';
  const snapshotCases: {
    name: string;
    currentBody: string;
    pages: EditPage[];
    expectedIssueUrls: string[];
  }[] = [
    {
      name: 'no edits: the id in the body at creation counts',
      currentBody: idInBody,
      pages: [finalEditPage([])],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'no edits: a body without the id does not count',
      currentBody: idAbsentFromBody,
      pages: [finalEditPage([])],
      expectedIssueUrls: [],
    },
    {
      name: 'one edit: the oldest diff has the id and the current body does not',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idInBody,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'one edit: the oldest diff and the current body both have the id',
      currentBody: idInBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idInBody,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'several edits: the oldest diff has the id and newer diffs do not',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:20:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idInBody,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'id added by a later edit: the oldest diff lacks it while a newer diff and the current body have it',
      currentBody: idInBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:20:00Z',
            diff: idInBody,
          },
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
        ]),
      ],
      expectedIssueUrls: [],
    },
    {
      name: 'paging: the oldest diff on the second page has the id',
      currentBody: idAbsentFromBody,
      pages: [
        {
          nodes: [
            {
              createdAt: '2026-12-20T00:20:00Z',
              diff: idAbsentFromBody,
            },
          ],
          hasNextPage: true,
          endCursor: 'cursor-after-newest',
        },
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idInBody,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'paging: the oldest diff on the second page lacks the id while the first page diff and the current body have it',
      currentBody: idInBody,
      pages: [
        {
          nodes: [
            {
              createdAt: '2026-12-20T00:20:00Z',
              diff: idInBody,
            },
          ],
          hasNextPage: true,
          endCursor: 'cursor-after-newest',
        },
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
        ]),
      ],
      expectedIssueUrls: [],
    },
    {
      name: 'oldest diff is null: a later known revision mentions the id',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:20:00Z',
            diff: idInBody,
          },
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'oldest diff is null: the current body mentions the id',
      currentBody: idInBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'oldest diff is null: no known revision or current body mentions the id',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: [],
    },
    {
      name: 'oldest known diff lacks the id despite later revision and current body mentions',
      currentBody: idInBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:20:00Z',
            diff: idInBody,
          },
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
        ]),
      ],
      expectedIssueUrls: [],
    },
    {
      name: 'paging: the oldest diff on the second page is null and the first page mentions the id',
      currentBody: idAbsentFromBody,
      pages: [
        {
          nodes: [
            {
              createdAt: '2026-12-20T00:20:00Z',
              diff: idInBody,
            },
          ],
          hasNextPage: true,
          endCursor: 'cursor-after-newest',
        },
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'null diff nodes are ignored when the oldest recorded diff has the id',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:20:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idInBody,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
    {
      name: 'all null diff nodes use the current body',
      currentBody: idInBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: null,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: ['https://github.com/example/tasks/issues/110'],
    },
  ];

  it.each(snapshotCases)(
    'decides the body mention by the creation-time body: $name',
    async ({ currentBody, pages, expectedIssueUrls }) => {
      let graphqlCallCount = 0;
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.includes('search/issues'))
          return bodyRecorderSearchResponse(currentBody);
        if (args[0] === 'api' && args.includes('graphql')) {
          const page = pages[Math.min(graphqlCallCount, pages.length - 1)];
          graphqlCallCount += 1;
          const totalCount = pages.reduce(
            (sum, editPage) => sum + editPage.nodes.length,
            0,
          );
          return editsGraphqlResponse(totalCount, page);
        }
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });
      const tasks = await new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: snapshotSentId,
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      );
      expect(tasks.map((task) => task.issueUrl)).toEqual(expectedIssueUrls);
    },
  );

  const issueUrl = 'https://github.com/example/tasks/issues/110';
  const warningCases: {
    name: string;
    currentBody: string;
    pages: EditPage[];
    expectedIssueUrls: string[];
    expectedWarning: string | null;
  }[] = [
    {
      name: 'single page oldest null diff counts every fetched null diff',
      currentBody: idInBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:20:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: null,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: [issueUrl],
      expectedWarning: `GhCliInboundTaskRepository: the oldest body edit of ${issueUrl} has no recorded diff (2 of 3 edits have no diff), so the creation-time body is unknown and the mention is decided from every known revision and the current body`,
    },
    {
      name: 'second page oldest null diff counts null diffs across all pages',
      currentBody: idAbsentFromBody,
      pages: [
        {
          nodes: [
            {
              createdAt: '2026-12-20T00:20:00Z',
              diff: idInBody,
            },
            {
              createdAt: '2026-12-20T00:10:00Z',
              diff: null,
            },
          ],
          hasNextPage: true,
          endCursor: 'cursor-after-newest',
        },
        finalEditPage([
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-19T23:50:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: [issueUrl],
      expectedWarning: `GhCliInboundTaskRepository: the oldest body edit of ${issueUrl} has no recorded diff (2 of 4 edits have no diff), so the creation-time body is unknown and the mention is decided from every known revision and the current body`,
    },
    {
      name: 'oldest text diff does not warn',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idInBody,
          },
        ]),
      ],
      expectedIssueUrls: [issueUrl],
      expectedWarning: null,
    },
    {
      name: 'no edits does not warn',
      currentBody: idInBody,
      pages: [finalEditPage([])],
      expectedIssueUrls: [issueUrl],
      expectedWarning: null,
    },
  ];

  it.each(warningCases)(
    'warns only when the oldest edit diff is null: $name',
    async ({ currentBody, pages, expectedIssueUrls, expectedWarning }) => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});
      try {
        let graphqlCallCount = 0;
        const runCommand = jest.fn(async (_program: string, args: string[]) => {
          if (isBoardRecentItemsCall(args)) return boardEmptyResult;
          if (args.includes('search/issues'))
            return bodyRecorderSearchResponse(currentBody);
          if (args[0] === 'api' && args.includes('graphql')) {
            const page = pages[Math.min(graphqlCallCount, pages.length - 1)];
            graphqlCallCount += 1;
            const totalCount = pages.reduce(
              (sum, editPage) => sum + editPage.nodes.length,
              0,
            );
            return editsGraphqlResponse(totalCount, page);
          }
          return { stdout: '[]', stderr: '', exitCode: 0 };
        });
        const tasks = await new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioningSentMessages(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          [
            {
              sentMessageId: snapshotSentId,
              sentAtIso: '2026-12-20T00:00:00Z',
            },
          ],
        );

        expect(tasks.map((task) => task.issueUrl)).toEqual(expectedIssueUrls);
        if (expectedWarning === null)
          expect(consoleWarnSpy).not.toHaveBeenCalled();
        else {
          expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
          expect(consoleWarnSpy).toHaveBeenCalledWith(expectedWarning);
        }
      } finally {
        consoleWarnSpy.mockRestore();
      }
    },
  );

  const unmatchedIdWarningCases: {
    name: string;
    currentBody: string;
    pages: EditPage[];
    expectedIssueUrls: string[];
    expectedWarnings: string[];
  }[] = [
    {
      name: 'oldest null diff and no later mention warns with the sent-message ID',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idAbsentFromBody,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: [],
      expectedWarnings: [
        `GhCliInboundTaskRepository: the oldest body edit of ${issueUrl} has no recorded diff (1 of 2 edits have no diff), so the creation-time body is unknown and the mention is decided from every known revision and the current body`,
        `GhCliInboundTaskRepository: sent-message ID ${snapshotSentId} is not mentioned in any known body revision or the current body of ${issueUrl}, and the oldest body edit has no recorded diff, so whether the creation-time body mentioned it is unknown`,
      ],
    },
    {
      name: 'oldest null diff and a later mention does not warn with the sent-message ID',
      currentBody: idInBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:10:00Z',
            diff: idInBody,
          },
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: null,
          },
        ]),
      ],
      expectedIssueUrls: [issueUrl],
      expectedWarnings: [
        `GhCliInboundTaskRepository: the oldest body edit of ${issueUrl} has no recorded diff (1 of 2 edits have no diff), so the creation-time body is unknown and the mention is decided from every known revision and the current body`,
      ],
    },
    {
      name: 'oldest text diff lacking the ID does not warn with the sent-message ID',
      currentBody: idAbsentFromBody,
      pages: [
        finalEditPage([
          {
            createdAt: '2026-12-20T00:00:00Z',
            diff: idAbsentFromBody,
          },
        ]),
      ],
      expectedIssueUrls: [],
      expectedWarnings: [],
    },
    {
      name: 'no edits and no ID in the current body does not warn with the sent-message ID',
      currentBody: idAbsentFromBody,
      pages: [finalEditPage([])],
      expectedIssueUrls: [],
      expectedWarnings: [],
    },
  ];

  it.each(unmatchedIdWarningCases)(
    'warns when the sent-message ID is unmatched with an unknown creation-time body: $name',
    async ({ currentBody, pages, expectedIssueUrls, expectedWarnings }) => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});
      try {
        let graphqlCallCount = 0;
        const runCommand = jest.fn(async (_program: string, args: string[]) => {
          if (isBoardRecentItemsCall(args)) return boardEmptyResult;
          if (args.includes('search/issues'))
            return bodyRecorderSearchResponse(currentBody);
          if (args[0] === 'api' && args.includes('graphql')) {
            const page = pages[Math.min(graphqlCallCount, pages.length - 1)];
            graphqlCallCount += 1;
            const totalCount = pages.reduce(
              (sum, editPage) => sum + editPage.nodes.length,
              0,
            );
            return editsGraphqlResponse(totalCount, page);
          }
          return { stdout: '[]', stderr: '', exitCode: 0 };
        });
        const tasks = await new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioningSentMessages(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          [
            {
              sentMessageId: snapshotSentId,
              sentAtIso: '2026-12-20T00:00:00Z',
            },
          ],
        );

        expect(tasks.map((task) => task.issueUrl)).toEqual(expectedIssueUrls);
        expect(consoleWarnSpy.mock.calls).toEqual(
          expectedWarnings.map((warning) => [warning]),
        );
      } finally {
        consoleWarnSpy.mockRestore();
      }
    },
  );

  it('uses the current body when userContentEdits is null', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return bodyRecorderSearchResponse(idInBody);
      if (args[0] === 'api' && args.includes('graphql'))
        return {
          stdout: JSON.stringify({
            data: { repository: { issue: { userContentEdits: null } } },
          }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: snapshotSentId,
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/110',
        title: 'Body recorder',
        body: idInBody,
        mentionExcerpts: [expect.stringContaining(snapshotSentId)],
      },
    ]);
  });

  it('rejects when a non-zero edit totalCount returns no edit nodes', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return bodyRecorderSearchResponse(idInBody);
      if (args[0] === 'api' && args.includes('graphql'))
        return editsGraphqlResponse(1, finalEditPage([]));
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: snapshotSentId,
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).rejects.toThrow('returned no edit nodes for a non-zero totalCount');
  });

  it('rejects when the body edit GraphQL response has a null issue', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return bodyRecorderSearchResponse(idInBody);
      if (args[0] === 'api' && args.includes('graphql'))
        return {
          stdout: JSON.stringify({
            data: { repository: { issue: null } },
          }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: snapshotSentId,
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).rejects.toThrow(
      'gh issue body edit lookup returned no userContentEdits page',
    );
  });

  it('rejects when the body edit history runs beyond ten pages of 100', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return bodyRecorderSearchResponse(idAbsentFromBody);
      if (args[0] === 'api' && args.includes('graphql'))
        return editsGraphqlResponse(1000, {
          nodes: [],
          hasNextPage: true,
          endCursor: 'cursor-next',
        });
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: snapshotSentId,
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).rejects.toThrow();
  });

  it('rejects when the body edit GraphQL call fails instead of skipping the message', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues')) {
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url: 'https://github.com/example/tasks/issues/111',
                title: 'Body recorder',
                state: 'open',
                body: 'a1b2c3d4e5f60003',
                created_at: '2026-12-20T00:03:00Z',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (args[0] === 'api' && args.includes('graphql')) {
        return { stdout: '', stderr: 'graphql request failed', exitCode: 1 };
      }
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: 'a1b2c3d4e5f60003',
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).rejects.toThrow();
    expect(
      runCommand.mock.calls.some(([, args]) => args.includes('graphql')),
    ).toBe(true);
  });

  it('excludes a later quote when an in-window recorder exists', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('graphql')
          ? noBodyEditsResponse
          : args.includes('search/issues')
            ? {
                stdout: JSON.stringify({
                  total_count: 2,
                  items: [
                    {
                      html_url: 'https://github.com/example/tasks/issues/107',
                      title: 'In-window recorder',
                      state: 'open',
                      body: 'No id in body',
                      created_at: '2026-12-20T00:03:00Z',
                    },
                    {
                      html_url: 'https://github.com/example/tasks/issues/108',
                      title: 'Later quote',
                      state: 'open',
                      body: 'No id in body',
                      created_at: '2026-12-20T03:00:00Z',
                    },
                  ],
                }),
                stderr: '',
                exitCode: 0,
              }
            : {
                stdout: JSON.stringify(
                  args.includes('/107/')
                    ? [
                        {
                          body: 'a1b2c3d4e5f60001',
                          created_at: '2026-12-20T00:03:00Z',
                        },
                      ]
                    : [
                        {
                          body: 'a1b2c3d4e5f60001',
                          created_at: '2026-12-20T03:00:00Z',
                        },
                      ],
                ),
                stderr: '',
                exitCode: 0,
              },
    );
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [
          {
            sentMessageId: 'a1b2c3d4e5f60001',
            sentAtIso: '2026-12-20T00:00:00Z',
          },
        ],
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/107',
        title: 'In-window recorder',
        body: 'No id in body',
        mentionExcerpts: [expect.stringContaining('a1b2c3d4e5f60001')],
      },
    ]);
  });

  it('returns no sent-record matches and runs no command for empty sent ids', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        [],
      ),
    ).resolves.toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('keeps body-line conversation search separate from sent-record search', async () => {
    const conversationId = 'a1b2c3d4e5f60002';
    const searchItems = [
      {
        html_url: 'https://github.com/o/r/issues/1002',
        title: 'Body conversation record',
        body: `Conversation id: ${conversationId}`,
      },
      {
        html_url: 'https://github.com/o/r/issues/1001',
        title: 'Comment sent record',
        body: 'Body without the conversation record table',
      },
    ];
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('graphql')
          ? noBodyEditsResponse
          : args.includes('search/issues')
            ? {
                stdout: JSON.stringify({
                  total_count: searchItems.length,
                  items: searchItems,
                }),
                stderr: '',
                exitCode: 0,
              }
            : { stdout: '[]', stderr: '', exitCode: 0 },
    );
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksRecordingConversation(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        conversationId,
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/1002',
        title: 'Body conversation record',
        body: `Conversation id: ${conversationId}`,
        summary: `Conversation id: ${conversationId}`,
      },
    ]);
    expect(runCommand.mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        `q=project:o/7 is:issue is:open "${conversationId}" in:body`,
      ]),
    );
  });

  it('returns an exact conversation record line from the recent REST list but not near matches', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : {
            stdout: args.includes('search/issues')
              ? JSON.stringify({ total_count: 0, items: [] })
              : JSON.stringify([
                  {
                    html_url: 'https://github.com/o/r/issues/24',
                    title: 'Near match',
                    state: 'open',
                    body: 'quoted Conversation id: thread-2',
                  },
                  {
                    html_url: 'https://github.com/o/r/issues/25',
                    title: 'Exact match',
                    state: 'open',
                    body: 'intro\n  Conversation id: thread-2  \nend',
                  },
                ]),
            stderr: '',
            exitCode: 0,
          },
    );
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksRecordingConversation(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-2',
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/25',
        title: 'Exact match',
        body: 'intro\n  Conversation id: thread-2  \nend',
        summary: 'intro Conversation id: thread-2 end',
      },
    ]);
  });

  it('does not match an issue whose only record line is in a comment', async () => {
    const searchItems = [
      {
        html_url: 'https://github.com/o/r/issues/4',
        title: 'Comment record',
        body: 'No conversation record in this body',
      },
    ];
    const runCommand = repositorySearchRunner(searchItems, {
      '4': [
        {
          body: 'Conversation id: thread-1',
          created_at: '2026-12-21T00:00:00Z',
        },
      ],
    });
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksRecordingConversation(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([]);
    expect(runCommand).toHaveBeenCalledTimes(4);
  });

  it('matches a Gmail thread record in an agent sent comment', async () => {
    const searchItems = [
      {
        html_url: 'https://github.com/o/r/issues/6',
        title: 'Comment thread record',
        body: 'No conversation record in this body',
      },
    ];
    const runCommand = repositorySearchRunner(searchItems, {
      '6': [
        {
          body: [
            'From: :robot: general (test-model)',
            '',
            '| 送信 | sent-001 |',
            '| スレッド | thread-1 |',
          ].join('\n'),
          created_at: '2026-12-21T00:00:00Z',
        },
      ],
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksRecordingConversation(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([
      {
        issueUrl: searchItems[0].html_url,
        title: searchItems[0].title,
        body: searchItems[0].body,
      },
    ]);
  });

  it('searches the issue body only', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 0, items: [] }),
    );
    await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksRecordingConversation(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );
    const query = runCommand.mock.calls[0][1].find((arg) =>
      arg.startsWith('q='),
    );
    expect(query).toContain('in:body');
    expect(query).not.toContain('in:comments');
  });

  it('runs one search request and no comment request', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({
        total_count: 2,
        items: [
          {
            html_url: 'https://github.com/o/r/issues/1',
            title: 'One',
            body: 'Conversation id: thread-1',
          },
          {
            html_url: 'https://github.com/o/r/issues/2',
            title: 'Two',
            body: 'Conversation id: thread-1',
          },
        ],
      }),
    );
    await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksRecordingConversation(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'thread-1',
    );
    expect(runCommand).toHaveBeenCalledTimes(3);
  });

  it('applies recording search failures to the search request', async () => {
    const searchRunCommand = jest.fn(async () => ({
      stdout: '',
      stderr:
        'gh: Validation Failed (HTTP 422) ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      exitCode: 1,
    }));
    const searchRepository = new GhCliInboundTaskRepository(
      { runCommand: searchRunCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      searchRepository.searchOpenTasksRecordingConversation(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).rejects.toThrow(
      'gh search failed with exit code 1: gh: Validation Failed (HTTP 422) <redacted>',
    );
    expect(searchRunCommand).toHaveBeenCalledTimes(1);
  });

  it('posts a comment to the issue number in the URL', async () => {
    const body = 'hello';
    let bodyFilePath = '';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      expect(args).toEqual([
        'api',
        '-X',
        'POST',
        'repos/o/r/issues/7/comments',
        '-F',
        expect.stringMatching(/^body=@.+$/),
      ]);
      bodyFilePath = args[5].slice('body=@'.length);
      expect(fs.readFileSync(bodyFilePath, 'utf8')).toBe(body);
      return { stdout: '{}', stderr: '', exitCode: 0 };
    });
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).commentOnTask('https://github.com/o/r/issues/7', body);
    expect(fs.existsSync(bodyFilePath)).toBe(false);
  });

  it('rejects a URL that is not an issue URL', async () => {
    const { runner } = runnerReturning('{}');
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).commentOnTask('https://example.com/x', 'b'),
    ).rejects.toThrow('issue URL must be');
  });

  it('creates an issue through the GitHub API and returns html_url', async () => {
    const body = 'B';
    let bodyFilePath = '';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      expect(args).toEqual([
        'api',
        '-X',
        'POST',
        'repos/o/r/issues',
        '-f',
        'title=T',
        '-F',
        expect.stringMatching(/^body=@.+$/),
        '-f',
        `assignees[]=${assigneeLogin}`,
        '-f',
        'labels[]=a',
        '-f',
        'labels[]=b',
      ]);
      bodyFilePath = args[7].slice('body=@'.length);
      expect(fs.readFileSync(bodyFilePath, 'utf8')).toBe(body);
      return {
        stdout: JSON.stringify({ html_url: 'https://github.com/o/r/issues/9' }),
        stderr: '',
        exitCode: 0,
      };
    });
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    const created = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).createTask({
      taskRepository: 'o/r',
      title: 'T',
      body,
      labelNames: ['a', 'b'],
    });
    expect(created).toEqual({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'T',
    });
    expect(fs.existsSync(bodyFilePath)).toBe(false);
  });

  it('maps an issue creation write-rate-limit refusal to InboundSearchRateLimitError', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (
        args[0] === 'api' &&
        args[1] === '-X' &&
        args[2] === 'POST' &&
        args[3] === 'repos/o/r/issues'
      )
        return {
          stdout: '',
          stderr: 'gh: You have exceeded a secondary rate limit. (HTTP 403)',
          exitCode: 1,
        };
      if (args.some((argument) => argument.includes('rate_limit')))
        return {
          stdout: JSON.stringify({
            resources: { core: { reset: 1790000000 } },
          }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '{}', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).createTask({
        taskRepository: 'o/r',
        title: 'T',
        body: 'B',
        labelNames: [],
      }),
    ).rejects.toBeInstanceOf(InboundSearchRateLimitError);
  });

  it('includes the API response content when issue creation returns an unexpected shape', async () => {
    const response = '{"message":"created without a URL"}';
    const runCommand = jest.fn(async () => ({
      stdout: response,
      stderr: '',
      exitCode: 0,
    }));

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).createTask({
        taskRepository: 'o/r',
        title: 'T',
        body: 'B',
        labelNames: [],
      }),
    ).rejects.toThrow(response);
  });

  it('includes the received URL when it cannot parse an issue URL', async () => {
    const received = 'not-an-issue-url';
    await expect(
      new GhCliInboundTaskRepository(
        runnerReturning('{}').runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).commentOnTask(received, 'body'),
    ).rejects.toThrow(received);
  });

  it('posts headered oversized comment parts in order and removes each file', async () => {
    const header = [
      'Sender: sender@example.com',
      'Sent at (UTC): 2026-12-13T00:00:00Z',
      'Channel: chat',
      'Conversation id: spaces/x/threads/y',
      'Subject: Subject line',
      '',
    ].join('\n');
    const body = header + 'x'.repeat(150000);
    const bodyFilePaths: string[] = [];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      const bodyFilePath = args[5].slice('body=@'.length);
      bodyFilePaths.push(bodyFilePath);
      expect(fs.readFileSync(bodyFilePath, 'utf8')).toBe(
        bodyFilePaths.length === 1
          ? body.slice(0, 65536)
          : header +
              body.slice(
                65536 + (bodyFilePaths.length - 2) * (65536 - header.length),
                65536 + (bodyFilePaths.length - 1) * (65536 - header.length),
              ),
      );
      return { stdout: '{}', stderr: '', exitCode: 0 };
    });
    await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).commentOnTask('https://github.com/o/r/issues/7', body);
    expect(runCommand).toHaveBeenCalledTimes(3);
    expect(bodyFilePaths.every((path) => !fs.existsSync(path))).toBe(true);
  });

  it('creates an issue from the first part and comments the remaining part', async () => {
    const body = 'x'.repeat(100000);
    const bodyFilePaths: string[] = [];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      const bodyFilePath = args.includes('--body-file')
        ? args[args.indexOf('--body-file') + 1]
        : args[args.indexOf('-F') + 1].slice('body=@'.length);
      bodyFilePaths.push(bodyFilePath);
      expect(fs.readFileSync(bodyFilePath, 'utf8')).toBe(
        bodyFilePaths.length === 1 ? body.slice(0, 65536) : body.slice(65536),
      );
      return {
        stdout:
          args.some((arg) => arg.endsWith('/issues')) &&
          !args.some((arg) => arg.endsWith('/comments'))
            ? JSON.stringify({ html_url: 'https://github.com/o/r/issues/9' })
            : '{}',
        stderr: '',
        exitCode: 0,
      };
    });
    const created = await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).createTask({
      taskRepository: 'o/r',
      title: 'T',
      body,
      labelNames: [],
    });
    expect(created).toEqual({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'T',
    });
    expect(runCommand.mock.calls[1][1]).toContain(
      'repos/o/r/issues/9/comments',
    );
    expect(bodyFilePaths.every((path) => !fs.existsSync(path))).toBe(true);
  });

  it.each([
    { name: 'comment posting', operation: 'comment' },
    { name: 'issue creation', operation: 'create' },
  ])(
    'removes the temporary file after a failing $name call',
    async ({ operation }) => {
      let bodyFilePath = '';
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        bodyFilePath = args.includes('--body-file')
          ? args[args.indexOf('--body-file') + 1]
          : args[args.indexOf('-F') + 1].slice('body=@'.length);
        expect(fs.readFileSync(bodyFilePath, 'utf8')).toBe('body');
        return { stdout: '', stderr: 'failed', exitCode: 1 };
      });
      const repository = new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      );
      if (operation === 'comment') {
        await expect(
          repository.commentOnTask('https://github.com/o/r/issues/7', 'body'),
        ).rejects.toThrow();
      } else {
        await expect(
          repository.createTask({
            taskRepository: 'o/r',
            title: 'T',
            body: 'body',
            labelNames: [],
          }),
        ).rejects.toThrow();
      }
      expect(fs.existsSync(bodyFilePath)).toBe(false);
    },
  );
  it('matches a bare conversation id line in an agent report comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'From: :robot: general (test-model)\nConversation id: 1234567',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9001',
          title: 'Counterparty A',
          body: 'No identifier in body',
        },
        '1234567',
      ),
    ).resolves.toBe(true);
  });

  it.each([
    ['Sender: sender@example.com'],
    ['Sent at (UTC): 2026-12-21T00:00:00Z'],
  ])(
    'ignores a bare conversation id line in an agent report comment relaying a message with %s',
    async (relayedHeader) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              {
                body: `From: :robot: general (test-model)\nConversation id: 1234567\n${relayedHeader}`,
                created_at: '2026-12-21T00:00:00Z',
              },
            ]),
            stderr: '',
            exitCode: 0,
          };
        throw new Error(`unexpected command: ${args.join(' ')}`);
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).taskRecordsConversation(
          {
            issueUrl:
              'https://github.com/example-owner/example-repo/issues/9002',
            title: 'Counterparty A',
            body: 'No identifier in body',
          },
          '1234567',
        ),
      ).resolves.toBe(false);
    },
  );

  it.each([
    ['inside a fenced code block', '```\nConversation id: 1234567\n```'],
    [
      'inside a fenced code block with inline backticks',
      '```\nrun `ls\nConversation id: 1234567\n```',
    ],
    ['inside a blockquote', '> Conversation id: 1234567'],
  ])(
    'ignores a bare conversation id line in an agent report comment when it is %s',
    async (_location, conversationIdLine) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              {
                body: `From: :robot: general (test-model)\n${conversationIdLine}`,
                created_at: '2026-12-21T00:00:00Z',
              },
            ]),
            stderr: '',
            exitCode: 0,
          };
        throw new Error(`unexpected command: ${args.join(' ')}`);
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).taskRecordsConversation(
          {
            issueUrl:
              'https://github.com/example-owner/example-repo/issues/9003',
            title: 'Counterparty A',
            body: 'No identifier in body',
          },
          '1234567',
        ),
      ).resolves.toBe(false);
    },
  );

  it.each([
    ['a different conversation id', '7654321'],
    ['a conversation id with a suffix', '12345679'],
  ])(
    'does not match an agent report conversation id when it is %s',
    async (_caseName, conversationId) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              {
                body: `From: :robot: general (test-model)\nConversation id: ${conversationId}`,
                created_at: '2026-12-21T00:00:00Z',
              },
            ]),
            stderr: '',
            exitCode: 0,
          };
        throw new Error(`unexpected command: ${args.join(' ')}`);
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).taskRecordsConversation(
          {
            issueUrl:
              'https://github.com/example-owner/example-repo/issues/9006',
            title: 'Counterparty A',
            body: 'No identifier in body',
          },
          '1234567',
        ),
      ).resolves.toBe(false);
    },
  );

  it('does not count a thread id sentence in an agent report comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'From: :robot: general (test-model)\nスレッドの ID は 1234567 のメールを記録しました',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9004',
          title: 'Counterparty A',
          body: 'No identifier in body',
        },
        '1234567',
      ),
    ).resolves.toBe(false);
  });

  it.each([
    [
      'an inline code span',
      'From: :robot: general (test-model)\n`スレッドの ID は 1234567`',
    ],
    [
      'a fenced code block',
      'From: :robot: general (test-model)\n```\nスレッドの ID は 1234567\n```',
    ],
    [
      'a relayed inbound message',
      'From: :robot: general (test-model)\nSender: sender@example.com\nスレッドの ID は 1234567',
    ],
    [
      'a relayed inbound message with a sent-at line',
      'From: :robot: general (test-model)\nSent at (UTC): 2026-12-21T00:00:00Z\nスレッドの ID は 1234567',
    ],
    [
      'thread id prose in a bullet list',
      'From: :robot: general (test-model)\n- a1b2c3d4e5f60718（SERVICE-A 交渉通知、別の thread）\n  - 受信 10:00:00Z、thread 1234567\n  - 失敗 26 行、最初 12:01:10.969Z',
    ],
  ])(
    'does not count a thread id sentence in an agent report when it is %s',
    async (_caseName, commentBody) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              {
                body: commentBody,
                created_at: '2026-12-21T00:00:00Z',
              },
            ]),
            stderr: '',
            exitCode: 0,
          };
        throw new Error(`unexpected command: ${args.join(' ')}`);
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).taskRecordsConversation(
          {
            issueUrl:
              'https://github.com/example-owner/example-repo/issues/9007',
            title: 'Counterparty A',
            body: 'No identifier in body',
          },
          '1234567',
        ),
      ).resolves.toBe(false);
    },
  );

  it('still accepts a thread id sentence in a non-agent comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'スレッドの ID は 1234567',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9005',
          title: 'Counterparty A',
          body: 'No identifier in body',
        },
        '1234567',
      ),
    ).resolves.toBe(true);
  });

  it('ignores a conversation id quoted in code spans in an agent comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'From: :robot: general (test-model)\n`Conversation id: 1234567` and `"1234567" in:body`',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9001',
          title: 'Counterparty A',
          body: 'No identifier in body',
        },
        '1234567',
      ),
    ).resolves.toBe(false);
  });

  it('escapes regex metacharacters in a conversation key', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'スレッドの ID は a(b.c',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9001',
          title: 'Counterparty A',
          body: 'No conversation record in body',
        },
        'a(b.c',
      ),
    ).resolves.toBe(true);

    const nonMatchingCommentRunCommand = jest.fn(
      async (_program: string, args: string[]) => {
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              {
                body: 'スレッドの ID は aXbYc',
                created_at: '2026-12-21T00:00:00Z',
              },
            ]),
            stderr: '',
            exitCode: 0,
          };
        throw new Error(`unexpected command: ${args.join(' ')}`);
      },
    );

    await expect(
      new GhCliInboundTaskRepository(
        {
          runCommand: nonMatchingCommentRunCommand,
          spawnInteractive: () => undefined,
        },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9001',
          title: 'Counterparty A',
          body: 'No conversation record in body',
        },
        'a(b.c',
      ),
    ).resolves.toBe(false);
  });

  it('accepts an identifier record line in a non-agent comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'Conversation id: 1234567',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9002',
          title: 'Counterparty A',
          body: 'No identifier in body',
        },
        '1234567',
      ),
    ).resolves.toBe(true);
  });

  it('accepts an identifier record line in the task body', async () => {
    const { runner, runCommand } = runnerReturning('{}');

    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9003',
          title: 'Counterparty A',
          body: 'Conversation id: 1234567',
        },
        '1234567',
      ),
    ).resolves.toBe(true);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('includes a task whose talk-room identifier is mentioned in agent prose', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url:
                  'https://github.com/example-owner/example-repo/issues/9001',
                title: 'Counterparty A',
                body: 'No identifier in body',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'From: :robot: general (test-model)\n報告本文のトークルーム 1234567 は対象外',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example-owner/example-repo',
          projectUrl: 'https://github.com/users/example-owner/projects/7',
        },
        '1234567',
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-owner/example-repo/issues/9001',
        title: 'Counterparty A',
        body: 'No identifier in body',
        summary: 'No identifier in body',
      },
    ]);
  });

  it('includes a task whose identifier is a labelled record in a non-agent comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url:
                  'https://github.com/example-owner/example-repo/issues/9002',
                title: 'Counterparty A',
                body: 'No identifier in body',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'トークルームNo: 1234567',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example-owner/example-repo',
          projectUrl: 'https://github.com/users/example-owner/projects/7',
        },
        '1234567',
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-owner/example-repo/issues/9002',
        title: 'Counterparty A',
        body: 'No identifier in body',
        summary: 'No identifier in body',
      },
    ]);
  });

  it('includes a task whose agent comment has a labelled identifier record line', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url:
                  'https://github.com/example-owner/example-repo/issues/9004',
                title: 'Counterparty A',
                body: 'No identifier in body',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'From: :robot: general (test-model)\nトークルームNo: 1234567',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example-owner/example-repo',
          projectUrl: 'https://github.com/users/example-owner/projects/7',
        },
        '1234567',
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-owner/example-repo/issues/9004',
        title: 'Counterparty A',
        body: 'No identifier in body',
        summary: 'No identifier in body',
      },
    ]);
  });

  it.each([
    {
      name: 'accepts a space-separated talk-room identifier',
      commentBody: 'From: :robot: general (test-model)\n- トークルーム 1234567',
      expected: true,
    },
    {
      name: 'accepts a space-separated transaction identifier',
      commentBody: 'From: :robot: general (test-model)\n- 取引番号 1234567',
      expected: true,
    },
    {
      name: 'accepts a transaction identifier in free agent prose',
      commentBody:
        'From: :robot: general (test-model)\nThe transaction 1234567 was mentioned in passing',
      expected: true,
    },
    {
      name: 'accepts an order identifier in free agent prose',
      commentBody:
        'From: :robot: general (test-model)\nThe order 1234567 was mentioned in passing',
      expected: true,
    },
    {
      name: 'accepts a reservation identifier in free agent prose',
      commentBody:
        'From: :robot: general (test-model)\nThe reservation 1234567 was mentioned in passing',
      expected: true,
    },
    {
      name: 'accepts a talk-room identifier in free agent prose',
      commentBody:
        'From: :robot: general (test-model)\nThe talk room 1234567 was mentioned in passing',
      expected: true,
    },
  ])(
    'matches platform identifiers in agent comments: $name',
    async ({ commentBody, expected }) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.includes('search/issues'))
          return {
            stdout: JSON.stringify({
              total_count: 1,
              items: [
                {
                  html_url:
                    'https://github.com/example-owner/example-repo/issues/9006',
                  title: 'Counterparty A',
                  body: 'No identifier in body',
                },
              ],
            }),
            stderr: '',
            exitCode: 0,
          };
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              { body: commentBody, created_at: '2026-12-21T00:00:00Z' },
            ]),
            stderr: '',
            exitCode: 0,
          };
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioning(
          {
            taskRepository: 'example-owner/example-repo',
            projectUrl: 'https://github.com/users/example-owner/projects/7',
          },
          '1234567',
          {
            includeComments: true,
          },
        ),
      ).resolves.toEqual(
        expected
          ? [
              {
                issueUrl:
                  'https://github.com/example-owner/example-repo/issues/9006',
                title: 'Counterparty A',
                body: 'No identifier in body',
                summary: 'No identifier in body',
              },
            ]
          : [],
      );
    },
  );

  it('accepts a labelled talk-room URL line in an agent comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url:
                  'https://github.com/example-owner/example-repo/issues/9005',
                title: 'Counterparty A',
                body: 'No identifier in body',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'From: :robot: general (test-model)\n- talk room: https://example-platform.test/rooms/1234567',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example-owner/example-repo',
          projectUrl: 'https://github.com/users/example-owner/projects/7',
        },
        '1234567',
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-owner/example-repo/issues/9005',
        title: 'Counterparty A',
        body: 'No identifier in body',
        summary: 'No identifier in body',
      },
    ]);
  });

  it('matches a Japanese label preceded by a Japanese particle in a non-agent comment', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url:
                  'https://github.com/example-owner/example-repo/issues/9007',
                title: 'Counterparty A',
                body: 'No identifier in body',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            {
              body: 'ご注文 1234567 の件です',
              created_at: '2026-12-21T00:00:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example-owner/example-repo',
          projectUrl: 'https://github.com/users/example-owner/projects/7',
        },
        '1234567',
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-owner/example-repo/issues/9007',
        title: 'Counterparty A',
        body: 'No identifier in body',
        summary: 'No identifier in body',
      },
    ]);
  });

  it('includes a task whose body contains the identifier', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url:
                  'https://github.com/example-owner/example-repo/issues/9003',
                title: 'Counterparty A',
                body: 'トークルームNo: 1234567',
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: '[]',
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example-owner/example-repo',
          projectUrl: 'https://github.com/users/example-owner/projects/7',
        },
        '1234567',
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example-owner/example-repo/issues/9003',
        title: 'Counterparty A',
        body: 'トークルームNo: 1234567',
        summary: 'トークルームNo: 1234567',
      },
    ]);
  });

  it('links a waiting task whose sent-record comment is written as a table row', async () => {
    const searchItems = [
      {
        html_url: 'https://github.com/example/tasks/issues/1001',
        title: 'Waiting task',
        state: 'open',
        body: 'Body without the sent message id',
        created_at: '2026-12-19T00:00:00Z',
      },
    ];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('graphql')) return noBodyEditsResponse;
      if (args.includes('search/issues')) {
        return {
          stdout: JSON.stringify({
            total_count: searchItems.length,
            items: searchItems,
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      return {
        stdout: JSON.stringify([
          {
            body: 'From: :robot: general (test-model)\n\n| sent-001 | thread-001 |',
            created_at: '2026-12-19T00:00:00Z',
          },
        ]),
        stderr: '',
        exitCode: 0,
      };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [{ sentMessageId: 'sent-001', sentAtIso: '2026-12-19T00:00:00Z' }],
      ),
    ).resolves.toEqual([
      {
        issueUrl: searchItems[0].html_url,
        title: searchItems[0].title,
        body: searchItems[0].body,
        mentionExcerpts: [expect.stringContaining('sent-001')],
      },
    ]);
  });

  it.each([
    {
      name: 'accepts a prose thread id in a task comment',
      commentBody: 'スレッドの ID は thread-001',
      expected: true,
    },
    {
      name: 'does not accept a quoted thread id in a task comment',
      commentBody: '`"thread-001" in:body`',
      expected: false,
    },
    {
      name: 'does not accept an ingest-relayed conversation line in a task comment',
      commentBody: 'Sender: Counterparty A\nConversation id: thread-001',
      expected: false,
    },
  ])('$name', async ({ commentBody, expected }) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.some((arg) => arg.endsWith('/comments')))
        return {
          stdout: JSON.stringify([
            { body: commentBody, created_at: '2026-12-21T00:00:00Z' },
          ]),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).taskRecordsConversation(
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9001',
          title: 'Inbound task',
          body: 'No conversation record in body',
        },
        'thread-001',
      ),
    ).resolves.toBe(expected);
  });

  it.each([
    '- 予約番号: 12345678',
    '予約番号：12345678',
    '- 取引ID: 12345678',
    '- 受付番号：12345678',
    'Order No. 12345678',
  ])(
    'counts a compound record label line in an agent report',
    async (recordLine) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (args.includes('search/issues'))
          return {
            stdout: JSON.stringify({
              total_count: 1,
              items: [
                {
                  html_url:
                    'https://github.com/example-owner/example-repo/issues/9007',
                  title: 'Counterparty A',
                  body: 'No identifier in body',
                },
              ],
            }),
            stderr: '',
            exitCode: 0,
          };
        if (args.some((arg) => arg.endsWith('/comments')))
          return {
            stdout: JSON.stringify([
              {
                body: `From: :robot: general (test-model)\n${recordLine}`,
                created_at: '2026-12-21T00:00:00Z',
              },
            ]),
            stderr: '',
            exitCode: 0,
          };
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });

      await expect(
        new GhCliInboundTaskRepository(
          { runCommand, spawnInteractive: () => undefined },
          assigneeLogin,
          undefined,
          noWaitGitHubSearchPacer,
        ).searchOpenTasksMentioning(
          {
            taskRepository: 'example-owner/example-repo',
            projectUrl: 'https://github.com/users/example-owner/projects/7',
          },
          '12345678',
          {
            includeComments: true,
          },
        ),
      ).resolves.toEqual([
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/9007',
          title: 'Counterparty A',
          body: 'No identifier in body',
          summary: 'No identifier in body',
        },
      ]);
    },
  );
});

describe('GhCliInboundTaskRepository search failures', () => {
  const assigneeLogin = 'hs-test-login';

  const failingRunner = (
    searchStderr: string,
    rateLimitResult: { stdout: string; exitCode: number } = {
      stdout: '1765767600\n',
      exitCode: 0,
    },
  ) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('rate_limit')
          ? {
              stdout: rateLimitResult.stdout,
              stderr: '',
              exitCode: rateLimitResult.exitCode,
            }
          : { stdout: '', stderr: searchStderr, exitCode: 1 },
    );
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    return { runner, runCommand };
  };

  const searchRateLimitErrorOf = (
    error: unknown,
  ): InboundSearchRateLimitError => {
    if (!(error instanceof InboundSearchRateLimitError)) {
      throw new Error('expected an InboundSearchRateLimitError');
    }
    return error;
  };

  it('waits for the search reset and retries the same search', async () => {
    const searchStderr =
      'gh: API rate limit exceeded for installation ID 1. (HTTP 403)\n';
    const searchArguments: string[][] = [];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues')) {
        searchArguments.push(args);
        return searchArguments.length === 1
          ? { stdout: '', stderr: searchStderr, exitCode: 1 }
          : {
              stdout: JSON.stringify({ total_count: 0, items: [] }),
              stderr: '',
              exitCode: 0,
            };
      }
      if (args.includes('rate_limit'))
        return { stdout: '1765767600\n', stderr: '', exitCode: 0 };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const sleep = jest.fn(async (_milliseconds: number) => undefined);
    const searchPacer = new GitHubSearchPacer({
      now: () => 1765767600000 - 120000,
      sleep,
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        searchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([]);
    expect(
      runCommand.mock.calls.filter(([, args]) => args.includes('rate_limit')),
    ).toHaveLength(1);
    expect(searchArguments).toHaveLength(2);
    expect(searchArguments[1]).toEqual(searchArguments[0]);
    expect(sleep).toHaveBeenCalledWith(120000);
  });

  it('throws a search rate limit error for an exact-title lookup failure', async () => {
    const { runner, runCommand } = failingRunner(
      'gh: API rate limit exceeded for installation ID 1. (HTTP 403)\n',
    );
    const error = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    )
      .findTaskByExactTitleUpdatedSince({
        taskRepository: 'o/r',
        title: 'target title',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboundSearchRateLimitError);
    expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBe(1765767600);
    expect(runCommand).toHaveBeenCalledTimes(2);
  });

  it('waits 60 seconds when an HTTP 429 search reset time is unreadable', async () => {
    const searchArguments: string[][] = [];
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues')) {
        searchArguments.push(args);
        return searchArguments.length === 1
          ? {
              stdout: '',
              stderr: 'gh: Too Many Requests (HTTP 429)',
              exitCode: 1,
            }
          : {
              stdout: JSON.stringify({ total_count: 0, items: [] }),
              stderr: '',
              exitCode: 0,
            };
      }
      if (args.includes('rate_limit'))
        return { stdout: '', stderr: '', exitCode: 0 };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const sleep = jest.fn(async (_milliseconds: number) => undefined);
    const searchPacer = new GitHubSearchPacer({ now: () => 0, sleep });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        searchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      ),
    ).resolves.toEqual([]);
    expect(searchArguments).toHaveLength(2);
    expect(searchArguments[1]).toEqual(searchArguments[0]);
    expect(sleep).toHaveBeenCalledWith(60000);
  });

  it('keeps other search failures as plain errors that include the redacted stderr', async () => {
    const { runner } = failingRunner(
      'gh: Validation Failed (HTTP 422) ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    );
    const error = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    )
      .searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      )
      .catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
    expect(String(error)).toContain(
      'gh search failed with exit code 1: gh: Validation Failed (HTTP 422) <redacted>',
    );
    expect(String(error)).not.toContain('ghp_');
  });

  it('throws an inbound search rate-limit error for a REST recent-list failure', async () => {
    const recentRateLimitStderr =
      'gh wrapper: GitHub REST core quota has 0 left; refusing until 2026-12-19T16:00:00Z. Wait until then.';
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('graphql')
          ? noBodyEditsResponse
          : args.includes('search/issues')
            ? {
                stdout: JSON.stringify({ total_count: 0, items: [] }),
                stderr: '',
                exitCode: 0,
              }
            : { stdout: '', stderr: recentRateLimitStderr, exitCode: 1 },
    );
    const error = await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    )
      .searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboundSearchRateLimitError);
    expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBe(
      Date.parse('2026-12-19T16:00:00Z') / 1000,
    );
    expect(runCommand).toHaveBeenCalledTimes(3);
  });

  it('throws a plain error for a non-rate-limit REST recent-list failure', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('graphql')
          ? noBodyEditsResponse
          : args.includes('search/issues')
            ? {
                stdout: JSON.stringify({ total_count: 0, items: [] }),
                stderr: '',
                exitCode: 0,
              }
            : { stdout: '', stderr: 'gh: Not Found (HTTP 404)', exitCode: 1 },
    );
    const error = await new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    )
      .searchOpenTasksMentioning(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        'thread-1',
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
    expect(runCommand).toHaveBeenCalledTimes(3);
  });

  it('includes the stderr text in the comment and issue creation failures', async () => {
    const runCommand = jest.fn(async () => ({
      stdout: '',
      stderr: 'gh: Not Found (HTTP 404)\n',
      exitCode: 1,
    }));
    const repository = new GhCliInboundTaskRepository(
      {
        runCommand,
        spawnInteractive: () => undefined,
      },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      repository.commentOnTask('https://github.com/o/r/issues/1', 'body'),
    ).rejects.toThrow(
      'gh comment failed with exit code 1: gh: Not Found (HTTP 404)',
    );
    await expect(
      repository.createTask({
        taskRepository: 'o/r',
        title: 't',
        body: 'b',
        labelNames: [],
      }),
    ).rejects.toThrow(
      'gh issue create failed with exit code 1: gh: Not Found (HTTP 404)',
    );
  });

  const wrapperRefusal =
    "gh wrapper: GitHub REST core quota for the owner account has 611 left (< 1000 reserved for the owner's console); refusing until 2026-12-17T02:30:21Z. Wait until then.";
  const resetAtEpochSeconds = Date.parse('2026-12-17T02:30:21Z') / 1000;

  it('uses the core reset time when an exact-title issues lookup hits the core quota', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('rate_limit')) {
        return { stdout: '1765767601\n', stderr: '', exitCode: 0 };
      }
      return {
        stdout: '',
        stderr: 'gh: API rate limit exceeded (HTTP 403)',
        exitCode: 1,
      };
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );

    await expect(
      repository.findTaskByExactTitleUpdatedSince({
        taskRepository: 'o/r',
        title: 'target title',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).rejects.toMatchObject({ resetAtEpochSeconds: 1765767601 });
    expect(runCommand).toHaveBeenNthCalledWith(2, 'gh', [
      'api',
      'rate_limit',
      '--jq',
      '.resources.core.reset',
    ]);
  });

  it.each([
    {
      name: 'comment posting',
      act: (repository: GhCliInboundTaskRepository) =>
        repository.commentOnTask('https://github.com/o/r/issues/1', 'body'),
      expectedMessage: `gh comment failed with exit code 1: ${wrapperRefusal}`,
    },
    {
      name: 'issue creation',
      act: (repository: GhCliInboundTaskRepository) =>
        repository.createTask({
          taskRepository: 'o/r',
          title: 'title',
          body: 'body',
          labelNames: [],
        }),
      expectedMessage: `gh issue create failed with exit code 1: ${wrapperRefusal}`,
    },
  ])(
    'classifies a wrapper quota refusal during $name as a rate limit without another gh call',
    async ({ act, expectedMessage }) => {
      const runCommand = jest.fn(async () => ({
        stdout: '',
        stderr: wrapperRefusal,
        exitCode: 1,
      }));
      const repository = new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      );
      const error = await act(repository).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InboundSearchRateLimitError);
      expect(String(error)).toContain(expectedMessage);
      expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBe(
        resetAtEpochSeconds,
      );
      expect(runCommand).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the core reset fallback for a native GitHub API rate limit during comment posting', async () => {
    const runCommand = jest
      .fn()
      .mockResolvedValueOnce({
        stdout: '',
        stderr: 'gh: API rate limit exceeded (HTTP 403)',
        exitCode: 1,
      })
      .mockResolvedValueOnce({
        stdout: '1765767600\n',
        stderr: '',
        exitCode: 0,
      });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    const error = await repository
      .commentOnTask('https://github.com/o/r/issues/1', 'body')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboundSearchRateLimitError);
    expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBe(1765767600);
    expect(runCommand).toHaveBeenNthCalledWith(2, 'gh', [
      'api',
      'rate_limit',
      '--jq',
      '.resources.core.reset',
    ]);
  });

  it('keeps a non-quota comment failure as a plain error', async () => {
    const runCommand = jest.fn(async () => ({
      stdout: '',
      stderr: 'Could not resolve to a Repository',
      exitCode: 1,
    }));
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    );
    const error = await repository
      .commentOnTask('https://github.com/o/r/issues/1', 'body')
      .catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
    expect(error).toEqual(
      new Error(
        'gh comment failed with exit code 1: Could not resolve to a Repository',
      ),
    );
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
});

describe('GhCliInboundTaskRepository sent-record comment lookup failures', () => {
  const assigneeLogin = 'hs-test-login';
  const sentMessageId = 'a1b2c3d4e5f60001';
  const searchItems = [
    {
      html_url: 'https://github.com/example/tasks/issues/1001',
      title: 'Recorder',
      state: 'open',
      body: 'Body without the sent message id',
      created_at: '2026-12-18T15:49:55Z',
    },
  ];

  const runnerWithCommentLookup = (lookup: {
    stderr: string;
    exitCode: number;
  }) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('graphql')) return noBodyEditsResponse;
      if (args.includes('rate_limit'))
        return { stdout: '1765767600\n', stderr: '', exitCode: 0 };
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 1, items: searchItems }),
          stderr: '',
          exitCode: 0,
        };
      if (
        args.some((arg) =>
          /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(arg),
        )
      )
        return { stdout: '', stderr: lookup.stderr, exitCode: lookup.exitCode };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    return { runCommand, spawnInteractive: () => undefined };
  };

  it.each([
    {
      name: 'a plain comment lookup failure',
      stderr: 'gh: Not Found (HTTP 404)\n',
      rateLimited: false,
    },
    {
      name: 'a comment lookup rate limit',
      stderr: 'gh: API rate limit exceeded for installation ID 1. (HTTP 403)\n',
      rateLimited: true,
    },
  ])(
    'fails the sent-record search for $name without returning partial owners',
    async ({ stderr, rateLimited }) => {
      const error = await new GhCliInboundTaskRepository(
        runnerWithCommentLookup({ stderr, exitCode: 1 }),
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      )
        .searchOpenTasksMentioningSentMessages(
          {
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
          },
          [{ sentMessageId, sentAtIso: '2026-12-18T15:46:46Z' }],
        )
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(error instanceof InboundSearchRateLimitError).toBe(rateLimited);
      expect(error instanceof Error ? error.message : '').toContain(
        stderr.trim(),
      );
    },
  );
});

describe('GhCliInboundTaskRepository sent-record search batching', () => {
  it('sends one open-task search per batch of five sent ids instead of one per id', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : args.includes('graphql')
          ? noBodyEditsResponse
          : args.includes('search/issues')
            ? {
                stdout: JSON.stringify({ total_count: 0, items: [] }),
                stderr: '',
                exitCode: 0,
              }
            : { stdout: '[]', stderr: '', exitCode: 0 },
    );
    const sentMessages = Array.from({ length: 31 }, (_, index) => ({
      sentMessageId: `a1b2c3d4e5f6${String(index).padStart(4, '0')}`,
      sentAtIso: '2026-12-18T15:46:46Z',
    }));

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        sentMessages,
      ),
    ).resolves.toEqual([]);

    const searchCalls = runCommand.mock.calls.filter(([, args]) =>
      args.includes('search/issues'),
    );
    expect(searchCalls).toHaveLength(7);
    expect(searchCalls[0][1].join(' ')).toContain(' is:open ');
    expect(searchCalls[0][1].join(' ')).toContain(' OR ');
  });
});

describe('GhCliInboundTaskRepository sent-record search paging', () => {
  const openItem = (index: number) => ({
    html_url: `https://github.com/example/tasks/issues/${index}`,
    title: `Task ${index}`,
    state: 'open',
    body: null,
    created_at: '2026-12-18T15:49:55Z',
  });
  const sentMessages = [
    { sentMessageId: 'a1b2c3d4e5f60001', sentAtIso: '2026-12-18T15:46:46Z' },
  ];
  const pagedRunner = (pageSize: (page: number) => number) =>
    jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (!args.includes('search/issues'))
        return { stdout: '[]', stderr: '', exitCode: 0 };
      const pageArg = args.find((arg) => arg.startsWith('page='));
      const page = pageArg === undefined ? 1 : Number(pageArg.slice(5));
      const items = Array.from({ length: pageSize(page) }, (_, index) =>
        openItem(page * 1000 + index),
      );
      return {
        stdout: JSON.stringify({ total_count: 1000, items }),
        stderr: '',
        exitCode: 0,
      };
    });

  it('reads the next page while a page is full and stops at a short page', async () => {
    const runCommand = pagedRunner((page) => (page === 1 ? 100 : 3));
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        sentMessages,
      ),
    ).resolves.toEqual([]);
    const searchCalls = runCommand.mock.calls.filter(([, args]) =>
      args.includes('search/issues'),
    );
    expect(searchCalls).toHaveLength(2);
    expect(searchCalls[1][1]).toContain('page=2');
  });

  it('fails instead of dropping results when the search exceeds the page limit', async () => {
    const runCommand = pagedRunner(() => 100);
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        sentMessages,
      ),
    ).rejects.toThrow('more than 1000 results');
  });
});

describe('GhCliInboundTaskRepository root sent-message records', () => {
  const assigneeLogin = 'hs-test-login';
  const task = (body: string) => ({
    html_url: 'https://github.com/example/tasks/issues/1',
    title: 'Waiting task',
    state: 'open',
    body,
    created_at: '2026-12-20T00:02:00Z',
  });

  const searchRunner = (body: string) =>
    repositorySearchRunner([task(body)], { '1': [] });

  it.each([
    {
      name: 'returns a task with a plain sent record',
      body: '| 送信 | T |',
    },
    {
      name: 'returns a task with a backticked sent record',
      body: '| 送信 | `T` |',
    },
  ])('$name for the root conversation id', async ({ body }) => {
    const runCommand = searchRunner(body);

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [{ sentMessageId: 'T', sentAtIso: '2026-12-19T00:00:00Z' }],
        { rootConversationId: 'T' },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/1',
        title: 'Waiting task',
        body,
        mentionExcerpts: [expect.stringContaining('T')],
      },
    ]);
  });

  it('does not return a task when the root id appears only in prose', async () => {
    const body = '止まっている受信 T を確認してください';
    const runCommand = searchRunner(body);

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [{ sentMessageId: 'T', sentAtIso: '2026-12-19T00:00:00Z' }],
        { rootConversationId: 'T' },
      ),
    ).resolves.toEqual([]);
  });

  it('returns a task when a non-root sent id appears in its body', async () => {
    const body = '| 送信 | S |';
    const runCommand = searchRunner(body);

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [{ sentMessageId: 'S', sentAtIso: '2026-12-19T00:00:00Z' }],
        { rootConversationId: 'T' },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/1',
        title: 'Waiting task',
        body,
        mentionExcerpts: [expect.stringContaining('S')],
      },
    ]);
  });
});

describe('GhCliInboundTaskRepository searchOpenTasksMentioningAny', () => {
  it('issues one OR search with all quoted terms in body and comments', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 0, items: [] }),
    );

    await new GhCliInboundTaskRepository(
      runner,
      'hs-test-login',
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioningAny(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      ['123456', '234567', '345678'],
      {
        includeComments: true,
      },
    );

    const searchCalls = runCommand.mock.calls.filter(([, args]) =>
      args.includes('search/issues'),
    );
    expect(searchCalls).toHaveLength(1);
    const args = searchCalls[0][1];
    expect(args).toContain(
      'q=project:o/7 is:issue is:open ("123456" OR "234567" OR "345678") in:body,comments',
    );
  });

  it.each([
    {
      name: 'excludes a hit whose only match is an ingest-written comment',
      comment: ingestWrittenComment('234567'),
      expected: [],
    },
    {
      name: 'returns a hit whose only match is a human-written comment',
      comment: 'Human note about identifier 234567',
      expected: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/7',
          title: 'Unrelated title',
          body: 'Unrelated body',
          summary: 'Unrelated body',
        },
      ],
    },
  ])('$name', async ({ comment, expected }) => {
    const runCommand = repositorySearchRunner(
      [
        {
          html_url: 'https://github.com/example/tasks/issues/7',
          title: 'Unrelated title',
          state: 'open',
          body: 'Unrelated body',
        },
      ],
      { '7': [{ body: comment, created_at: '2026-12-20T00:01:00Z' }] },
    );

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningAny(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        ['123456', '234567'],
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual(expected);
  });

  it('searches inbound-record comments for batched identifiers when enabled', async () => {
    const identifier = '900002';
    const searchItems = [
      {
        html_url: 'https://github.com/example/tasks/issues/9',
        title: 'Unrelated title',
        state: 'open',
        body: 'Unrelated body',
      },
    ];
    const commentsByIssueNumber = {
      '9': [
        {
          body: ingestWrittenComment(identifier),
          created_at: '2026-12-20T00:01:00Z',
        },
      ],
    };

    const withoutInboundComments = repositorySearchRunner(
      searchItems,
      commentsByIssueNumber,
    );
    await expect(
      new GhCliInboundTaskRepository(
        {
          runCommand: withoutInboundComments,
          spawnInteractive: () => undefined,
        },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningAny(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [identifier],
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([]);

    const withInboundComments = repositorySearchRunner(
      searchItems,
      commentsByIssueNumber,
    );
    await expect(
      new GhCliInboundTaskRepository(
        {
          runCommand: withInboundComments,
          spawnInteractive: () => undefined,
        },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningAny(
        {
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
        },
        [identifier],
        {
          includeComments: true,
          includeInboundWrittenComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/example/tasks/issues/9',
        title: 'Unrelated title',
        body: 'Unrelated body',
        summary: 'Unrelated body',
      },
    ]);
  });

  it('returns a recent open task that the search index has not returned yet', async () => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      isBoardRecentItemsCall(args)
        ? boardEmptyResult
        : {
            stdout: args.includes('search/issues')
              ? JSON.stringify({ total_count: 0, items: [] })
              : JSON.stringify([
                  {
                    html_url: 'https://github.com/o/r/issues/12',
                    title: 'Recent task',
                    state: 'open',
                    body: 'Recent task records identifier 234567',
                  },
                  {
                    html_url: 'https://github.com/o/r/issues/13',
                    title: 'Other recent task',
                    state: 'open',
                    body: 'No identifier here',
                  },
                ]),
            stderr: '',
            exitCode: 0,
          },
    );

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningAny(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        ['123456', '234567'],
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/12',
        title: 'Recent task',
        body: 'Recent task records identifier 234567',
        summary: 'Recent task records identifier 234567',
      },
    ]);
  });

  it('waits out an API rate limit stderr on a search and returns the result', async () => {
    let searchCallCount = 0;
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (args.includes('search/issues')) {
        searchCallCount += 1;
        return searchCallCount === 1
          ? { stdout: '', stderr: 'API rate limit exceeded', exitCode: 1 }
          : {
              stdout: JSON.stringify({ total_count: 0, items: [] }),
              stderr: '',
              exitCode: 0,
            };
      }
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioningAny(
        {
          taskRepository: 'o/r',
          projectUrl: 'https://github.com/users/o/projects/7',
        },
        ['123456', '234567'],
        {
          includeComments: true,
        },
      ),
    ).resolves.toEqual([]);
    expect(searchCallCount).toBe(2);
  });

  it('uses the board qualifier for every open-task search method', async () => {
    const runCommand = repositorySearchRunner([]);
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'hs-test-login',
      undefined,
      noWaitGitHubSearchPacer,
    );
    const scope = {
      taskRepository: 'example-org/example-tasks',
      projectUrl: 'https://github.com/users/example-org/projects/7',
    };
    await repository.searchOpenTasksMentioning(scope, 'term');
    await repository.searchOpenTasksMentioningAny(scope, ['term', 'other']);
    await repository.searchOpenTasksRecordingConversation(
      scope,
      'conversation-1',
    );
    await repository.searchOpenTasksRecordingSender(
      scope,
      'sender@example.com',
    );
    await repository.searchOpenTasksMentioningSentMessages(scope, [
      { sentMessageId: '0123456789abcdef', sentAtIso: '2026-12-20T00:00:00Z' },
    ]);
    await repository.searchOpenTasksMentioningConversationAfterSentMessages(
      scope,
      'conversation-1',
      [
        {
          sentMessageId: '0123456789abcdef',
          sentAtIso: '2026-12-20T00:00:00Z',
        },
      ],
    );
    const searchArguments = runCommand.mock.calls
      .map(([, args]) => args)
      .filter((args) => args.includes('search/issues'));
    expect(searchArguments.length).toBeGreaterThanOrEqual(6);
    for (const args of searchArguments) {
      expect(args.find((arg) => arg.startsWith('q='))).toMatch(
        /^q=project:example-org\/7 /,
      );
      expect(
        args.some((arg) => arg.startsWith('q=') && arg.includes('repo:')),
      ).toBe(false);
    }
  });

  it('derives the board qualifier from an organization project URL', async () => {
    const runCommand = repositorySearchRunner([]);
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'hs-test-login',
      undefined,
      noWaitGitHubSearchPacer,
    );
    await repository.searchOpenTasksMentioning(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/orgs/example-org/projects/7',
      },
      'term',
    );
    expect(runCommand.mock.calls[0]?.[1]).toContain(
      'q=project:example-org/7 is:issue is:open "term" in:body',
    );
  });

  it('returns a board candidate URL and reads comments from its repository', async () => {
    const runCommand = repositorySearchRunner(
      [
        {
          html_url: 'https://github.com/example-org/other-repo/issues/5',
          title: 'Other repository task',
          body: 'Unrelated body',
        },
      ],
      {
        '5': [
          {
            body: 'term in a human comment',
            created_at: '2026-12-20T00:00:00Z',
          },
        ],
      },
    );
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'hs-test-login',
      undefined,
      noWaitGitHubSearchPacer,
    );
    await expect(
      repository.searchOpenTasksMentioning(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'term',
        { includeComments: true },
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        issueUrl: 'https://github.com/example-org/other-repo/issues/5',
      }),
    ]);
    expect(runCommand).toHaveBeenCalledWith(
      'gh',
      expect.arrayContaining([
        'repos/example-org/other-repo/issues/5/comments',
      ]),
    );
  });

  it('keeps recent open issue listing scoped to the task repository', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 0, items: [] }),
    );
    await new GhCliInboundTaskRepository(
      runner,
      'hs-test-login',
      () => new Date('2026-12-26T00:00:00Z'),
      noWaitGitHubSearchPacer,
    ).searchOpenTasksMentioning(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/users/example-org/projects/7',
      },
      'term',
    );
    expect(runCommand.mock.calls.map(([, args]) => args)).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          `repos/example-org/example-tasks/issues?state=open&since=${new Date(
            new Date('2026-12-26T00:00:00Z').getTime() -
              RECENT_OPEN_ISSUE_WINDOW_MS,
          ).toISOString()}&per_page=100`,
        ]),
      ]),
    );
  });

  it('rejects an invalid board project URL without falling back to repo search', async () => {
    const runCommand = repositorySearchRunner([]);
    await expect(
      new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      ).searchOpenTasksMentioning(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/example-org/example-tasks',
        },
        'term',
      ),
    ).rejects.toThrow(Error);
    expect(runCommand).not.toHaveBeenCalled();
  });
});

describe('GhCliInboundTaskRepository conversation record search in comments', () => {
  const assigneeLogin = 'hs-test-login';
  it('finds an open task whose conversation record is only in a comment and was not recently updated', async () => {
    const conversationId = 'thread-042';
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      const joined = args.join(' ');
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (joined.includes('graphql'))
        return {
          stdout: JSON.stringify(noBodyEditsResponse),
          stderr: '',
          exitCode: 0,
        };
      if (joined.includes('search/issues'))
        return {
          stdout: JSON.stringify(
            joined.includes('in:body,comments')
              ? {
                  total_count: 1,
                  items: [
                    {
                      html_url: 'https://github.com/o/r/issues/38',
                      title: 'Synthetic waiting task',
                      state: 'open',
                      body: 'No conversation id in body',
                      created_at: '2026-12-01T00:00:00Z',
                    },
                  ],
                }
              : { total_count: 0, items: [] },
          ),
          stderr: '',
          exitCode: 0,
        };
      if (joined.includes('/comments'))
        return {
          stdout: JSON.stringify([
            {
              body: [
                'From: :robot: general (claude-opus-5-5)',
                '',
                '- メール: To=recipient@example.com、件名=Re: synthetic subject、Gmail スレッド ID=thread-042',
              ].join('\n'),
              created_at: '2026-12-01T00:01:00Z',
            },
          ]),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const runner = { runCommand, spawnInteractive: () => undefined };
    const result = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
      undefined,
      noWaitGitHubSearchPacer,
    ).searchOpenTasksRecordingConversation(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      conversationId,
    );
    expect(result.map((task) => task.issueUrl)).toEqual([
      'https://github.com/o/r/issues/38',
    ]);
  });
});

describe('GhCliInboundTaskRepository whitespace-insensitive board match', () => {
  const boardPage = {
    stdout: JSON.stringify({
      data: {
        user: {
          projectV2: {
            items: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  content: {
                    __typename: 'Issue',
                    url: 'https://github.com/example-org/example-tasks/issues/21',
                    title: 'Sample Cleaning Store North follow-up',
                    body: 'Older open task outside the recent window',
                    state: 'OPEN',
                    updatedAt: '2026-01-01T00:00:00Z',
                    comments: { totalCount: 0, nodes: [] },
                  },
                },
              ],
            },
          },
        },
      },
    }),
    stderr: '',
    exitCode: 0,
  };

  it.each([
    { name: 'default matching', ignoreWhitespace: undefined, expected: 0 },
    {
      name: 'whitespace-insensitive matching over the open board',
      ignoreWhitespace: true,
      expected: 1,
    },
  ])(
    'finds an older open board task whose name spacing differs, with no search hit: $name',
    async ({ ignoreWhitespace, expected }) => {
      const runCommand = jest.fn(async (_program: string, args: string[]) => {
        if (isBoardOpenItemsCall(args)) return boardPage;
        if (isBoardRecentItemsCall(args))
          return { stdout: emptyBoardPageStdout, stderr: '', exitCode: 0 };
        if (args.includes('search/issues'))
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        return { stdout: '[]', stderr: '', exitCode: 0 };
      });
      const repository = new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        'hs-test-login',
        undefined,
        noWaitGitHubSearchPacer,
      );

      const tasks = await repository.searchOpenTasksMentioning(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'SampleCleaningStoreNorth',
        { includeTitle: true, includeComments: true, ignoreWhitespace },
      );

      expect(tasks).toHaveLength(expected);
    },
  );

  const spacedSearchRunner = (options: {
    searchItems: unknown[];
    openBoardStdout: string;
    recentItems: unknown[];
  }) =>
    jest.fn(async (_program: string, args: string[]) => {
      if (isBoardOpenItemsCall(args))
        return { stdout: options.openBoardStdout, stderr: '', exitCode: 0 };
      if (isBoardRecentItemsCall(args))
        return { stdout: emptyBoardPageStdout, stderr: '', exitCode: 0 };
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: options.searchItems.length,
            items: options.searchItems,
          }),
          stderr: '',
          exitCode: 0,
        };
      return {
        stdout: JSON.stringify(options.recentItems),
        stderr: '',
        exitCode: 0,
      };
    });

  const spacedSearchScope = {
    taskRepository: 'example-org/example-tasks',
    projectUrl: 'https://github.com/users/example-org/projects/7',
  };

  const spacedRepository = (
    runCommand: ReturnType<typeof spacedSearchRunner>,
  ) =>
    new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      'hs-test-login',
      undefined,
      noWaitGitHubSearchPacer,
    );

  it('finds a search hit whose name spacing differs, only when ignoreWhitespace is set', async () => {
    const runCommand = spacedSearchRunner({
      searchItems: [
        {
          html_url: 'https://github.com/example-org/example-tasks/issues/8',
          title: 'Sample Cleaning Store North task',
          body: 'Sample Cleaning Store North follow-up',
        },
      ],
      openBoardStdout: emptyBoardPageStdout,
      recentItems: [],
    });

    const tasks = await spacedRepository(runCommand).searchOpenTasksMentioning(
      spacedSearchScope,
      'SampleCleaningStoreNorth',
      { includeTitle: true, includeComments: true, ignoreWhitespace: true },
    );

    expect(tasks.map((task) => task.issueUrl)).toEqual([
      'https://github.com/example-org/example-tasks/issues/8',
    ]);
  });

  it('finds a recent open task whose name spacing differs, only when ignoreWhitespace is set', async () => {
    const runCommand = spacedSearchRunner({
      searchItems: [],
      openBoardStdout: emptyBoardPageStdout,
      recentItems: [
        {
          html_url: 'https://github.com/example-org/example-tasks/issues/30',
          title: 'Sample Cleaning Store North recent follow-up',
          state: 'open',
          body: 'Recent task without a matching identifier',
        },
      ],
    });

    const tasks = await spacedRepository(runCommand).searchOpenTasksMentioning(
      spacedSearchScope,
      'SampleCleaningStoreNorth',
      { includeTitle: true, includeComments: true, ignoreWhitespace: true },
    );

    expect(tasks.map((task) => task.issueUrl)).toEqual([
      'https://github.com/example-org/example-tasks/issues/30',
    ]);
  });

  it('keeps a board-only match ahead of ten search hits so the candidate cut does not drop it', async () => {
    const searchItems = Array.from({ length: 10 }, (_, index) => ({
      html_url: `https://github.com/example-org/example-tasks/issues/${100 + index}`,
      title: `Sample Cleaning Store North task ${index + 1}`,
      body: 'Sample Cleaning Store North shared follow-up',
    }));
    const runCommand = spacedSearchRunner({
      searchItems,
      openBoardStdout: boardPage.stdout,
      recentItems: [],
    });

    const tasks = await spacedRepository(runCommand).searchOpenTasksMentioning(
      spacedSearchScope,
      'SampleCleaningStoreNorth',
      { includeTitle: true, includeComments: true, ignoreWhitespace: true },
    );

    expect(tasks[0]?.issueUrl).toBe(
      'https://github.com/example-org/example-tasks/issues/21',
    );
    expect(tasks).toHaveLength(10);
  });
});
