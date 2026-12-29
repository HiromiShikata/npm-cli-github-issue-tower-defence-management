import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import { runInboundInterimReplyTimer } from './inboundOperations';

jest.mock('googleapis', () => ({
  google: {
    auth: { JWT: jest.fn() },
    chat: jest.fn(() => ({
      spaces: {
        get: jest.fn(async () => {
          throw Object.assign(new Error('not found'), {
            response: { status: 404 },
          });
        }),
      },
    })),
  },
}));

const nowIso = '2026-12-20T00:00:00Z';

const writeConfig = (directory: string): string => {
  const stateDirectoryPath = path.join(directory, 'state');
  fs.mkdirSync(stateDirectoryPath);
  const criteriaFilePath = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaFilePath, 'criteria');
  fs.writeFileSync(
    path.join(stateDirectoryPath, 'interim-reply-pending.json'),
    JSON.stringify({
      pending: [
        {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          threadKey: 'spaces/EXAMPLE/threads/T1',
          receivedAtIso: '2026-12-19T00:00:00Z',
          dueAtIso: nowIso,
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(stateDirectoryPath, 'thread-answers.json'),
    JSON.stringify({
      answers: [
        {
          threadKey: 'spaces/EXAMPLE/threads/T2',
          answeredAtIso: '2026-12-19T12:00:00Z',
        },
      ],
    }),
  );
  const configPath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configPath,
    YAML.stringify({
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        stateDirectoryPath,
        triage: { model: 'model' },
        opusCheck: { model: 'model', rulesFilePath: criteriaFilePath },
        ownerSenderIds: ['users/owner'],
        ownerReplyTask: { bodyNote: 'note' },
        interimReply: {
          dueCommentTemplate: 'Due {dueAtIso}',
          live: true,
        },
        serve: {
          stateFilePath: path.join(directory, 'serve.json'),
          sweepIntervalMinutes: 15,
          stallThresholdMinutes: 15,
          renewalMarginMinutes: 60,
          chat: {
            mailboxUserName: 'mailbox@example.com',
            subscriptionName: 'chat-subscription',
            targetResource: '//chat.googleapis.com/spaces/-',
            eventType: 'google.workspace.chat.message.v1.created',
            notificationTopicName: 'chat-topic',
            subscriptionPullName: 'chat-pull',
            serviceAccountKeyFilePath: '/placeholder/key',
            userOAuthCredentialsFilePath: '/placeholder/oauth',
            chatServiceAccountKeyFilePath: '/placeholder/delegated-key',
            chatDelegatedUserEmail: 'delegated@example.com',
          },
          gmail: {
            mailboxAddress: 'mailbox@example.com',
            topicName: 'gmail-topic',
            subscriptionName: 'gmail-subscription',
            serviceAccountKeyFilePath: '/placeholder/gmail-key',
            userOAuthCredentialsFilePath: '/placeholder/gmail-oauth',
            receivedLabelNames: {
              recorded: 'recorded',
              newTask: 'new-task',
              noAction: 'no-action',
            },
          },
        },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/users/example/projects/1',
            taskRepository: 'example/tasks',
            criteriaFilePath,
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
      },
    }),
  );
  return configPath;
};

describe('runInboundInterimReplyTimer timer lookup error logging', () => {
  it('writes the direct-message space name and HTTP status through the production log writer', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-log-'));
    const writes: string[] = [];
    const write = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        writes.push(String(chunk));
        return true;
      });
    const issueStatusRepository: InboundIssueStatusRepository = {
      readIssueStatus: async () => ({
        status: 'Awaiting Owner',
        isClosed: false,
      }),
      updateIssueStatus: async () => undefined,
    };
    try {
      await runInboundInterimReplyTimer(
        {
          configFilePath: writeConfig(directory),
          projectCode: 'example',
          dryRun: false,
          nowIso,
        },
        {
          taskRepository: { commentOnTask: async () => undefined },
          issueStatusRepository,
        },
      );
    } finally {
      write.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }

    expect(writes.join('')).toEqual(expect.stringContaining('spaces/EXAMPLE'));
    expect(writes.join('')).toEqual(expect.stringContaining('404'));
  });
});
