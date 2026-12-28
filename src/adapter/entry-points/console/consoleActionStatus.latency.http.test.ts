import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';

const token = 'console-action-status-latency-test-token';

const project = (): Project => ({
  ...mock<Project>(),
  id: 'PVT_1',
  url: 'https://github.com/acme/projects/1',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [{ id: 'status-todo', name: 'Todo', color: 'BLUE', description: '' }],
  },
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories: [{ id: 'story-one', name: 'Story one', color: 'BLUE', description: '' }],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
});

const request = (server: http.Server, requestPath: string, body: unknown): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> => {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server is not listening');
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const clientRequest = http.request({
      host: '127.0.0.1',
      port: address.port,
      path: `${requestPath}?k=${token}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, (response) => {
      const chunks: Uint8Array[] = [];
      response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
      response.on('end', () => resolve({
        statusCode: response.statusCode ?? 0,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      }));
    });
    clientRequest.on('error', reject);
    clientRequest.setTimeout(2200, () => clientRequest.destroy(new Error('request timed out')));
    clientRequest.end(payload);
  });
};

const options = (dataDir: string, issueRepository: ReturnType<typeof mock<IssueRepository>>) => ({
  accessToken: token,
  uiDistDir: path.join(dataDir, 'ui-dist'),
  consoleDataOutputDir: dataDir,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  issueRepository,
  resolveProject: async (pjcode: string) => pjcode === 'acme' ? { pjcode, project: project() } : null,
  isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
  port: 0,
});

describe('console action status latency HTTP contract', () => {
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-action-latency-'));
    issueRepository = mock<IssueRepository>();
    issueRepository.get.mockResolvedValue({ ...mock<Issue>(), url: 'https://github.com/acme/repo/issues/1', itemId: 'item-1' });
    issueRepository.getAllIssues.mockResolvedValue({ issues: [], project: project(), cacheUsed: false });
    issueRepository.getProjectItemById.mockResolvedValue({ itemId: 'item-1', issueUrl: 'https://github.com/acme/repo/issues/1' } as never);
  });

  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it.each([
    { route: '/api/triage', actionId: 'triage-prompt', body: { pjcode: 'acme', action: 'close', issueUrl: 'https://github.com/acme/repo/issues/1', projectItemId: 'item-1' }, method: 'closeIssueByUrl' as const },
    { route: '/api/createissue', actionId: 'create-prompt', body: { pjcode: 'acme', title: 'New issue', storyName: '', nameWithOwner: 'acme/repo' }, method: 'createNewIssue' as const },
  ])('responds in_progress within two seconds for $route while the GitHub write is pending', async ({ route, actionId, body, method }) => {
    let releaseWrite: () => void = () => undefined;
    const pendingWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    issueRepository[method].mockImplementation(async () => pendingWrite as never);
    const server = await startWebServer(options(dataDir, issueRepository));
    try {
      const startedAt = Date.now();
      const result = await Promise.race([
        request(server, route, { ...body, actionId }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2100)),
      ]);
      expect(result).not.toBeNull();
      if (result !== null) {
        expect(Date.now() - startedAt).toBeLessThanOrEqual(2000);
        expect(result).toEqual({ statusCode: 200, body: { ok: true, state: 'in_progress', actionId } });
      }
    } finally {
      releaseWrite();
      await stopWebServer(server);
    }
  });

  it('records a rejected background write as failed action status with its error message', async () => {
    issueRepository.closeIssueByUrl.mockRejectedValue(new Error('GitHub write rejected'));
    const server = await startWebServer(options(dataDir, issueRepository));
    try {
      const actionId = 'triage-failed';
      await request(server, '/api/triage', { pjcode: 'acme', action: 'close', issueUrl: 'https://github.com/acme/repo/issues/1', projectItemId: 'item-1', actionId });
      await expect(request(server, '/api/actionstatus', { actionId })).resolves.toEqual({
        statusCode: 200,
        body: { ok: true, state: 'failed', error: 'GitHub write rejected' },
      });
    } finally {
      await stopWebServer(server);
    }
  });
});
