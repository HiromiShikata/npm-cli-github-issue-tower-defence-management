import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { serveInboundMessageIngest } from './serveInboundMessageIngest';

const issueUrl = 'https://github.com/example/repo/issues/1';

jest.mock('../../../domain/usecases/ProcessInboundMessagesUseCase', () => ({
  ProcessInboundMessagesUseCase: jest
    .fn()
    .mockImplementation((dependencies) => ({
      execute: jest.fn(async () => {
        if (dependencies.issueStatusRepository !== undefined)
          await dependencies.issueStatusRepository.updateIssueStatus(
            issueUrl,
            'Awaiting Workspace',
          );
        return { outcomes: [], triageUsages: [] };
      }),
    })),
}));
jest.mock('../../../domain/usecases/ServeInboundMessagesUseCase', () => ({
  ServeInboundMessagesUseCase: jest.fn().mockImplementation((dependencies) => ({
    newTaskCapWaitMilliseconds: jest.fn().mockReturnValue(0),
    noteFailure: jest.fn(),
    handleGmailDeliveries: jest.fn().mockResolvedValue(undefined),
    handleChatDeliveries: jest.fn().mockResolvedValue(undefined),
    sweepGmail: jest.fn(async () =>
      dependencies.processMessages.execute({
        project: dependencies.project,
        triageModel: 'model',
        criteriaText: 'criteria',
        messages: [],
        reserveNewTask: () => true,
      }),
    ),
    checkStalls: jest.fn().mockResolvedValue(undefined),
    renewGmailWatchIfNeeded: jest.fn().mockResolvedValue(undefined),
    ensureChatSubscription: jest.fn().mockResolvedValue(undefined),
  })),
}));

describe('serveInboundMessageIngest status-change notification', () => {
  it('executes the exported entry point and reports its Status write', async () => {
    const requests: Array<{ body: string; token: string | undefined }> = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        requests.push({
          body,
          token:
            typeof request.headers['x-pv-token'] === 'string'
              ? request.headers['x-pv-token']
              : undefined,
        });
        response.end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server address missing');
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-serve-'),
    );
    const criteriaFilePath = path.join(directory, 'criteria.md');
    const rulesFilePath = path.join(directory, 'rules.md');
    const configFilePath = path.join(directory, 'config.yml');
    fs.writeFileSync(criteriaFilePath, 'criteria');
    fs.writeFileSync(rulesFilePath, 'rules');
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({
        manager: 'manager',
        inTmuxConsoleBaseUrl: `http://127.0.0.1:${address.port}`,
        consoleAccessToken: 'test-console-token',
        inboundMessageIngest: {
          stateFilePath: path.join(directory, 'serve-state.json'),
          stateDirectoryPath: directory,
          triage: { model: 'model' },
          opusCheck: { model: 'model', rulesFilePath },
          projects: [
            {
              projectCode: 'example',
              criteriaFilePath,
              taskRepository: 'example/repo',
              projectUrl: 'https://github.com/orgs/example/projects/1',
              skipLabelIds: [],
              newTaskLabelNames: [],
            },
          ],
          serve: {
            stateFilePath: path.join(directory, 'serve-state.json'),
            sweepIntervalMinutes: 1,
            stallThresholdMinutes: 1,
            renewalMarginMinutes: 1,
            gmail: {
              mailboxAddress: 'user@example.com',
              topicName: 'topic',
              subscriptionName: 'gmail',
              serviceAccountKeyFilePath: 'key',
              userOAuthCredentialsFilePath: 'oauth',
              receivedLabelNames: {
                recorded: 'recorded',
                newTask: 'new',
                noAction: 'none',
              },
            },
            chat: {
              mailboxUserName: 'user',
              subscriptionName: 'chat',
              targetResource: 'resource',
              eventType: 'event',
              notificationTopicName: 'topic',
              subscriptionPullName: 'pull',
              serviceAccountKeyFilePath: 'key',
              userOAuthCredentialsFilePath: 'oauth',
            },
          },
        },
      }),
    );
    process.env.GH_TOKEN = 'test-github-token';
    const adapters = {
      pushSubscription: { pull: jest.fn().mockResolvedValue([]) },
      gmailApi: { findThreadIdByRfcMessageId: jest.fn() },
      chatSubscriptionApi: {},
      stateRepository: { load: jest.fn(), update: jest.fn() },
      stallIssueRepository: {},
      taskRepository: {},
      processedStateRepository: {},
      triageRepository: {},
      clock: { nowIso: () => new Date().toISOString() },
      logWriter: { write: jest.fn() },
      recordIngestResult: jest.fn(),
      pendingIngestRecordRepository: {},
      stageTimingWriter: {},
      issueStatusRepository: undefined,
      ownerSenderIds: [],
    };
    try {
      await serveInboundMessageIngest(
        { configFilePath, projectCode: 'example', dryRun: true },
        { runCommand: jest.fn(), spawnInteractive: jest.fn() } as never,
        async () => adapters as never,
      );
      expect(requests).toEqual([
        {
          body: JSON.stringify({ urls: [issueUrl] }),
          token: 'test-console-token',
        },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
