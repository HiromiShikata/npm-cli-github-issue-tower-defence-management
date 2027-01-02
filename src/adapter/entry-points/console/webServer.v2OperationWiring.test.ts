import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueAttachmentRepository } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { CachedProjectIssues } from '../../repositories/ProjectIssuesCacheRepository';
import { createWebServer } from './webServer';

const project: Project = {
  id: 'project-id',
  url: 'https://github.com/users/owner/projects/1',
  databaseId: 1,
  name: 'Example project',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const issue: Issue = {
  nameWithOwner: 'example/repository',
  number: 12,
  title: 'Issue',
  state: 'OPEN',
  status: 'Todo',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/example/repository/issues/12',
  assignees: [],
  labels: [],
  org: 'example',
  repo: 'repository',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-25T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
};

const request = (
  port: number,
  requestPath: string,
  body: string,
): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const clientRequest = http.request(
      {
        host: '127.0.0.1',
        port,
        path: requestPath,
        method: 'POST',
        headers: {
          'x-pv-token': 'test-token',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    clientRequest.on('error', reject);
    clientRequest.end(body);
  });

const getRequest = (
  port: number,
  requestPath: string,
): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const clientRequest = http.request(
      { host: '127.0.0.1', port, path: requestPath, method: 'GET' },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    clientRequest.on('error', reject);
    clientRequest.end();
  });

const createWebServerWithIssueOperations = (
  options: Parameters<typeof createWebServer>[0],
  enabled: boolean,
) =>
  createWebServer(
    Object.assign(options, { enableConsoleV2IssueOperations: enabled }),
  );

describe('createWebServer V2 operation wiring', () => {
  it('passes the configured attachment repository to an authenticated upload operation', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-attachment-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');

    const cachedProjectIssues: CachedProjectIssues = {
      lastFetchedAt: '2026-12-25T00:00:00.000Z',
      lastFullFetchAt: '2026-12-25T00:00:00.000Z',
      project,
      issues: [issue],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: { [issue.itemId]: '2026-12-25T00:00:00.000Z' },
    };
    const uploadAttachment = jest.fn().mockResolvedValue('uploaded');
    const issueAttachmentRepository: IssueAttachmentRepository = {
      uploadAttachment,
    };
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueOrPullRequestBody.mockResolvedValue('');
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    const resolveProject = jest.fn().mockResolvedValue({
      pjcode: 'example',
      project,
    });
    const isRepositoryConfigured = jest.fn().mockReturnValue(true);
    const server = createWebServerWithIssueOperations(
      {
        accessToken: 'test-token',
        uiDistDir: v1Directory,
        v2UiDistDir: v2Directory,
        consoleDataOutputDir: fixtureDirectory,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        projectIssuesCacheRepository: {
          read: jest.fn().mockResolvedValue(cachedProjectIssues),
        },
        resolveProject,
        resolveUnqueuedIssueRepository: jest
          .fn()
          .mockReturnValue(issueRepository),
        resolveUnqueuedProjectRepository: jest.fn().mockReturnValue({
          updateStoryList: jest.fn(),
          getProject: jest.fn(),
        }),
        issueAttachmentRepository,
        isRepositoryConfigured,
      },
      true,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');

    const body = JSON.stringify({
      operationId: 'operation-attachment-1',
      kind: 'AttachmentUpload',
      projectItemId: issue.itemId,
      value: {
        kind: 'AttachmentUpload',
        fileName: 'screen.txt',
        contentBase64: 'ZmlsZQ==',
      },
    });
    try {
      const response = await request(
        address.port,
        '/v2/api/projects/example/operations',
        body,
      );

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ kind: 'applied' });
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
      expect(uploadAttachment).toHaveBeenCalledWith({
        issueOrPullRequestUrl: issue.url,
        fileName: 'screen.txt',
        content: Buffer.from('file'),
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('does not write to GitHub for an operation when V2 issue operations are disabled', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-operation-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const uploadAttachment = jest.fn().mockResolvedValue('uploaded');
    const issueAttachmentRepository: IssueAttachmentRepository = {
      uploadAttachment,
    };
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    const resolveProject = jest.fn().mockResolvedValue({
      pjcode: 'example',
      project,
    });
    const server = createWebServerWithIssueOperations(
      {
        accessToken: 'test-token',
        uiDistDir: v1Directory,
        v2UiDistDir: v2Directory,
        consoleDataOutputDir: fixtureDirectory,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        projectIssuesCacheRepository: {
          read: jest.fn().mockResolvedValue({
            lastFetchedAt: '2026-12-25T00:00:00.000Z',
            lastFullFetchAt: '2026-12-25T00:00:00.000Z',
            project,
            issues: [issue],
            storyIssueUrlByOptionName: {},
            storyOptions: [],
            itemUpdatedAtByItemId: {
              [issue.itemId]: '2026-12-25T00:00:00.000Z',
            },
          }),
        },
        resolveProject,
        resolveUnqueuedIssueRepository: jest
          .fn()
          .mockReturnValue(issueRepository),
        resolveUnqueuedProjectRepository: jest.fn().mockReturnValue({
          updateStoryList: jest.fn(),
          getProject: jest.fn(),
        }),
        issueAttachmentRepository,
        isRepositoryConfigured: jest.fn().mockReturnValue(true),
      },
      false,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');

    const body = JSON.stringify({
      operationId: 'operation-close-1',
      kind: 'AttachmentUpload',
      projectItemId: issue.itemId,
      value: {
        kind: 'AttachmentUpload',
        fileName: 'screen.txt',
        contentBase64: 'ZmlsZQ==',
      },
    });
    try {
      const response = await request(
        address.port,
        '/v2/api/projects/example/operations',
        body,
      );

      expect(response.statusCode).toBe(501);
      expect(JSON.parse(response.body)).toEqual({
        kind: 'unsupportedKind',
        operationKind: 'AttachmentUpload',
      });
      expect(uploadAttachment).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });
});

describe('createWebServer V2 issue edit operations', () => {
  const startIssueEditServer = async (enabled: boolean) => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-edit-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const cachedProjectIssues: CachedProjectIssues = {
      lastFetchedAt: '2026-12-25T00:00:00.000Z',
      lastFullFetchAt: '2026-12-25T00:00:00.000Z',
      project,
      issues: [issue],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: { [issue.itemId]: '2026-12-25T00:00:00.000Z' },
    };
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueByUrl.mockResolvedValue(issue);
    issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(issue);
    issueRepository.updateIssueTitle.mockResolvedValue(undefined);
    issueRepository.updateIssueBody.mockResolvedValue(undefined);
    issueRepository.updateIssueCommentBody.mockResolvedValue(undefined);
    issueRepository.getIssueOrPullRequestState.mockResolvedValue({
      state: 'OPEN',
      merged: false,
      isPullRequest: false,
      title: issue.title,
      stateReason: 'REOPENED',
    });
    issueRepository.getIssueOrPullRequestBody.mockResolvedValue(issue.body);
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    issueRepository.getIssueOrPullRequestCrossReferences.mockResolvedValue([]);
    issueRepository.findRelatedOpenPRs.mockResolvedValue([]);
    const server = createWebServerWithIssueOperations(
      {
        accessToken: 'test-token',
        uiDistDir: v1Directory,
        v2UiDistDir: v2Directory,
        consoleDataOutputDir: fixtureDirectory,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        projectIssuesCacheRepository: {
          read: jest.fn().mockResolvedValue(cachedProjectIssues),
        },
        resolveProject: jest.fn().mockResolvedValue({
          pjcode: 'example',
          project,
        }),
        resolveIssueRepository: jest.fn().mockReturnValue(issueRepository),
        resolveUnqueuedIssueRepository: jest
          .fn()
          .mockReturnValue(issueRepository),
        resolveUnqueuedProjectRepository: jest.fn().mockReturnValue({
          updateStoryList: jest.fn(),
          getProject: jest.fn(),
        }),
        issueAttachmentRepository: { uploadAttachment: jest.fn() },
        isRepositoryConfigured: jest.fn().mockReturnValue(true),
      },
      enabled,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    return {
      port: address.port,
      issueRepository,
      close: async () => {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
        fs.rmSync(fixtureDirectory, { recursive: true, force: true });
      },
    };
  };

  it.each([true, false])(
    'passes issue operations enabled=%s to the V2 detail response',
    async (enabled) => {
      const started = await startIssueEditServer(enabled);
      try {
        const response = await getRequest(
          started.port,
          '/v2/api/projects/example/items/item-1/detail?k=test-token',
        );

        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toMatchObject({
          issueOperationsEnabled: enabled,
        });
      } finally {
        await started.close();
      }
    },
  );

  const editBodies = [
    {
      kind: 'IssueRename',
      value: {
        kind: 'IssueRename',
        newTitle: 'Renamed issue',
        previousTitle: 'Issue',
      },
    },
    {
      kind: 'IssueBodyUpdate',
      value: {
        kind: 'IssueBodyUpdate',
        body: '- [x] Checked task',
        previousBody: '',
      },
    },
  ] as const;

  it.each(editBodies)(
    'applies a $kind operation through the endpoint when issue operations are enabled',
    async ({ kind, value }) => {
      const started = await startIssueEditServer(true);
      try {
        const response = await request(
          started.port,
          '/v2/api/projects/example/operations',
          JSON.stringify({
            operationId: `operation-${kind}-1`,
            kind,
            projectItemId: issue.itemId,
            value,
          }),
        );

        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toEqual({ kind: 'applied' });
        if (kind === 'IssueRename') {
          expect(started.issueRepository.updateIssueTitle).toHaveBeenCalledWith(
            issue,
            'Renamed issue',
          );
        } else {
          expect(started.issueRepository.updateIssueBody).toHaveBeenCalledWith(
            expect.anything(),
            '- [x] Checked task',
          );
        }
      } finally {
        await started.close();
      }
    },
  );

  it.each(editBodies)(
    'does not write a $kind operation to GitHub when issue operations are disabled',
    async ({ kind, value }) => {
      const started = await startIssueEditServer(false);
      try {
        const response = await request(
          started.port,
          '/v2/api/projects/example/operations',
          JSON.stringify({
            operationId: `operation-${kind}-2`,
            kind,
            projectItemId: issue.itemId,
            value,
          }),
        );

        expect(response.statusCode).toBe(501);
        expect(JSON.parse(response.body)).toEqual({
          kind: 'unsupportedKind',
          operationKind: kind,
        });
        expect(started.issueRepository.updateIssueTitle).not.toHaveBeenCalled();
        expect(started.issueRepository.updateIssueBody).not.toHaveBeenCalled();
      } finally {
        await started.close();
      }
    },
  );
});
