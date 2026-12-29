import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type {
  IssueComment,
  IssueRepository,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseRecord = (text: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`Response is not an object: ${text}`);
  return value;
};

const token = 'console-after-action-test-token';
const issueUrl = 'https://github.com/acme/repository/issues/1';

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
    ],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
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
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: parseRecord(Buffer.concat(chunks).toString('utf8')),
          }),
        );
      },
    );
    client.on('error', reject);
    client.end(payload);
  });
};

const serverOptions = (
  dataDir: string,
  issueRepository: ReturnType<typeof mock<IssueRepository>>,
) => ({
  accessToken: token,
  uiDistDir: path.join(dataDir, 'ui-dist'),
  consoleDataOutputDir: dataDir,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  issueRepository,
  resolveProject: async (pjcode: string) =>
    pjcode === 'acme' ? { pjcode, project: project() } : null,
  isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
  isRepositoryConfigured: () => true,
  port: 0,
});

describe('console operation dependencies', () => {
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-after-action-'));
    issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({
      ...mock<Issue>(),
      url: issueUrl,
      itemId: 'item-1',
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [{ ...mock<Issue>(), url: issueUrl, itemId: 'item-1' }],
      project: project(),
      cacheUsed: false,
    });
  });

  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const waitForCall = async (operation: jest.Mock): Promise<void> => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (operation.mock.calls.length > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('operation was not called');
  };

  const actionStatusUntilTerminal = async (
    server: http.Server,
    actionId: string,
  ): Promise<Record<string, unknown>> => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const status = await request(server, '/api/actionstatus', { actionId });
      if (status.body.state === 'failed' || status.body.state === 'completed') {
        return status.body;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`action ${actionId} did not reach a terminal state`);
  };

  it('fails a dependent operation without performing its write when the prior action fails after acceptance', async () => {
    let rejectComment: (cause: Error) => void = () => undefined;
    const commentPending = new Promise<never>((_resolve, reject) => {
      rejectComment = reject;
    });
    issueRepository.createCommentByUrl.mockReturnValue(commentPending);
    const server = await startWebServer(
      serverOptions(dataDir, issueRepository),
    );
    try {
      const firstRequest = request(server, '/api/comment', {
        pjcode: 'acme',
        url: issueUrl,
        body: 'hello',
        actionId: 'first-action',
        acceptsInProgress: true,
      });
      await waitForCall(issueRepository.createCommentByUrl);
      const dependentRequest = request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl,
        projectItemId: 'item-1',
        actionId: 'second-action',
        afterActionId: 'first-action',
        acceptsInProgress: true,
      });
      const first = await firstRequest;
      expect(first.body.state).toBe('in_progress');
      rejectComment(new Error('comment failed'));
      const firstStatus = await actionStatusUntilTerminal(
        server,
        'first-action',
      );
      expect(firstStatus).toMatchObject({ state: 'failed' });
      const dependent = await dependentRequest;
      if (dependent.statusCode === 409) {
        expect(dependent.body).toMatchObject({
          state: 'failed',
          statusCode: 409,
          error: 'The preceding action failed.',
        });
      } else {
        expect(dependent).toMatchObject({
          statusCode: 200,
          body: { state: 'in_progress' },
        });
        const dependentStatus = await actionStatusUntilTerminal(
          server,
          'second-action',
        );
        expect(dependentStatus).toMatchObject({
          state: 'failed',
          statusCode: 409,
          error: 'The preceding action failed.',
        });
      }
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    } finally {
      await stopWebServer(server);
    }
  });

  it('performs the dependent write after the prior action succeeds', async () => {
    let resolveComment: (comment: IssueComment) => void = () => undefined;
    const commentPending = new Promise<IssueComment>((resolve) => {
      resolveComment = resolve;
    });
    issueRepository.createCommentByUrl.mockReturnValue(commentPending);
    const server = await startWebServer(
      serverOptions(dataDir, issueRepository),
    );
    try {
      const firstRequest = request(server, '/api/comment', {
        pjcode: 'acme',
        url: issueUrl,
        body: 'hello',
        actionId: 'first-action',
        acceptsInProgress: true,
      });
      await waitForCall(issueRepository.createCommentByUrl);
      const dependentRequest = request(server, '/api/triage', {
        pjcode: 'acme',
        action: 'close',
        issueUrl,
        projectItemId: 'item-1',
        actionId: 'second-action',
        afterActionId: 'first-action',
        acceptsInProgress: true,
      });
      resolveComment({
        id: 1,
        author: 'test-user',
        body: 'hello',
        createdAt: new Date(),
      });
      const first = await firstRequest;
      const dependent = await dependentRequest;
      expect(first.body.state).toBe('in_progress');
      expect(dependent).toMatchObject({ statusCode: 200, body: { ok: true } });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(
        issueRepository.createCommentByUrl.mock.invocationCallOrder[0],
      ).toBeLessThan(
        issueRepository.closeIssueByUrl.mock.invocationCallOrder[0],
      );
    } finally {
      await stopWebServer(server);
    }
  });
});
