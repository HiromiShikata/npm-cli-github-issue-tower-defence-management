import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { startWebServer, stopWebServer } from './webServer';
import * as pressedOperations from './consolePressedOperationQueue';
import * as operationApi from './consoleOperationApi';

const token = 'test-token';
const project = (): Project => ({
  ...mock<Project>(),
  id: 'PVT_1',
  url: 'https://github.com/acme/projects/1',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
});

const request = (
  server: http.Server,
  route: string,
  body: unknown,
  predecessor?: string,
): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server is not listening');
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: `${route}?k=${token}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          ...(predecessor === undefined
            ? {}
            : { 'x-console-predecessor-action-id': predecessor }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(payload);
  });

const commentBody = {
  pjcode: 'acme',
  url: 'https://github.com/acme/repo/issues/1',
  body: 'Comment',
  actionId: 'a1',
  acceptsInProgress: true,
};
const triageBody = {
  pjcode: 'acme',
  action: 'close',
  issueUrl: 'https://github.com/acme/repo/issues/2',
  projectItemId: 'item-2',
};

describe('predecessor action HTTP header', () => {
  let dir: string;
  let server: http.Server;
  let pressedStatus: jest.Mock;
  const createRuntime = pressedOperations.createPressedOperationRuntime;
  let issues: ReturnType<typeof mock<IssueRepository>>;
  beforeEach(async () => {
    jest
      .spyOn(pressedOperations, 'createPressedOperationRuntime')
      .mockImplementation((...args) => {
        const runtime = createRuntime(...args);
        pressedStatus = jest.fn(runtime.status);
        return { ...runtime, status: pressedStatus };
      });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-predecessor-'));
    issues = mock<IssueRepository>();
    const projects = mock<ProjectRepository>();
    projects.getProject.mockResolvedValue(project());
    issues.getIssueOrPullRequestComments.mockResolvedValue([]);
    issues.getAuthenticatedUserLogin.mockResolvedValue('octocat');
    issues.getProjectItemById.mockResolvedValue({
      projectId: 'PVT_1',
      itemId: 'item-2',
      url: triageBody.issueUrl,
      isPr: false,
    });
    issues.getIssueByUrlForWritePreRead.mockResolvedValue({
      ...mock<Issue>(),
      url: triageBody.issueUrl,
      itemId: 'item-2',
      status: 'Todo',
      org: 'acme',
      repo: 'repo',
      number: 2,
      labels: [],
    });
    issues.closeIssueByUrl.mockResolvedValue(undefined);
    server = await startWebServer({
      accessToken: token,
      uiDistDir: path.join(dir, 'ui-dist'),
      consoleDataOutputDir: dir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: issues,
      resolveProjectRepository: () => projects,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project: project() } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      isRepositoryConfigured: (owner, repo) =>
        owner === 'acme' && repo === 'repo',
      port: 0,
    });
  });
  afterEach(async () => {
    await stopWebServer(server);
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('uses only the legacy action status handler for a plain action id', async () => {
    const legacy = jest.spyOn(operationApi, 'handleActionStatus');
    const response = await request(server, '/api/actionstatus', {
      actionId: 'never-pressed',
    });
    expect(legacy).toHaveBeenCalledWith(expect.anything(), {
      actionId: 'never-pressed',
    });
    const expected: unknown = await legacy.mock.results[0].value;
    if (
      typeof expected !== 'object' ||
      expected === null ||
      !('statusCode' in expected) ||
      !('body' in expected)
    ) {
      throw new Error('Invalid action status response');
    }
    expect(response.statusCode).toBe(expected.statusCode);
    expect(JSON.parse(response.body)).toEqual(expected.body);
    expect(pressedStatus).not.toHaveBeenCalled();
  });

  it('S6 holds the header-dependent close until the accepted comment succeeds', async () => {
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = new Promise<void>((resolve) => {
      started = resolve;
    });
    issues.createCommentByUrl.mockImplementation(async () => {
      started();
      await gate;
      return {
        id: 1,
        author: 'octocat',
        body: 'Comment',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      };
    });
    let close: Promise<{ statusCode: number; body: string }> | undefined;
    try {
      const accepted = await request(server, '/api/comment', commentBody);
      expect(accepted.statusCode).toBe(200);
      expect(JSON.parse(accepted.body)).toMatchObject({
        state: 'in_progress',
        actionId: 'a1',
      });
      await writing;
      close = request(server, '/api/triage', triageBody, 'a1');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(issues.closeIssueByUrl).not.toHaveBeenCalled();
      release();
      expect((await close).statusCode).toBe(200);
      for (
        let i = 0;
        i < 100 && issues.closeIssueByUrl.mock.calls.length === 0;
        i += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(issues.closeIssueByUrl).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await close;
    }
  });

  it('S7 rejects the header-dependent close when the accepted comment fails', async () => {
    let rejectWrite: (error: Error) => void = () => undefined;
    let started: () => void = () => undefined;
    const gate = new Promise<void>((_resolve, reject) => {
      rejectWrite = reject;
    });
    const writing = new Promise<void>((resolve) => {
      started = resolve;
    });
    issues.createCommentByUrl.mockImplementation(async () => {
      started();
      await gate;
      throw new Error('unreachable');
    });
    try {
      const accepted = await request(server, '/api/comment', commentBody);
      expect(accepted.statusCode).toBe(200);
      expect(JSON.parse(accepted.body)).toMatchObject({
        state: 'in_progress',
        actionId: 'a1',
      });
      await writing;
      rejectWrite(new Error('comment failed'));
      for (let i = 0; i < 100; i += 1) {
        const status = await request(server, '/api/actionstatus', {
          actionId: 'a1',
        });
        const parseStatus: (body: string) => { state: string } = JSON.parse;
        const parsedStatus = parseStatus(status.body);
        if (parsedStatus.state === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const response = await request(server, '/api/triage', triageBody, 'a1');
      expect(issues.closeIssueByUrl).not.toHaveBeenCalled();
      expect(response.statusCode < 200 || response.statusCode >= 300).toBe(
        true,
      );
    } finally {
      rejectWrite(new Error('comment failed'));
    }
  });
});
