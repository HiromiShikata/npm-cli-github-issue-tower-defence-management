import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';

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

const searchRunner = (comments: unknown[]) =>
  jest.fn(async (_program: string, args: string[]) => {
    if (args.includes('graphql')) {
      return {
        stdout: JSON.stringify({
          data: { repository: { issue: { userContentEdits: { totalCount: 0 } } } },
        }),
        stderr: '',
        exitCode: 0,
      };
    }
    if (args.includes('search/issues')) {
      return {
        stdout: JSON.stringify({ total_count: 1, items: [task] }),
        stderr: '',
        exitCode: 0,
      };
    }
    if (args.includes('comments')) {
      return { stdout: JSON.stringify(comments), stderr: '', exitCode: 0 };
    }
    return { stdout: '[]', stderr: '', exitCode: 0 };
  });

const repository = (comments: unknown[]) =>
  new GhCliInboundTaskRepository(
    {
      runCommand: searchRunner(comments),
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
          body: 'Inbound message from recipient@example.com at 2026-12-24T07:18:51Z',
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
    const result = await repository(comments).searchOpenTasksMentioningSentMessages(
      'example/tasks',
      [sentMessage],
    );

    expect(result).toEqual(
      expected
        ? [
            {
              issueUrl: task.html_url,
              title: task.title,
              body,
              summary: body,
            },
          ]
        : [],
    );
  });
});
