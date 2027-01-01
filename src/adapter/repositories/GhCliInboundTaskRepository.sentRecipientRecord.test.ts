import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import { withBatchedGraphqlFallback } from './batchedGraphqlTestRunner';

const sentMessage: SentMessage = {
  sentMessageId: 'sent-message-1',
  sentAtIso: '2026-12-24T07:18:51.000Z',
  recipientAddresses: ['recipient@example.com', 'second@example.net'],
};

const task = {
  html_url: 'https://github.com/example/tasks/issues/1',
  title: 'Record sent message',
  state: 'open',
  body: 'Open task body',
};

const searchRunner = (comments: { body: string }[], body: string) =>
  jest.fn(async (_program: string, args: string[]) => {
    if (args.includes('graphql')) {
      return {
        stdout: JSON.stringify({
          data: {
            repository: { issue: { userContentEdits: { totalCount: 0 } } },
          },
        }),
        stderr: '',
        exitCode: 0,
      };
    }
    if (args.includes('search/issues')) {
      return {
        stdout: JSON.stringify({ total_count: 1, items: [{ ...task, body }] }),
        stderr: '',
        exitCode: 0,
      };
    }
    if (args.some((arg) => arg.endsWith('/comments'))) {
      return {
        stdout: JSON.stringify(
          comments.map((comment) => ({
            created_at: '2026-12-25T00:00:00Z',
            ...comment,
          })),
        ),
        stderr: '',
        exitCode: 0,
      };
    }
    return { stdout: '[]', stderr: '', exitCode: 0 };
  });

const repository = (comments: { body: string }[], body: string) =>
  new GhCliInboundTaskRepository(
    {
      runCommand: withBatchedGraphqlFallback({
        runCommand: searchRunner(comments, body),
        spawnInteractive: () => undefined,
      }).runCommand,
      spawnInteractive: () => undefined,
    } satisfies LocalCommandRunner,
    'hs-test-login',
  );

describe('GhCliInboundTaskRepository sent recipient records', () => {
  it.each([
    {
      name: 'matches address in the body and time in a comment',
      body: 'Recipient recipient@example.com',
      comments: [{ body: 'Sent at 2026-12-24T07:18:51Z' }],
      expected: true,
    },
    {
      name: 'rejects a one-second time difference',
      body: 'recipient@example.com',
      comments: [{ body: 'Sent at 2026-12-24T07:18:52Z' }],
      expected: false,
    },
    {
      name: 'rejects a different address',
      body: 'other@example.com 2026-12-24T07:18:51Z',
      comments: [],
      expected: false,
    },
    {
      name: 'matches the address case-insensitively',
      body: 'RECIPIENT@EXAMPLE.COM 2026-12-24T07:18:51Z',
      comments: [],
      expected: true,
    },
    {
      name: 'does not match an inbound-written comment',
      body: 'Open task body',
      comments: [
        {
          body: [
            'Sender: recipient@example.com',
            'Sent at (UTC): 2026-12-24T07:18:51Z',
            'Channel: email',
            'Conversation id: thread-1',
            'Subject: Re: Inquiry',
          ].join('\n'),
        },
      ],
      expected: false,
    },
    {
      name: 'matches any recipient from a multi-recipient sent message',
      body: 'second@example.net 2026-12-24T07:18:51Z',
      comments: [],
      expected: true,
    },
  ])('$name', async ({ body, comments, expected }) => {
    const result = await repository(
      comments,
      body,
    ).searchOpenTasksMentioningSentMessages(
      {
        taskRepository: 'example/tasks',
        projectUrl: 'https://github.com/users/example/projects/1',
      },
      [sentMessage],
    );

    expect(result).toEqual(
      expected
        ? [
            {
              issueUrl: task.html_url,
              title: task.title,
              body,
              mentionExcerpts: [],
              recipientRecordedSentMessageIds: [sentMessage.sentMessageId],
            },
          ]
        : [],
    );
  });
});

describe('GhCliInboundTaskRepository sent recipient record uniqueness', () => {
  const twoTaskRunner = (bodies: string[]) =>
    jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('graphql')) {
        return {
          stdout: JSON.stringify({
            data: {
              repository: { issue: { userContentEdits: { totalCount: 0 } } },
            },
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (args.includes('search/issues')) {
        return {
          stdout: JSON.stringify({
            total_count: bodies.length,
            items: bodies.map((body, index) => ({
              ...task,
              html_url: `https://github.com/example/tasks/issues/${index + 1}`,
              body,
            })),
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

  it('attributes no task when two open tasks record the same send', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const runner = twoTaskRunner([
      'recipient@example.com 2026-12-24T07:18:51Z',
      'second record recipient@example.com 2026-12-24T07:18:51Z',
    ]);
    const result = await new GhCliInboundTaskRepository(
      {
        ...withBatchedGraphqlFallback({
          runCommand: runner,
          spawnInteractive: () => undefined,
        }),
      } satisfies LocalCommandRunner,
      'hs-test-login',
    ).searchOpenTasksMentioningSentMessages(
      {
        taskRepository: 'example/tasks',
        projectUrl: 'https://github.com/users/example/projects/1',
      },
      [sentMessage],
    );

    expect(result).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sent-message'));
    warn.mockRestore();
  });
});

describe('GhCliInboundTaskRepository sent recipient record owner resolution', () => {
  const issueUrlOf = (number: number) =>
    `https://github.com/example/tasks/issues/${number}`;
  const recordingRunner = (
    items: {
      number: number;
      createdAt: string;
      body: string;
      comments: { body: string; createdAt: string }[];
    }[],
  ) =>
    jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('graphql')) {
        return {
          stdout: JSON.stringify({
            data: {
              repository: { issue: { userContentEdits: { totalCount: 0 } } },
            },
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (args.includes('search/issues')) {
        return {
          stdout: JSON.stringify({
            total_count: items.length,
            items: items.map((item) => ({
              ...task,
              html_url: issueUrlOf(item.number),
              body: item.body,
              created_at: item.createdAt,
            })),
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      const commentsPath = args.find((arg) => arg.endsWith('/comments'));
      const item = items.find(
        (candidate) =>
          commentsPath ===
          `repos/example/tasks/issues/${candidate.number}/comments`,
      );
      if (item !== undefined) {
        return {
          stdout: JSON.stringify(
            item.comments.map((comment) => ({
              body: comment.body,
              created_at: comment.createdAt,
            })),
          ),
          stderr: '',
          exitCode: 0,
        };
      }
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });

  const lookup = (items: Parameters<typeof recordingRunner>[0]) =>
    new GhCliInboundTaskRepository(
      {
        ...withBatchedGraphqlFallback({
          runCommand: recordingRunner(items),
          spawnInteractive: () => undefined,
        }),
      } satisfies LocalCommandRunner,
      'hs-test-login',
    ).searchOpenTasksMentioningSentMessages(
      {
        taskRepository: 'example/tasks',
        projectUrl: 'https://github.com/users/example/projects/1',
      },
      [sentMessage],
    );

  it('attributes the send to the task whose record was completed first and marks it as recipient-recorded', async () => {
    const result = await lookup([
      {
        number: 1,
        createdAt: '2026-12-23T16:00:00Z',
        body: 'Task body',
        comments: [
          {
            body: 'Recipient recipient@example.com',
            createdAt: '2026-12-23T16:25:58Z',
          },
          {
            body: 'Sent at 2026-12-24T07:18:51Z',
            createdAt: '2026-12-25T06:20:29Z',
          },
        ],
      },
      {
        number: 2,
        createdAt: '2026-12-25T08:00:00Z',
        body: 'Task body',
        comments: [
          {
            body: 'Quote recipient@example.com 2026-12-24T07:18:51Z',
            createdAt: '2026-12-25T08:25:02Z',
          },
        ],
      },
    ]);

    expect(result).toEqual([
      {
        issueUrl: issueUrlOf(1),
        title: task.title,
        body: 'Task body',
        mentionExcerpts: [],
        recipientRecordedSentMessageIds: ['sent-message-1'],
      },
    ]);
  });

  it('does not let a later task that quotes the record take the send', async () => {
    const result = await lookup([
      {
        number: 1,
        createdAt: '2026-12-23T16:00:00Z',
        body: 'Task body',
        comments: [
          {
            body: 'Recipient recipient@example.com 2026-12-24T07:18:51Z',
            createdAt: '2026-12-24T08:00:00Z',
          },
        ],
      },
      {
        number: 2,
        createdAt: '2026-12-25T08:00:00Z',
        body: 'Quote recipient@example.com 2026-12-24T07:18:51Z',
        comments: [],
      },
    ]);

    expect(result.map((candidate) => candidate.issueUrl)).toEqual([
      issueUrlOf(1),
    ]);
  });
});

describe('GhCliInboundTaskRepository sent record search query limits', () => {
  it('keeps every search query within five OR operators and 256 characters', async () => {
    const queries: string[] = [];
    const runner = jest.fn(async (_program: string, args: string[]) => {
      const query = args.find((arg) => arg.startsWith('q='));
      if (query !== undefined) queries.push(query.slice(2));
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      return { stdout: '[]', stderr: '', exitCode: 0 };
    });
    const sentMessages: SentMessage[] = [1, 2, 3, 4, 5].map((index) => ({
      sentMessageId: `sent-message-${index}-${'x'.repeat(16)}`,
      sentAtIso: '2026-12-24T07:18:51Z',
      recipientAddresses: [
        `recipient-${index}-${'a'.repeat(30)}@example.com`,
        `second-${index}-${'b'.repeat(30)}@example.net`,
      ],
    }));

    await new GhCliInboundTaskRepository(
      {
        ...withBatchedGraphqlFallback({
          runCommand: runner,
          spawnInteractive: () => undefined,
        }),
      } satisfies LocalCommandRunner,
      'hs-test-login',
    ).searchOpenTasksMentioningSentMessages(
      {
        taskRepository: 'example/tasks',
        projectUrl: 'https://github.com/users/example/projects/1',
      },
      sentMessages,
    );

    expect(queries.length).toBeGreaterThan(1);
    for (const query of queries) {
      expect(query.split(' OR ').length - 1).toBeLessThanOrEqual(5);
      expect(query.length).toBeLessThanOrEqual(256);
    }
    const searchedTerms = queries.flatMap((query) =>
      [...query.matchAll(/"([^"]+)"/g)].map((match) => match[1]),
    );
    for (const sentMessage of sentMessages) {
      expect(searchedTerms).toContain(sentMessage.sentMessageId);
      for (const address of sentMessage.recipientAddresses ?? [])
        expect(searchedTerms).toContain(address);
    }
  });
});
