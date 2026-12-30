import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { drainWebServer, startWebServer, stopWebServer } from './webServer';

const token = 'console-stop-drain-test-token';
const issueUrl = 'https://github.com/acme/repo/issues/1';

const record = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('expected a JSON object');
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) result[key] = entry;
  return result;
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
    stories: [],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
});

const serverOptions = (
  dataDir: string,
  issueRepository: ReturnType<typeof mock<IssueRepository>>,
  projectRepository: ReturnType<typeof mock<ProjectRepository>>,
) => ({
  accessToken: token,
  uiDistDir: path.join(dataDir, 'ui-dist'),
  consoleDataOutputDir: dataDir,
  consoleActionStoreDir: dataDir,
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

const postedComment = {
  id: 1,
  author: 'octocat',
  body: 'A pending comment',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

const request = (
  server: http.Server,
  actionId: string,
  acceptsInProgress: boolean,
  agent?: http.Agent,
): Promise<{ statusCode: number; body: Record<string, unknown> }> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  const body = JSON.stringify({
    pjcode: 'acme',
    url: issueUrl,
    body: 'A pending comment',
    actionId,
    acceptsInProgress,
  });
  return new Promise((resolve, reject) => {
    const clientRequest = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: `/api/comment?k=${token}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Connection: agent === undefined ? 'close' : 'keep-alive',
        },
        agent,
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () => {
          const parsed = record(
            JSON.parse(Buffer.concat(chunks).toString('utf8')),
          );

          resolve({
            statusCode: response.statusCode ?? 0,
            body: parsed,
          });
        });
      },
    );
    clientRequest.on('error', reject);
    clientRequest.end(body);
  });
};

const actionStatus = (
  server: http.Server,
  actionId: string,
): Promise<{ statusCode: number; body: Record<string, unknown> }> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  return new Promise((resolve, reject) => {
    const clientRequest = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: `/api/actionstatus?k=${token}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: record(JSON.parse(Buffer.concat(chunks).toString('utf8'))),
          }),
        );
      },
    );
    clientRequest.on('error', reject);
    clientRequest.end(JSON.stringify({ actionId }));
  });
};

const waitForCreateCommentCalls = async (
  issueRepository: ReturnType<typeof mock<IssueRepository>>,
  expectedCalls: number,
): Promise<void> => {
  while (issueRepository.createCommentByUrl.mock.calls.length < expectedCalls)
    await new Promise<void>((resolve) => setImmediate(resolve));
};

const waitForActionResult = async (server: http.Server, actionId: string) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await actionStatus(server, actionId);
    if (result.body.state === 'completed' || result.body.state === 'failed')
      return result;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`action ${actionId} did not finish`);
};

describe('console server stop drain HTTP contract', () => {
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;
  let projectRepository: ReturnType<typeof mock<ProjectRepository>>;
  let server: http.Server;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-stop-drain-'));
    issueRepository = mock<IssueRepository>();
    projectRepository = mock<ProjectRepository>();
    issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
      ...mock<Issue>(),
      url: issueUrl,
      itemId: 'item-1',
      status: 'Todo',
      org: 'acme',
      repo: 'repo',
      number: 1,
      labels: [],
    });
    projectRepository.getProject.mockResolvedValue(project());
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
  });

  afterEach(async () => {
    if (server !== undefined) await stopWebServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('persists the accepted body before responding and deletes it after completion', async () => {
    let releaseWrite: () => void = () => undefined;
    issueRepository.createCommentByUrl.mockImplementation(async () =>
      new Promise<void>((resolve) => {
        releaseWrite = resolve;
      }).then(() => postedComment),
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    expect(await request(server, 'persisted-action', true)).toMatchObject({
      body: { state: 'in_progress' },
    });
    await waitForCreateCommentCalls(issueRepository, 1);
    const journalDirectory = path.join(
      dataDir,
      '.console-accepted-operations',
      '0',
    );
    try {
      const files = fs
        .readdirSync(journalDirectory)
        .filter((file) => file.endsWith('.json'));
      expect(files).toHaveLength(1);
      expect(
        JSON.parse(
          fs.readFileSync(path.join(journalDirectory, files[0]), 'utf8'),
        ),
      ).toMatchObject({
        actionId: 'persisted-action',
        body: { body: 'A pending comment', url: issueUrl },
      });
    } finally {
      releaseWrite();
    }
    await drainWebServer(server, { timeoutMs: 500 });
    expect(
      fs.readdirSync(journalDirectory).filter((file) => file.endsWith('.json')),
    ).toHaveLength(0);
  });

  it('appends an operation marker as the last line of an accepted comment', async () => {
    issueRepository.createCommentByUrl.mockResolvedValue(postedComment);
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    expect(await request(server, 'marker-action', true)).toMatchObject({
      body: { state: 'in_progress' },
    });
    await waitForCreateCommentCalls(issueRepository, 1);
    expect(issueRepository.createCommentByUrl.mock.calls[0][1]).toMatch(
      /\n<!-- tdpm-operation: marker-action\/createCommentByUrl#0 -->$/,
    );
  });

  it('waits for an accepted write and saves its completed result', async () => {
    let releaseWrite: () => void = () => undefined;
    issueRepository.createCommentByUrl.mockImplementation(async () =>
      new Promise<void>((resolve) => {
        releaseWrite = resolve;
      }).then(() => postedComment),
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    const accepted = await request(server, 'drain-completed', true);
    expect(accepted.body).toEqual({
      ok: true,
      state: 'in_progress',
      actionId: 'drain-completed',
    });
    const draining = drainWebServer(server, { timeoutMs: 500 });
    await waitForCreateCommentCalls(issueRepository, 1);
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
    releaseWrite();
    await draining;
    expect(
      fs.existsSync(path.join(dataDir, '.console-action-results.json')),
    ).toBe(true);
    const restartedServer = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    try {
      expect(
        await actionStatus(restartedServer, 'drain-completed'),
      ).toMatchObject({
        statusCode: 200,
        body: { ok: true, state: 'completed', statusCode: 200 },
      });
    } finally {
      await stopWebServer(restartedServer);
    }
  });

  it('waits for a synchronous write already being executed', async () => {
    let releaseWrite: () => void = () => undefined;
    issueRepository.createCommentByUrl.mockImplementation(async () =>
      new Promise<void>((resolve) => {
        releaseWrite = resolve;
      }).then(() => postedComment),
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    const operation = request(server, 'drain-synchronous', false);
    await waitForCreateCommentCalls(issueRepository, 1);
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
    const draining = drainWebServer(server, { timeoutMs: 500 });
    releaseWrite();
    await expect(operation).resolves.toMatchObject({ statusCode: 200 });
    await draining;
  });

  it('does not execute a new connection after draining begins', async () => {
    const pending = new Promise<void>(() => undefined);
    issueRepository.createCommentByUrl.mockImplementation(async () =>
      pending.then(() => postedComment),
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    await request(server, 'drain-existing', true);
    await waitForCreateCommentCalls(issueRepository, 1);
    const draining = drainWebServer(server, { timeoutMs: 40 });
    await expect(
      request(server, 'drain-new-connection', true),
    ).rejects.toThrow();
    await draining;
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
  });

  it('destroys an already open keep-alive connection during drain', async () => {
    const pending = new Promise<void>(() => undefined);
    issueRepository.createCommentByUrl.mockImplementation(async () =>
      pending.then(() => postedComment),
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    const agent = new http.Agent({ keepAlive: true });
    try {
      await request(server, 'drain-keep-alive-existing', true, agent);
      await waitForCreateCommentCalls(issueRepository, 1);
      const draining = drainWebServer(server, { timeoutMs: 40 });
      await expect(
        request(server, 'drain-keep-alive-new', true, agent),
      ).rejects.toThrow();
      await draining;
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
    } finally {
      agent.destroy();
    }
  });

  it('resumes an unfinished accepted action after restart without a duplicate completed write', async () => {
    let writeCount = 0;
    issueRepository.createCommentByUrl.mockImplementation(async () => {
      writeCount += 1;
      if (writeCount === 1) return new Promise<never>(() => undefined);
      return postedComment;
    });
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    await request(server, 'drain-interrupted', true);
    await waitForCreateCommentCalls(issueRepository, 1);
    await drainWebServer(server, { timeoutMs: 40 });
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    await expect(
      waitForActionResult(server, 'drain-interrupted'),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { ok: true, state: 'completed', statusCode: 200 },
    });
    expect(writeCount).toBe(2);
  });

  it('resumes an operation queued behind an unfinished write after restart', async () => {
    let releaseWrite: () => void = () => undefined;
    issueRepository.createCommentByUrl.mockImplementation(async () =>
      new Promise<void>((resolve) => {
        releaseWrite = resolve;
      }).then(() => postedComment),
    );
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );

    await request(server, 'drain-queue-first', true);
    await waitForCreateCommentCalls(issueRepository, 1);
    await request(server, 'drain-queue-second', true);
    await drainWebServer(server, { timeoutMs: 40 });
    releaseWrite();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    await waitForCreateCommentCalls(issueRepository, 2);
    releaseWrite();
    await expect(
      waitForActionResult(server, 'drain-queue-second'),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { ok: true, state: 'completed', statusCode: 200 },
    });
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
  });

  it('does not re-execute a journaled action when it is resent after restart', async () => {
    let executionCount = 0;
    issueRepository.createCommentByUrl.mockImplementation(async () => {
      executionCount += 1;
      if (executionCount === 1) throw new Error('write failed');
      if (executionCount === 2) return new Promise<never>(() => undefined);
      return postedComment;
    });
    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );

    await expect(request(server, 'drain-reexecuted', false)).resolves.toEqual({
      statusCode: 200,
      body: { ok: false, error: 'write failed' },
    });
    await expect(
      waitForActionResult(server, 'drain-reexecuted'),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { state: 'failed', statusCode: 200 },
    });
    await request(server, 'drain-reexecuted', true);
    await waitForCreateCommentCalls(issueRepository, 2);
    await drainWebServer(server, { timeoutMs: 40 });

    server = await startWebServer(
      serverOptions(dataDir, issueRepository, projectRepository),
    );
    await expect(
      waitForActionResult(server, 'drain-reexecuted'),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { ok: true, state: 'completed', statusCode: 200 },
    });
    await expect(request(server, 'drain-reexecuted', true)).resolves.toEqual({
      statusCode: 200,
      body: {
        ok: true,
        comment: {
          id: 1,
          author: 'octocat',
          body: 'A pending comment',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);
  });
});
