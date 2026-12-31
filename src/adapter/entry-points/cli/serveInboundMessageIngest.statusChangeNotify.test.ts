import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { serveInboundMessageIngest } from './serveInboundMessageIngest';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';

const issueUrl = 'https://github.com/example/repo/issues/1';

jest.mock('../../../domain/usecases/ProcessInboundMessagesUseCase', () => ({
  ProcessInboundMessagesUseCase: jest.fn().mockImplementation(
    (dependencies: {
      issueStatusRepository?: {
        updateIssueStatus: (url: string, status: string) => Promise<void>;
      };
    }) => ({
      execute: jest.fn(async () => {
        if (dependencies.issueStatusRepository !== undefined)
          await dependencies.issueStatusRepository.updateIssueStatus(
            issueUrl,
            'Awaiting Workspace',
          );
        return { outcomes: [], triageUsages: [] };
      }),
    }),
  ),
}));
jest.mock('../../../domain/usecases/ServeInboundMessagesUseCase', () => ({
  ServeInboundMessagesUseCase: jest
    .fn()
    .mockImplementation(
      (dependencies: {
        project: unknown;
        processMessages: { execute: (input: unknown) => Promise<unknown> };
      }) => ({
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
      }),
    ),
}));
jest.mock('../../repositories/GooglePubSubInboundPushSubscription', () => ({
  GooglePubSubInboundPushSubscription: jest.fn().mockImplementation(() => ({
    pull: jest.fn().mockResolvedValue([]),
  })),
}));
jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({
    findProjectIdByUrl: jest.fn().mockResolvedValue('project'),
    getProject: jest.fn().mockResolvedValue({
      id: 'project',
      status: {
        fieldId: 'status-field',
        statuses: [{ id: 'awaiting', name: 'Awaiting Workspace' }],
      },
    }),
  })),
}));
jest.mock('../../repositories/issue/ApiV3IssueRepository', () => ({
  ApiV3IssueRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/RestIssueRepository', () => ({
  RestIssueRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/GraphqlProjectItemRepository', () => ({
  GraphqlProjectItemRepository: jest.fn().mockImplementation(() => ({
    updateProjectField: jest.fn().mockResolvedValue('updated'),
    fetchProjectItems: jest.fn().mockResolvedValue({
      issues: [
        {
          id: 'item',
          nameWithOwner: 'example/repo',
          number: 1,
          title: 'Task',
          state: 'OPEN',
          url: 'https://github.com/example/repo/issues/1',
          body: '',
          labels: [],
          assignees: [],
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          author: 'author',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          isRepoArchived: false,
          stateReason: null,
          customFields: [],
        },
      ],
      inconsistencyMessage: null,
    }),
  })),
}));
jest.mock('../../repositories/LocalStorageRepository', () => ({
  LocalStorageRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/LocalStorageCacheRepository', () => ({
  LocalStorageCacheRepository: jest.fn().mockImplementation(() => ({
    getSingleFingerprint: jest.fn().mockResolvedValue(null),
    getSingle: jest.fn().mockResolvedValue(null),
    setSingle: jest.fn().mockResolvedValue(undefined),
    withLock: jest.fn(async (_key: string, callback: () => unknown) =>
      callback(),
    ),
    appendPendingPatch: jest.fn().mockResolvedValue(undefined),
    listPendingPatches: jest.fn().mockResolvedValue([]),
    removePendingPatches: jest.fn().mockResolvedValue(undefined),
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
    const gmailOAuthCredentialsFilePath = path.join(
      directory,
      'gmail-oauth.json',
    );
    const chatOAuthCredentialsFilePath = path.join(
      directory,
      'chat-oauth.json',
    );
    fs.writeFileSync(
      gmailOAuthCredentialsFilePath,
      JSON.stringify({
        client_id: 'client',
        client_secret: 'secret',
        refresh_token: 'refresh',
      }),
    );
    fs.writeFileSync(
      chatOAuthCredentialsFilePath,
      JSON.stringify({
        client_id: 'client',
        client_secret: 'secret',
        refresh_token: 'refresh',
      }),
    );
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({
        manager: 'manager',
        inTmuxConsoleBaseUrl: `http://127.0.0.1:${address.port}`,
        inTmuxConsoleToken: 'test-console-token',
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
              userOAuthCredentialsFilePath: gmailOAuthCredentialsFilePath,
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
              userOAuthCredentialsFilePath: chatOAuthCredentialsFilePath,
            },
          },
        },
      }),
    );
    const previousGithubToken = process.env.GH_TOKEN;
    process.env.GH_TOKEN = 'test-github-token';
    const runner: LocalCommandRunner = {
      runCommand: jest.fn(async () => ({
        stdout: '',
        stderr: '',
        exitCode: 0,
      })),
      spawnInteractive: jest.fn(),
    };
    try {
      await serveInboundMessageIngest(
        { configFilePath, projectCode: 'example', dryRun: true },
        runner,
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
      if (previousGithubToken === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousGithubToken;
    }
  });
});
