import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { program } from './index';
import { cycleSnapshotOf, issueStatusRepositoryOf } from './inboundOperations';

const issueUrl = 'https://github.com/example/repo/issues/1';

jest.mock('../../../domain/usecases/WakeInboundRecordedIssuesUseCase', () => ({
  WakeInboundRecordedIssuesUseCase: jest.fn().mockImplementation(
    (dependencies: {
      issueRepository: {
        updateStatus: (...args: unknown[]) => Promise<void>;
      };
    }) => ({
      execute: jest.fn(async () => {
        await dependencies.issueRepository.updateStatus(
          {
            id: 'project',
            status: {
              fieldId: 'status-field',
              statuses: [{ id: 'next', name: 'Next' }],
            },
          },
          { itemId: 'item', url: issueUrl },
          'next',
        );
        return { woken: [], skipped: [], failed: [] };
      }),
    }),
  ),
}));
jest.mock(
  '../../../domain/usecases/RunInboundInterimReplyTimerUseCase',
  () => ({
    RunInboundInterimReplyTimerUseCase: jest.fn().mockImplementation(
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
          return { woken: [], removed: [], retained: [], failed: [] };
        }),
      }),
    ),
  }),
);
jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({
    findProjectIdByUrl: jest.fn().mockResolvedValue('project'),
    getProject: jest.fn().mockResolvedValue({
      id: 'project',
      status: {
        fieldId: 'status-field',
        statuses: [
          { id: 'next', name: 'Next' },
          { id: 'awaiting', name: 'Awaiting Workspace' },
        ],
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
    fetchProjectItemByUrl: jest.fn().mockResolvedValue({
      id: 'item',
      nameWithOwner: 'example/repo',
      number: 1,
      title: 'Task',
      state: 'OPEN',
      url: issueUrl,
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
    }),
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
    patchIssueFields: jest.fn().mockResolvedValue(undefined),
  })),
}));

const configOf = (directory: string, baseUrl: string) => {
  const criteriaFilePath = path.join(directory, 'criteria.md');
  const rulesFilePath = path.join(directory, 'rules.md');
  fs.writeFileSync(criteriaFilePath, 'criteria');
  fs.writeFileSync(rulesFilePath, 'rules');
  const file = path.join(directory, 'config.yml');
  fs.writeFileSync(
    file,
    YAML.stringify({
      manager: 'manager',
      inTmuxConsoleBaseUrl: baseUrl,
      inTmuxConsoleToken: 'test-console-token',
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'ingest-state.json'),
        stateDirectoryPath: directory,
        triage: { model: 'model' },
        opusCheck: { model: 'model', rulesFilePath },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            criteriaFilePath,
            taskRepository: 'example/repo',
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
      },
    }),
  );
  return file;
};

describe('wakeInboundRecordedIssues status-change notification', () => {
  it('reports a Status write when a shared inbound cycle snapshot was created without a notifier', async () => {
    process.env.GH_TOKEN = 'test-github-token';
    const projectUrl = 'https://github.com/orgs/example/projects/99';
    const statusChangeNotifier = {
      notifyStatusChanged: jest.fn().mockResolvedValue(undefined),
    };
    cycleSnapshotOf(projectUrl);
    const repository = issueStatusRepositoryOf(
      projectUrl,
      undefined,
      statusChangeNotifier,
    );

    repository.beginCycle();
    try {
      await repository.updateIssueStatus(issueUrl, 'Next');
    } finally {
      repository.endCycle();
    }

    expect(statusChangeNotifier.notifyStatusChanged).toHaveBeenCalledWith(
      issueUrl,
    );
  });

  it('reports both the wake write and interim reply timer write', async () => {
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
      path.join(os.tmpdir(), 'status-change-inbound-'),
    );
    const file = configOf(directory, `http://127.0.0.1:${address.port}`);
    process.env.GH_TOKEN = 'test-github-token';
    try {
      await program.parseAsync([
        'node',
        'test',
        'wakeInboundRecordedIssues',
        '--configFilePath',
        file,
        '--projectCode',
        'example',
      ]);
      expect(requests).toEqual([
        {
          body: JSON.stringify({ urls: [issueUrl] }),
          token: 'test-console-token',
        },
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
