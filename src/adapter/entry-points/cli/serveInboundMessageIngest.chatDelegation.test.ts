import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import {
  serveInboundMessageIngest,
  type ServeInboundMessageAdapterFactory,
} from './serveInboundMessageIngest';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-delegation-'));
const runner = { runCommand: jest.fn(), spawnInteractive: jest.fn() };

afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

const writeConfig = (chat: Record<string, string>): string => {
  const criteriaFilePath = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaFilePath, 'criteria');
  const configFilePath = path.join(directory, `${Math.random()}.yaml`);
  fs.writeFileSync(
    configFilePath,
    YAML.stringify({
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        triage: { model: 'model' },
        projects: [
          {
            projectCode: 'example',
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
            criteriaFilePath,
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
        serve: {
          stateFilePath: path.join(directory, 'serve.json'),
          sweepIntervalMinutes: 15,
          stallThresholdMinutes: 15,
          renewalMarginMinutes: 60,
          gmail: {
            mailboxAddress: 'mailbox.user@example.com',
            topicName: 'projects/EXAMPLE1/topics/gmail',
            subscriptionName: 'projects/EXAMPLE1/subscriptions/gmail',
            serviceAccountKeyFilePath: path.join(directory, 'gmail-key.json'),
            userOAuthCredentialsFilePath: path.join(
              directory,
              'gmail-oauth.json',
            ),
            receivedLabelNames: {
              recorded: 'recorded',
              newTask: 'new-task',
              noAction: 'no-action',
            },
          },
          chat: {
            mailboxUserName: 'users/EXAMPLE1',
            subscriptionName: 'projects/EXAMPLE1/subscriptions/chat',
            targetResource: '//chat.googleapis.com/spaces/-',
            eventType: 'google.workspace.chat.message.v1.created',
            notificationTopicName: 'projects/EXAMPLE1/topics/chat',
            subscriptionPullName: 'projects/EXAMPLE1/subscriptions/chat',
            serviceAccountKeyFilePath: path.join(directory, 'chat-key.json'),
            userOAuthCredentialsFilePath: path.join(
              directory,
              'chat-oauth.json',
            ),
            ...chat,
          },
        },
      },
    }),
  );
  return configFilePath;
};

const captureConfig = async (configFilePath: string) => {
  let capturedKeyPath: string | undefined;
  let capturedSubject: string | undefined;
  const factory: ServeInboundMessageAdapterFactory = async (input) => {
    capturedKeyPath = input.config.chat.chatServiceAccountKeyFilePath;
    capturedSubject = input.config.chat.chatDelegatedUserEmail;
    throw new Error('stop after wiring');
  };
  await expect(
    serveInboundMessageIngest(
      { configFilePath, projectCode: 'example', dryRun: true },
      runner,
      factory,
    ),
  ).rejects.toThrow('stop after wiring');
  return { keyPath: capturedKeyPath, subject: capturedSubject };
};

describe('serveInboundMessageIngest chat delegation wiring', () => {
  it('passes no delegation settings when neither setting is configured', async () => {
    const chat = await captureConfig(writeConfig({}));
    expect(chat.keyPath).toBeUndefined();
    expect(chat.subject).toBeUndefined();
  });

  it('passes the configured delegation subject and key path to chat wiring', async () => {
    const chat = await captureConfig(
      writeConfig({
        chatServiceAccountKeyFilePath: '/tmp/chat-service-account.json',
        chatDelegatedUserEmail: 'mailbox.user@example.com',
      }),
    );
    expect(chat).toEqual({
      keyPath: '/tmp/chat-service-account.json',
      subject: 'mailbox.user@example.com',
    });
  });
});
