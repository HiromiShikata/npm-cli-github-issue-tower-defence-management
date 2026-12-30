import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { RateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { createConsoleOperationJournal } from './consoleOperationJournal';
import { startWebServer, stopWebServer } from './webServer';

const token = 'recovery-test-token';
const issueUrl = 'https://github.com/acme/repo/issues/1';
const project = (overrides: Partial<Project> = {}): Project => ({
  ...mock<Project>(),
  id: 'PVT_1',
  url: 'https://github.com/orgs/acme/projects/1',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'status-todo', name: 'Todo', color: 'BLUE', description: '' },
      { id: 'status-ready', name: 'Ready', color: 'GREEN', description: '' },
      {
        id: 'status-workspace',
        name: 'Awaiting workspace',
        color: 'YELLOW',
        description: '',
      },
    ],
  },
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories: [],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
  nextActionDate: null,
  nextActionHour: null,
  ...overrides,
});
const taskIssue = (overrides: Partial<Issue> = {}): Issue => ({
  ...mock<Issue>(),
  url: issueUrl,
  itemId: 'item-1',
  title: 'Accepted title',
  nameWithOwner: 'acme/repo',
  state: 'OPEN',
  status: 'Todo',
  story: null,
  assignees: ['octocat'],
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  body: '',
  author: 'octocat',
  isInProgress: false,
  estimationMinutes: null,
  completionDate50PercentConfidence: null,
  dependedIssueUrls: [],
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  org: 'acme',
  repo: 'repo',
  number: 1,
  labels: [],
  isPr: false,
  isClosed: false,
  nextActionDate: null,
  nextActionHour: null,
  ...overrides,
});
const gate = () => {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    resolve: () => {
      if (release === undefined) throw new Error('gate is not initialized');
      release();
    },
  };
};
const waitForGate = async (promise: Promise<void>) => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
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
const serverOptions = (
  dataDir: string,
  issueRepository: ReturnType<typeof mock<IssueRepository>>,
  projectRepository: ReturnType<typeof mock<ProjectRepository>>,
) => ({
  accessToken: token,
  uiDistDir: path.join(dataDir, 'ui-dist'),
  consoleDataOutputDir: dataDir,
  consoleActionStoreDir: dataDir,
  dashboardProjectConfigDirectory: dataDir,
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
const request = (
  server: http.Server,
  requestPath: string,
  body: unknown,
): Promise<{ statusCode: number; body: Record<string, unknown> }> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const client = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: `${requestPath}?k=${token}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () => {
          try {
            const body: unknown = JSON.parse(
              Buffer.concat(chunks).toString('utf8'),
            );
            if (
              body === null ||
              typeof body !== 'object' ||
              Array.isArray(body)
            )
              throw new Error('expected a JSON object');
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Object.fromEntries(Object.entries(body)),
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      },
    );
    client.on('error', reject);
    client.end(payload);
  });
};
const actionStatus = (server: http.Server, actionId: string) =>
  request(server, '/api/actionstatus', { actionId });
const waitForState = async (
  server: http.Server,
  actionId: string,
  state: string,
) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await actionStatus(server, actionId);
    if (result.body.state === state) return result;
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`action ${actionId} did not reach ${state}`);
};

describe('console accepted operation recovery', () => {
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;
  let projectRepository: ReturnType<typeof mock<ProjectRepository>>;
  let server: http.Server | undefined;
  let journal: ReturnType<typeof createConsoleOperationJournal>;
  const posted = {
    id: 1,
    author: 'octocat',
    body: 'saved',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  const seed = (
    actionId: string,
    phase: 'writing' | 'done' | 'queued',
    acceptedAtMs = 1000,
  ) => {
    const body = {
      pjcode: 'acme',
      url: issueUrl,
      body: 'saved',
      actionId,
      acceptsInProgress: true,
    };
    const args = [
      issueUrl,
      `saved\n<!-- tdpm-operation: ${actionId}/createCommentByUrl#0 -->`,
    ];
    journal.accept({
      actionId,
      requestPath: '/api/comment',
      body,
      acceptedAtMs,
    });
    journal.saveStep(actionId, {
      key: 'createCommentByUrl#0',
      phase,
      args,
      result: phase === 'done' ? posted : null,
    });
    return args;
  };
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-recovery-'));
    fs.writeFileSync(
      path.join(dataDir, 'acme.config.yaml'),
      'manager: octocat\n',
    );
    journal = createConsoleOperationJournal(
      path.join(dataDir, '.console-accepted-operations', '0'),
    );
    issueRepository = mock<IssueRepository>();
    projectRepository = mock<ProjectRepository>();
    issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(taskIssue());
    issueRepository.getIssueByUrl.mockResolvedValue(taskIssue());
    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'item-1',
      projectId: 'PVT_1',
      url: issueUrl,
      isPr: false,
    });
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    issueRepository.readCachedIssues.mockResolvedValue(null);
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-01-01T00:00:00.000Z',
    );
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: project(),
      cacheUsed: false,
    });
    issueRepository.createCommentByUrl.mockResolvedValue(posted);
    projectRepository.getProject.mockResolvedValue(project());
  });
  afterEach(async () => {
    if (server !== undefined) await stopWebServer(server);
    server = undefined;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  it.each([true, false])(
    'checks the marker before resuming a writing comment (present: %s)',
    async (present) => {
      const args = seed('comment', 'writing');
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue(
        present ? [{ ...posted, body: String(args[1]) }] : [],
      );
      server = await startWebServer(
        serverOptions(dataDir, issueRepository, projectRepository),
      );
      expect(await waitForState(server, 'comment', 'completed')).toMatchObject({
        body: { statusCode: 200 },
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(
        present ? 0 : 1,
      );
      if (!present)
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          ...args,
        );
      expect(journal.get('comment')).toBeNull();
    },
  );
  it('does not repeat a completed comment step', async () => {
    seed('done', 'done');
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    await waitForState(server, 'done', 'completed');
    expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    expect(journal.get('done')).toBeNull();
  });
  it('does not repeat a queued comment step', async () => {
    seed('queued', 'queued');
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    await waitForState(server, 'queued', 'completed');
    expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
  });
  it('fails without writing if the marker cannot be read', async () => {
    seed('unreadable', 'writing');
    issueRepository.getIssueOrPullRequestComments.mockRejectedValue(
      new Error('read failed'),
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    expect(await waitForState(server, 'unreadable', 'failed')).toMatchObject({
      body: { statusCode: 409 },
    });
    expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    'resumes a writing status with its saved arguments (already applied: %s)',
    async (applied) => {
      const actionId = 'status-writing';
      const body = {
        pjcode: 'acme',
        issueUrl,
        projectItemId: 'item-1',
        action: 'set_status',
        statusName: 'Ready',
        actionId,
        acceptsInProgress: true,
      };
      const args = [
        project({ name: 'Project at acceptance' }),
        taskIssue(),
        'status-ready',
      ];
      journal.accept({
        actionId,
        requestPath: '/api/triage',
        body,
        acceptedAtMs: 1000,
      });
      journal.saveStep(actionId, {
        key: 'updateStatus#0',
        phase: 'writing',
        args,
        result: null,
      });
      const liveIssue = taskIssue({
        title: 'Title after acceptance',
        status: applied ? 'Ready' : 'Todo',
      });
      issueRepository.getIssueByUrl.mockResolvedValue(liveIssue);
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(liveIssue);
      server = await startWebServer(
        serverOptions(dataDir, issueRepository, projectRepository),
      );
      expect(await waitForState(server, actionId, 'completed')).toMatchObject({
        body: { statusCode: 200 },
      });
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(
        applied ? 0 : 1,
      );
      if (!applied)
        expect(issueRepository.updateStatus).toHaveBeenCalledWith(...args);
      expect(journal.get(actionId)).toBeNull();
    },
  );
  it('does not execute a writing step already tagged in the rate-limit queue', async () => {
    const args = seed('queue-overlap', 'writing');
    const rateLimitWriteQueue = mock<RateLimitWriteQueue>();
    const queuedWrite = {
      id: 'queued-comment',
      tokenKey: 'test-token',
      method: 'createCommentByUrl',
      args,
      enqueuedAt: new Date(1000).toISOString(),
      rateLimitResetAt: null,
      resendAttempts: 0,
      operationActionId: 'queue-overlap',
      operationStepKey: 'createCommentByUrl#0',
    };
    rateLimitWriteQueue.list.mockReturnValue([queuedWrite]);
    const options = {
      ...serverOptions(dataDir, issueRepository, projectRepository),
      rateLimitWriteQueue,
    };
    server = await startWebServer(options);
    expect(
      await waitForState(server, 'queue-overlap', 'completed'),
    ).toMatchObject({ body: { statusCode: 200 } });
    expect(rateLimitWriteQueue.list.mock.calls.length).toBeGreaterThan(0);
    expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    expect(rateLimitWriteQueue.append.mock.calls).toHaveLength(0);
    expect(journal.get('queue-overlap')).toBeNull();
  });
  it('enrolls recovered operations by acceptance time before a live request for the same item', async () => {
    const laterArgs = seed('accepted-later', 'writing', 2000);
    const earlierArgs = seed('accepted-earlier', 'writing', 1000);
    const earlierStarted = gate();
    const earlierRelease = gate();
    const laterStarted = gate();
    const laterRelease = gate();
    const writes: string[] = [];
    issueRepository.createCommentByUrl.mockImplementation(
      async (_url, commentBody) => {
        writes.push(commentBody);
        if (commentBody === earlierArgs[1]) {
          earlierStarted.resolve();
          await earlierRelease.promise;
        } else if (commentBody === laterArgs[1]) {
          laterStarted.resolve();
          await laterRelease.promise;
        }
        return { ...posted, body: commentBody };
      },
    );
    try {
      server = await startWebServer(
        serverOptions(dataDir, issueRepository, projectRepository),
      );
      await waitForGate(earlierStarted.promise);
      const live = await request(server, '/api/comment', {
        pjcode: 'acme',
        url: issueUrl,
        body: 'Live comment',
        actionId: 'live-comment',
        acceptsInProgress: true,
      });
      expect(live).toMatchObject({
        statusCode: 200,
        body: { state: 'in_progress' },
      });
      expect((await actionStatus(server, 'accepted-later')).body.state).toBe(
        'in_progress',
      );
      expect(writes).toEqual([earlierArgs[1]]);
      earlierRelease.resolve();
      await waitForGate(laterStarted.promise);
      expect((await actionStatus(server, 'live-comment')).body.state).toBe(
        'in_progress',
      );
      expect(writes).toEqual([earlierArgs[1], laterArgs[1]]);
      laterRelease.resolve();
      for (const actionId of [
        'accepted-earlier',
        'accepted-later',
        'live-comment',
      ]) {
        expect(await waitForState(server, actionId, 'completed')).toMatchObject(
          { body: { statusCode: 200 } },
        );
        expect(journal.get(actionId)).toBeNull();
      }
      expect(writes).toEqual([
        earlierArgs[1],
        laterArgs[1],
        'Live comment\n<!-- tdpm-operation: live-comment/createCommentByUrl#0 -->',
      ]);
    } finally {
      earlierRelease.resolve();
      laterRelease.resolve();
    }
  });
  it('continues the status write after a completed merge without approving or merging again', async () => {
    const actionId = 'merge-done';
    const prUrl = 'https://github.com/acme/repo/pull/2';
    const body = {
      pjcode: 'acme',
      prUrl,
      projectItemId: 'item-2',
      action: 'approve_and_merge',
      actionId,
      acceptsInProgress: true,
    };
    journal.accept({
      actionId,
      requestPath: '/api/review',
      body,
      acceptedAtMs: 1000,
    });
    journal.saveStep(actionId, {
      key: 'approvePullRequest#0',
      phase: 'done',
      args: [prUrl],
      result: null,
    });
    journal.saveStep(actionId, {
      key: 'mergePullRequest#0',
      phase: 'done',
      args: [prUrl],
      result: null,
    });
    const pullRequest = taskIssue({
      url: prUrl,
      itemId: 'item-2',
      number: 2,
      isPr: true,
      isClosed: true,
      state: 'CLOSED',
    });
    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'item-2',
      projectId: 'PVT_1',
      url: prUrl,
      isPr: true,
    });
    issueRepository.getIssueByUrl.mockResolvedValue(pullRequest);
    issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(pullRequest);
    issueRepository.getOpenPullRequest.mockResolvedValue(null);
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Merged change',
      state: 'CLOSED',
      merged: true,
      isDraft: false,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      headRefName: 'change',
      baseRefName: 'main',
      author: 'contributor',
      files: [],
    });
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    expect(await waitForState(server, actionId, 'completed')).toMatchObject({
      body: { statusCode: 200 },
    });
    expect(issueRepository.approvePullRequest).not.toHaveBeenCalled();
    expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(issueRepository.updateStatus.mock.calls[0]).toEqual([
      project(),
      expect.objectContaining({ url: prUrl, itemId: 'item-2' }),
      'status-workspace',
    ]);
    expect(journal.get(actionId)).toBeNull();
  });
  it('resumes saved story cleanup after the story list update even when the live story and task list are gone', async () => {
    const actionId = 'story-cleanup';
    const storyOption = {
      id: 'story-delete',
      name: 'Deleted story',
      color: 'BLUE',
      description: '',
    } satisfies NonNullable<Project['story']>['stories'][number];
    const savedProject = project({
      story: {
        name: 'Story',
        fieldId: 'story-field',
        databaseId: 1,
        stories: [storyOption],
        workflowManagementStory: { id: 'workflow', name: 'Workflow' },
      },
    });
    const storyIssue = taskIssue({
      url: 'https://github.com/acme/repo/issues/3',
      itemId: 'item-3',
      number: 3,
      title: storyOption.name,
      labels: ['story'],
    });
    const savedTask = taskIssue({
      story: storyOption.name,
      storyOptionId: storyOption.id,
    });
    const cleanupStarted = gate();
    const cleanupRelease = gate();
    projectRepository.getProject.mockResolvedValue(savedProject);
    projectRepository.updateStoryList.mockResolvedValue([]);
    issueRepository.getStoryObjectMap.mockResolvedValue(
      new Map([
        [
          storyOption.id,
          { story: storyOption, storyIssue, issues: [savedTask] },
        ],
      ]),
    );
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [storyIssue, savedTask],
      project: savedProject,
      cacheUsed: false,
    });
    issueRepository.closeIssueByUrl.mockImplementation(async () => {
      cleanupStarted.resolve();
      await cleanupRelease.promise;
    });
    try {
      server = await startWebServer({
        ...serverOptions(dataDir, issueRepository, projectRepository),
        resolveProject: async (pjcode: string) => ({
          pjcode,
          project: savedProject,
        }),
      });
      expect(
        await request(server, '/api/deletestory', {
          pjcode: 'acme',
          storyOptionId: storyOption.id,
          actionId,
          acceptsInProgress: true,
        }),
      ).toMatchObject({ body: { state: 'in_progress' } });
      await waitForGate(cleanupStarted.promise);
      const interrupted = structuredClone(journal.get(actionId));
      expect(interrupted).not.toBeNull();
      if (interrupted === null)
        throw new Error('cleanup operation was not persisted');
      expect(interrupted.steps).toContainEqual(
        expect.objectContaining({ key: 'updateStoryList#0', phase: 'done' }),
      );
      expect((await actionStatus(server, actionId)).body.state).toBe(
        'in_progress',
      );
      cleanupRelease.resolve();
      await waitForState(server, actionId, 'completed');
      await stopWebServer(server);
      server = undefined;
      fs.rmSync(dataDir, { recursive: true, force: true });
      dataDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-cleanup-recovery-'),
      );
      fs.writeFileSync(
        path.join(dataDir, 'acme.config.yaml'),
        'manager: octocat\n',
      );
      journal = createConsoleOperationJournal(
        path.join(dataDir, '.console-accepted-operations', '0'),
      );
      journal.accept(interrupted);
      for (const step of interrupted.steps) journal.saveStep(actionId, step);
      issueRepository.closeIssueByUrl.mockReset().mockResolvedValue();
      issueRepository.clearProjectField.mockClear();
      issueRepository.getIssueOrPullRequestState.mockResolvedValue({
        state: 'OPEN',
        merged: false,
        isPullRequest: false,
        title: storyOption.name,
        stateReason: '',
      });
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project: project(),
        cacheUsed: false,
      });
      projectRepository.getProject.mockResolvedValue(project());
      projectRepository.updateStoryList.mockClear();
      server = await startWebServer(
        serverOptions(dataDir, issueRepository, projectRepository),
      );
      expect(await waitForState(server, actionId, 'completed')).toMatchObject({
        body: { statusCode: 200 },
      });
      expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        storyIssue.url,
        'completed',
      );
      expect(issueRepository.clearProjectField).toHaveBeenCalledTimes(1);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        savedProject,
        'story-field',
        savedTask,
      );
      expect(journal.get(actionId)).toBeNull();
    } finally {
      cleanupRelease.resolve();
    }
  });
  it('does not reorder again when a writing story list already matches the saved order', async () => {
    const actionId = 'story-order';
    const first = {
      id: 'story-first',
      name: 'First story',
      color: 'BLUE',
      description: 'First description',
    } satisfies NonNullable<Project['story']>['stories'][number];
    const second = {
      id: 'story-second',
      name: 'Second story',
      color: 'GREEN',
      description: 'Second description',
    } satisfies NonNullable<Project['story']>['stories'][number];
    const third = {
      id: 'story-third',
      name: 'Third story',
      color: 'RED',
      description: 'Third description',
    } satisfies NonNullable<Project['story']>['stories'][number];
    const storyField = {
      name: 'Story',
      fieldId: 'story-field',
      databaseId: 1,
      workflowManagementStory: { id: 'workflow', name: 'Workflow' },
    };
    const savedProject = project({
      story: { ...storyField, stories: [first, second, third] },
    });
    const savedOrder = [second, first, third];
    const liveProject = project({
      story: { ...storyField, stories: savedOrder },
    });
    journal.accept({
      actionId,
      requestPath: '/api/reorderstory',
      body: {
        pjcode: 'acme',
        storyOptionId: first.id,
        direction: 'down',
        actionId,
        acceptsInProgress: true,
      },
      acceptedAtMs: 1000,
    });
    journal.saveStep(actionId, {
      key: 'updateStoryList#0',
      phase: 'writing',
      args: [savedProject, savedOrder],
      result: null,
    });
    projectRepository.getProject.mockResolvedValue(liveProject);
    server = await startWebServer({
      ...serverOptions(dataDir, issueRepository, projectRepository),
      resolveProject: async (pjcode: string) => ({
        pjcode,
        project: liveProject,
      }),
    });
    expect(await waitForState(server, actionId, 'completed')).toMatchObject({
      body: { statusCode: 200 },
    });
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
    expect(journal.get(actionId)).toBeNull();
  });
  it('deletes only the saved comment ids and preserves comments posted after acceptance', async () => {
    const actionId = 'delete-saved-comments';
    const savedIds = [11, 12];
    journal.accept({
      actionId,
      requestPath: '/api/deleteallcomments',
      body: { issueUrl, actionId, acceptsInProgress: true },
      acceptedAtMs: 1000,
    });
    journal.saveStep(actionId, {
      key: 'deleteAllCommentsByUrl#0',
      phase: 'writing',
      args: [issueUrl, savedIds],
      result: null,
    });
    let comments = [
      {
        ...posted,
        id: 11,
        body: 'Old first comment',
        createdAt: new Date(500),
      },
      {
        ...posted,
        id: 12,
        body: 'Old second comment',
        createdAt: new Date(600),
      },
      { ...posted, id: 13, body: 'New comment', createdAt: new Date(2000) },
    ];
    issueRepository.getIssueOrPullRequestComments.mockImplementation(
      async () => comments,
    );
    issueRepository.deleteAllCommentsByUrl.mockImplementation(
      async (_url, ids) => {
        comments =
          ids === undefined
            ? []
            : comments.filter((comment) => !ids.includes(comment.id));
      },
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    expect(await waitForState(server, actionId, 'completed')).toMatchObject({
      body: { statusCode: 200 },
    });
    expect(issueRepository.deleteAllCommentsByUrl).toHaveBeenCalledTimes(1);
    expect(issueRepository.deleteAllCommentsByUrl).toHaveBeenCalledWith(
      issueUrl,
      savedIds,
    );
    expect(comments.map((comment) => comment.id)).toEqual([13]);
    expect(journal.get(actionId)).toBeNull();
  });
  it('computes an unstarted one-hour snooze from acceptance instead of recovery time', async () => {
    const actionId = 'snooze-accepted-time';
    const acceptedAtMs = Date.parse('2026-01-01T08:15:00.000Z');
    const now = jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-01-02T17:45:00.000Z'));
    const savedProject = project({
      nextActionHour: {
        name: 'Next action hour',
        fieldId: 'hour-field',
        options: [],
      },
    });
    journal.accept({
      actionId,
      requestPath: '/api/triage',
      body: {
        pjcode: 'acme',
        issueUrl,
        projectItemId: 'item-1',
        action: 'snooze_1hour',
        actionId,
        acceptsInProgress: true,
      },
      acceptedAtMs,
    });
    projectRepository.getProject.mockResolvedValue(savedProject);
    try {
      server = await startWebServer({
        ...serverOptions(dataDir, issueRepository, projectRepository),
        resolveProject: async (pjcode: string) => ({
          pjcode,
          project: savedProject,
        }),
      });
      expect(await waitForState(server, actionId, 'completed')).toMatchObject({
        body: { statusCode: 200 },
      });
      expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
      expect(issueRepository.updateNextActionHour.mock.calls[0]).toEqual([
        savedProject,
        expect.objectContaining({ url: issueUrl, itemId: 'item-1' }),
        9,
      ]);
      expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
      expect(journal.get(actionId)).toBeNull();
    } finally {
      now.mockRestore();
    }
  });
});
