import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { buildConsoleOperationMarker } from '../../../domain/usecases/consoleOperationMarker';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { startWebServer, stopWebServer } from './webServer';

const token = 'console-action-status-latency-test-token';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseRecord = (text: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error('expected a JSON object');
  }
  return parsed;
};

const project = (): Project => ({
  ...mock<Project>(),
  id: 'PVT_1',
  url: 'https://github.com/acme/projects/1',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'status-todo', name: 'Todo', color: 'BLUE', description: '' },
    ],
  },
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories: [
      { id: 'story-one', name: 'Story one', color: 'BLUE', description: '' },
      { id: 'story-two', name: 'Story two', color: 'RED', description: '' },
    ],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
});

const request = (
  server: http.Server,
  requestPath: string,
  body: unknown,
): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  const payload = JSON.stringify(body);
  const pendingRequest = new Promise<{
    statusCode: number;
    body: Record<string, unknown>;
  }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      clientRequest.destroy(new Error('request timed out'));
      reject(new Error('request timed out'));
    }, 2200);
    const clientRequest = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: `${requestPath}?k=${token}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        agent: new http.Agent({ keepAlive: false }),
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          (() => {
            clearTimeout(timeout);
            resolve({
              statusCode: response.statusCode ?? 0,
              body: parseRecord(Buffer.concat(chunks).toString('utf8')),
            });
          })(),
        );
      },
    );
    clientRequest.on('error', reject);
    clientRequest.setTimeout(2200, () =>
      clientRequest.destroy(new Error('request timed out')),
    );
    clientRequest.end(payload);
  });
  pendingRequests.add(pendingRequest);
  void pendingRequest.then(
    () => pendingRequests.delete(pendingRequest),
    () => pendingRequests.delete(pendingRequest),
  );
  return pendingRequest;
};

const pendingRequests = new Set<Promise<unknown>>();

const waitForWriteStarted = async (started: Promise<void>): Promise<void> => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      started,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error('write did not start')),
          2000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
};

const options = (
  dataDir: string,
  issueRepository: ReturnType<typeof mock<IssueRepository>>,
  projectRepository: ReturnType<typeof mock<ProjectRepository>>,
) => ({
  accessToken: token,
  uiDistDir: path.join(dataDir, 'ui-dist'),
  consoleDataOutputDir: dataDir,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  issueRepository,
  resolveProjectRepository: () => projectRepository,
  resolveProject: async (pjcode: string) =>
    pjcode === 'acme' ? { pjcode, project: project() } : null,
  isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
  isRepositoryConfigured: (owner: string, repository: string) =>
    owner === 'acme' && repository === 'repo',
  port: 0,
});

describe('console action status latency HTTP contract', () => {
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;
  let projectRepository: ReturnType<typeof mock<ProjectRepository>>;
  const servers = new Set<http.Server>();

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-action-latency-'));
    issueRepository = mock<IssueRepository>();
    projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockResolvedValue(project());
    projectRepository.updateStoryList.mockImplementation(
      async () => new Promise(() => undefined),
    );
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      url: 'https://github.com/acme/repo/issues/1',
      itemId: 'item-1',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        {
          ...mock<Issue>(),
          url: 'https://github.com/acme/repo/issues/1',
          itemId: 'item-1',
        },
      ],
      project: project(),
      cacheUsed: false,
    });
    issueRepository.getProjectItemById.mockResolvedValue({
      projectId: 'PVT_1',
      itemId: 'item-1',
      url: 'https://github.com/acme/repo/issues/1',
      isPr: false,
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue('octocat');
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
    issueRepository.createNewIssue.mockResolvedValue(1);
    issueRepository.addIssueToProject.mockResolvedValue('item-1');
    issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
      ...mock<Issue>(),
      url: 'https://github.com/acme/repo/issues/1',
      itemId: 'item-1',
      status: 'Todo',
      org: 'acme',
      repo: 'repo',
      number: 1,
      labels: [],
    });
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      url: 'https://github.com/acme/repo/issues/1',
      itemId: 'item-1',
    });
  });

  afterEach(async () => {
    await Promise.all([...servers].map((server) => stopWebServer(server)));
    servers.clear();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it.each([
    {
      route: '/api/triage',
      actionId: 'triage-prompt',
      body: {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
      },
      method: 'closeIssueByUrl' as const,
    },
    {
      route: '/api/review',
      actionId: 'review-prompt',
      body: {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/acme/repo/pull/1',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
      },
      method: 'closePullRequest' as const,
    },
    {
      route: '/api/intmux',
      actionId: 'intmux-prompt',
      body: {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
      },
      method: 'updateStatus' as const,
    },
    {
      route: '/api/comment',
      actionId: 'comment-prompt',
      body: {
        pjcode: 'acme',
        url: 'https://github.com/acme/repo/issues/1',
        body: 'Pending comment',
      },
      method: 'createCommentByUrl' as const,
    },
    {
      route: '/api/createissue',
      actionId: 'create-prompt',
      body: {
        pjcode: 'acme',
        title: 'New issue',
        storyName: '',
        nameWithOwner: 'acme/repo',
      },
      method: 'createNewIssue' as const,
    },
    {
      route: '/api/renameissue',
      actionId: 'renameissue-prompt',
      body: {
        issueUrl: 'https://github.com/acme/repo/issues/1',
        newTitle: 'Renamed issue',
      },
      method: 'updateIssueTitle' as const,
    },
    {
      route: '/api/deleteallcomments',
      actionId: 'deleteallcomments-prompt',
      body: { issueUrl: 'https://github.com/acme/repo/issues/1' },
      method: 'deleteAllCommentsByUrl' as const,
    },
    {
      route: '/api/setdependedissueurl',
      actionId: 'setdependedissueurl-prompt',
      body: {
        pjcode: 'acme',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        dependedIssueUrl: 'https://github.com/acme/repo/issues/2',
        projectItemId: 'item-1',
      },
      method: 'setDependedIssueUrl' as const,
    },
    {
      route: '/api/addstory',
      actionId: 'addstory-prompt',
      body: { pjcode: 'acme', storyName: 'Added story', color: 'BLUE' },
      method: 'updateStoryList' as const,
    },
    {
      route: '/api/deletestory',
      actionId: 'deletestory-prompt',
      body: { pjcode: 'acme', storyOptionId: 'story-two' },
      method: 'updateStoryList' as const,
    },
    {
      route: '/api/renamestory',
      actionId: 'renamestory-prompt',
      body: {
        pjcode: 'acme',
        storyOptionId: 'story-one',
        newName: 'Renamed story',
      },
      method: 'updateStoryList' as const,
    },
    {
      route: '/api/reorderstory',
      actionId: 'reorderstory-prompt',
      body: { pjcode: 'acme', storyOptionId: 'story-two', direction: 'up' },
      method: 'updateStoryList' as const,
    },
    {
      route: '/api/sortstoriesbycolor',
      actionId: 'sortstoriesbycolor-prompt',
      body: { pjcode: 'acme' },
      method: 'updateStoryList' as const,
    },
    {
      route: '/api/storycolor',
      actionId: 'storycolor-prompt',
      body: { pjcode: 'acme', storyOptionId: 'story-one', newColor: 'GREEN' },
      method: 'updateStoryList' as const,
    },
    {
      route: '/api/storydescription',
      actionId: 'storydescription-prompt',
      body: {
        pjcode: 'acme',
        storyOptionId: 'story-one',
        description: 'Description',
      },
      method: 'updateStoryList' as const,
    },
  ])(
    'responds in_progress within two seconds for $route while the GitHub write is pending',
    async ({ route, actionId, body, method }) => {
      const pendingWrite = new Promise<never>(() => undefined);
      if (method === 'updateStoryList') {
        projectRepository.updateStoryList.mockImplementation(
          async () => pendingWrite,
        );
      } else {
        issueRepository[method].mockImplementation(async () => pendingWrite);
      }
      const server = await startWebServer(
        options(dataDir, issueRepository, projectRepository),
      );
      servers.add(server);
      const startedAt = Date.now();
      const result = await Promise.race([
        request(server, route, {
          ...body,
          actionId,
          acceptsInProgress: true,
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2100)),
      ]);
      expect(result).not.toBeNull();
      if (result !== null) {
        expect(Date.now() - startedAt).toBeLessThanOrEqual(2000);
        expect(result).toEqual({
          statusCode: 200,
          body: { ok: true, state: 'in_progress', actionId },
        });
      }
    },
    15000,
  );

  it('records a rejected background write as failed action status with its error message', async () => {
    issueRepository.closeIssueByUrl.mockRejectedValue(
      new Error('GitHub write rejected'),
    );
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      const actionId = 'triage-failed';
      await request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        commentBody: 'Recorded before the write failed',
        actionId,
        acceptsInProgress: true,
      });
      let result: Awaited<ReturnType<typeof request>> | undefined;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        result = await request(server, '/api/actionstatus', { actionId });
        if (result.body.state === 'failed') break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      expect(result).toEqual({
        statusCode: 200,
        body: {
          ok: true,
          state: 'failed',
          statusCode: 502,
          error: 'GitHub write rejected',
          result: {
            ok: false,
            commentPosted: true,
            error: 'GitHub write rejected',
          },
        },
      });
    } finally {
      issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    }
  }, 15000);

  it('reports a queued result through actionstatus after early acceptance', async () => {
    const rateLimitResetAt = '2026-12-28T12:00:00.000Z';
    const rateLimitError = new GitHubRateLimitError(
      'HTTP 403 GitHub API rate limit exceeded',
      rateLimitResetAt,
    );
    issueRepository.closeIssueByUrl.mockRejectedValue(rateLimitError);
    const consoleErrorReporter = jest.fn(async () => {});
    const server = await startWebServer({
      ...options(dataDir, issueRepository, projectRepository),
      consoleErrorReporter,
    });
    servers.add(server);
    try {
      const body = {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
      };
      const acceptedBody = {
        ...body,
        actionId: 'accepted-rate-limit',
        acceptsInProgress: true,
      };
      expect(await request(server, '/api/triage', acceptedBody)).toEqual({
        statusCode: 200,
        body: {
          ok: true,
          state: 'in_progress',
          actionId: acceptedBody.actionId,
        },
      });
      let status: Awaited<ReturnType<typeof request>> | undefined;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        status = await request(server, '/api/actionstatus', {
          actionId: 'accepted-rate-limit',
        });
        if (status.body.state === 'completed') break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      const directBody = { ...body, actionId: 'direct-rate-limit' };
      const direct = await request(server, '/api/triage', directBody);
      expect(direct).toEqual({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(status).toEqual({
        statusCode: 200,
        body: {
          ok: true,
          state: 'completed',
          statusCode: direct.statusCode,
          result: direct.body,
        },
      });
      const entries = createFileRateLimitWriteQueue(
        path.join(dataDir, 'pressed-operation-queue.json'),
      ).list();
      expect(entries).toHaveLength(2);
      expect(entries.map((entry) => entry.rateLimitResetAt)).toEqual([
        rateLimitResetAt,
        rateLimitResetAt,
      ]);
      expect(entries.map((entry) => entry.args[0])).toMatchObject([
        { requestPath: '/api/triage', body: acceptedBody },
        { requestPath: '/api/triage', body: directBody },
      ]);
      expect(consoleErrorReporter).not.toHaveBeenCalled();
    } finally {
      issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    }
  }, 15000);

  it('runs the write again when an early-accepted action is resent', async () => {
    let writeCount = 0;
    issueRepository.closeIssueByUrl.mockImplementation(async () => {
      writeCount += 1;
      if (writeCount === 1) throw new Error('GitHub write rejected');
    });
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      const body = {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'resend-after-acceptance',
        acceptsInProgress: true,
      };
      await request(server, '/api/triage', body);
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const status = await request(server, '/api/actionstatus', {
          actionId: body.actionId,
        });
        if (status.body.state === 'failed') break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      await request(server, '/api/triage', body);
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (writeCount === 2) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      expect(writeCount).toBe(2);
    } finally {
      issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    }
  }, 15000);

  it('returns the completed route result through actionstatus', async () => {
    issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    const actionId = 'triage-completed-result';
    try {
      await expect(
        request(server, '/api/triage', {
          pjcode: 'acme',
          action: 'close',
          issueUrl: 'https://github.com/acme/repo/issues/1',
          projectItemId: 'item-1',
          actionId,
          acceptsInProgress: true,
        }),
      ).resolves.toMatchObject({ statusCode: 200 });
      let result: Awaited<ReturnType<typeof request>> | undefined;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        result = await request(server, '/api/actionstatus', { actionId });
        if (result.body.state === 'completed') break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      expect(result?.body).toEqual(
        expect.objectContaining({
          ok: true,
          state: 'completed',
          statusCode: 200,
        }),
      );
      expect(result?.body.result).toEqual(expect.any(Object));
    } finally {
      issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    }
  }, 15000);

  it('serializes background writes for the same project item in arrival order', async () => {
    let releaseFirst: () => void = () => undefined;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstWriteStarted: () => void = () => undefined;
    const firstWriteStarted = new Promise<void>((resolve) => {
      markFirstWriteStarted = resolve;
    });
    const writes: string[] = [];
    issueRepository.closeIssueByUrl.mockImplementation(async (issueUrl) => {
      writes.push(issueUrl);
      if (writes.length === 1) {
        markFirstWriteStarted();
        await firstWrite;
      }
    });
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      const first = request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'same-item-first',
        acceptsInProgress: true,
      });
      const second = request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'same-item-second',
        acceptsInProgress: true,
      });
      await waitForWriteStarted(firstWriteStarted);
      expect(writes).toEqual(['https://github.com/acme/repo/issues/1']);
      releaseFirst();
      await Promise.all([first, second]);
      let secondStatus: Awaited<ReturnType<typeof request>> | undefined;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        secondStatus = await request(server, '/api/actionstatus', {
          actionId: 'same-item-second',
        });
        if (secondStatus.body.state === 'completed') break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      expect(secondStatus?.body.state).toBe('completed');
      expect(writes).toHaveLength(2);
    } finally {
      releaseFirst();
    }
  }, 15000);

  it.each([['comment', 'triage'] as const, ['triage', 'comment'] as const])(
    'serializes same-item writes across %s and %s routes in arrival order',
    async (firstRoute, secondRoute) => {
      let releaseFirst: () => void = () => undefined;
      const firstWrite = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let markFirstWriteStarted: () => void = () => undefined;
      const firstWriteStarted = new Promise<void>((resolve) => {
        markFirstWriteStarted = resolve;
      });
      const writes: string[] = [];
      const postedComment = {
        id: 1,
        author: 'octocat',
        body: 'First action comment',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      };
      const holdFirstWrite = async (): Promise<void> => {
        if (writes.length === 1) {
          markFirstWriteStarted();
          await firstWrite;
        }
      };
      issueRepository.createCommentByUrl.mockImplementation(
        async (issueUrl, body) => {
          writes.push(`comment:${body}`);
          await holdFirstWrite();
          return postedComment;
        },
      );
      issueRepository.closeIssueByUrl.mockImplementation(async (issueUrl) => {
        writes.push(`close:${issueUrl}`);
        await holdFirstWrite();
      });
      const server = await startWebServer(
        options(dataDir, issueRepository, projectRepository),
      );
      servers.add(server);
      const commentBody = {
        pjcode: 'acme',
        url: 'https://github.com/acme/repo/issues/1',
        body: 'First action comment',
        actionId: 'cross-route-first-comment',
        acceptsInProgress: true,
      };
      const triageBody = {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        expectedStatusName: 'Todo',
        actionId: 'cross-route-second-triage',
        acceptsInProgress: true,
      };
      const bodies = { comment: commentBody, triage: triageBody };
      const routes = { comment: '/api/comment', triage: '/api/triage' };
      try {
        const first = request(server, routes[firstRoute], bodies[firstRoute]);
        await waitForWriteStarted(firstWriteStarted);
        const second = request(
          server,
          routes[secondRoute],
          bodies[secondRoute],
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        expect(writes).toEqual([
          firstRoute === 'comment'
            ? `comment:First action comment\n${buildConsoleOperationMarker(commentBody.actionId, 'createCommentByUrl#0')}`
            : 'close:https://github.com/acme/repo/issues/1',
        ]);
        const firstAccepted = await Promise.race([
          first,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
        expect(firstAccepted).toMatchObject({
          statusCode: 200,
          body: { state: 'in_progress' },
        });
        const secondAccepted = await Promise.race([
          second,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
        expect(secondAccepted).toMatchObject({
          statusCode: 200,
          body: { state: 'in_progress' },
        });
        releaseFirst();
        await expect(first).resolves.toMatchObject({ statusCode: 200 });
        await expect(second).resolves.toMatchObject({ statusCode: 200 });
        for (let attempt = 0; attempt < 40 && writes.length < 2; attempt += 1) {
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
        }
        expect(writes).toEqual(
          firstRoute === 'comment'
            ? [
                `comment:First action comment\n${buildConsoleOperationMarker(commentBody.actionId, 'createCommentByUrl#0')}`,
                'close:https://github.com/acme/repo/issues/1',
              ]
            : [
                'close:https://github.com/acme/repo/issues/1',
                `comment:First action comment\n${buildConsoleOperationMarker(commentBody.actionId, 'createCommentByUrl#0')}`,
              ],
        );
      } finally {
        releaseFirst();
      }
    },
  );

  it('waits for the final result when acceptsInProgress is absent', async () => {
    let releaseWrite: () => void = () => undefined;
    const pendingWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    issueRepository.closeIssueByUrl.mockImplementation(
      async () => pendingWrite,
    );
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      let settled = false;
      const response = request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'legacy-final-result',
      });
      void response.finally(() => {
        settled = true;
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      releaseWrite();
      expect((await response).statusCode).toBe(200);
    } finally {
      releaseWrite();
    }
  });

  it('writes completion and failure receipt durations from the same action receipt', async () => {
    const consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => {});
    const writeDelayMs = 150;
    issueRepository.closeIssueByUrl
      .mockImplementationOnce(
        async () =>
          await new Promise<void>((resolve) =>
            setTimeout(resolve, writeDelayMs),
          ),
      )
      .mockImplementationOnce(
        async () =>
          await new Promise<void>((_, reject) =>
            setTimeout(
              () => reject(new Error('GitHub write rejected')),
              writeDelayMs,
            ),
          ),
      );
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      await request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'receipt-completed',
        acceptsInProgress: true,
      });
      await request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'receipt-failed',
        acceptsInProgress: true,
      });
      let receiptLines: string[] = [];
      for (let attempt = 0; attempt < 40; attempt += 1) {
        receiptLines = consoleLogSpy.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.startsWith('[console-action-receipt] '));
        if (receiptLines.length >= 6) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      const payloads = receiptLines.map((line) =>
        parseRecord(line.slice('[console-action-receipt] '.length)),
      );
      for (const actionId of ['receipt-completed', 'receipt-failed']) {
        const actionReceipts = payloads.filter(
          (payload) => payload.actionId === actionId,
        );
        expect(actionReceipts).toHaveLength(3);
        const completion = actionReceipts[2];
        expect(completion).toMatchObject({
          actionId,
          route: '/api/triage',
          outcome:
            actionId === 'receipt-completed'
              ? 'write_completed'
              : 'write_failed',
          statusCode: actionId === 'receipt-completed' ? 200 : 500,
        });
        const responded = actionReceipts[1];
        expect(typeof responded.durationMs).toBe('number');
        if (typeof responded.durationMs !== 'number') {
          throw new Error('expected responded durationMs to be a number');
        }
        expect(responded.durationMs).toBeLessThanOrEqual(2000);
        expect(responded.durationMs).toBeLessThan(writeDelayMs);
        expect(typeof completion.durationMs).toBe('number');
        if (typeof completion.durationMs !== 'number') {
          throw new Error('expected durationMs to be a number');
        }
        if (actionId === 'receipt-completed') {
          expect(completion.durationMs).toBeLessThanOrEqual(2000);
        }
        expect(completion.durationMs).toBeGreaterThanOrEqual(writeDelayMs);
        expect(completion.receivedAt).toBe(actionReceipts[0].receivedAt);
      }
    } finally {
      consoleLogSpy.mockRestore();
    }
  });

  it('waits for a pending item write before another item-scoped route', async () => {
    let releaseWrite: () => void = () => undefined;
    const pendingWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    issueRepository.closeIssueByUrl.mockImplementation(
      async () => pendingWrite,
    );
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      await request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'pending-item-write',
        acceptsInProgress: true,
      });
      const comment = request(server, '/api/comment', {
        pjcode: 'acme',
        url: 'https://github.com/acme/repo/issues/1',
        body: 'Comment after triage',
        projectItemId: 'item-1',
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      releaseWrite();
      await expect(comment).resolves.toMatchObject({ statusCode: 200 });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/acme/repo/issues/1',
        'Comment after triage',
      );
    } finally {
      releaseWrite();
    }
  });

  it('reports a queued second action as in_progress and does not repeat its write', async () => {
    let releaseFirst: () => void = () => undefined;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const writes: string[] = [];
    issueRepository.closeIssueByUrl.mockImplementation(async (issueUrl) => {
      writes.push(issueUrl);
      if (writes.length === 1) await firstWrite;
    });
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      const first = request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'status-first',
        acceptsInProgress: true,
      });
      const second = request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'status-second',
        acceptsInProgress: true,
      });
      await Promise.all([first, second]);
      await expect(
        request(server, '/api/actionstatus', { actionId: 'status-second' }),
      ).resolves.toEqual({
        statusCode: 200,
        body: { ok: true, state: 'in_progress' },
      });
      expect(writes).toEqual(['https://github.com/acme/repo/issues/1']);
      const repeated = await request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'status-second',
        acceptsInProgress: true,
      });
      expect(repeated.body).toEqual({
        ok: true,
        state: 'in_progress',
        actionId: 'status-second',
      });
      expect(writes).toEqual(['https://github.com/acme/repo/issues/1']);
      releaseFirst();
      await request(server, '/api/actionstatus', { actionId: 'status-first' });
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const status = await request(server, '/api/actionstatus', {
          actionId: 'status-second',
        });
        if (status.body.state === 'completed') break;
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      expect(writes).toHaveLength(2);
    } finally {
      releaseFirst();
    }
  }, 15000);

  it('marks an early triage failure and then runs the next item operation', async () => {
    let rejectWrite: (cause: Error) => void = () => undefined;
    const failedWrite = new Promise<void>((_resolve, reject) => {
      rejectWrite = reject;
    });
    issueRepository.closeIssueByUrl.mockImplementation(async () => failedWrite);
    const server = await startWebServer(
      options(dataDir, issueRepository, projectRepository),
    );
    servers.add(server);
    try {
      await request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'throwing-triage',
        acceptsInProgress: true,
      });
      const comment = request(server, '/api/comment', {
        pjcode: 'acme',
        url: 'https://github.com/acme/repo/issues/1',
        body: 'After failed triage',
        projectItemId: 'item-1',
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      rejectWrite(new Error('GitHub write rejected'));
      await expect(comment).resolves.toMatchObject({ statusCode: 200 });
      await expect(
        request(server, '/api/actionstatus', { actionId: 'throwing-triage' }),
      ).resolves.toEqual({
        statusCode: 200,
        body: {
          ok: true,
          state: 'failed',
          statusCode: 500,
          error: 'GitHub write rejected',
          result: {
            ok: false,
            error: 'GitHub write rejected',
          },
        },
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/acme/repo/issues/1',
        'After failed triage',
      );
    } finally {
      rejectWrite(new Error('GitHub write rejected'));
    }
  }, 15000);
});
