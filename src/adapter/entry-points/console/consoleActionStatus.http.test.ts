import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';

const token = 'console-action-status-test-token';
const actionId = 'status-action-1';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseJsonRecord = (raw: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error('expected a JSON object');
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
    throw new Error('server is not listening on a TCP port');
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const httpRequest = http.request(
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
            resolve({
              statusCode: response.statusCode ?? 0,
              body: parseJsonRecord(Buffer.concat(chunks).toString('utf8')),
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      },
    );
    httpRequest.on('error', reject);
    httpRequest.end(payload);
  });
};

const serverOptions = (
  dataDir: string,
  issueRepository: ReturnType<typeof mock<IssueRepository>>,
) => ({
  accessToken: token,
  repositoryNameWithOwner: 'test-owner/test-repo',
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
  port: 0,
});

describe('console action status endpoint', () => {
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-action-status-'));
    issueRepository = mock<IssueRepository>();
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
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it.each([
    { name: 'missing actionId', body: {} },
    { name: 'non-string actionId', body: { actionId: 42 } },
    { name: 'empty actionId', body: { actionId: '' } },
  ])('returns HTTP 400 for $name', async ({ body }) => {
    const server = await startWebServer(
      serverOptions(dataDir, issueRepository),
    );
    try {
      const result = await request(server, '/api/actionstatus', body);
      expect(result).toEqual({ statusCode: 400, body: { ok: false } });
    } finally {
      await stopWebServer(server);
    }
  });

  it('returns in_progress promptly while triage is still running and completed afterward without repeating the write', async () => {
    const server = await startWebServer(
      serverOptions(dataDir, issueRepository),
    );
    let releaseWrite: () => void = () => undefined;
    const writePending = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    issueRepository.closeIssueByUrl.mockImplementation(
      async () => writePending,
    );
    const triage = request(server, '/api/triage', {
      pjcode: 'acme',
      action: 'close',
      actionId,
      issueUrl: 'https://github.com/acme/repo/issues/1',
      projectItemId: 'item-1',
    });
    try {
      let status: Awaited<ReturnType<typeof request>> | undefined;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await Promise.race([
          request(server, '/api/actionstatus', { actionId }),
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error('status request waited for triage')),
              1000,
            ),
          ),
        ]);
        if (result.body.state === 'in_progress') {
          status = result;
          break;
        }
        if (attempt < 199)
          await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
      if (status === undefined)
        throw new Error('triage never registered as in progress');
      expect(status).toEqual({
        statusCode: 200,
        body: { ok: true, state: 'in_progress' },
      });
      const writesBeforeStatus =
        issueRepository.closeIssueByUrl.mock.calls.length;
      releaseWrite();
      await expect(triage).resolves.toMatchObject({ statusCode: 200 });
      const completedTriage = await triage;
      await expect(
        request(server, '/api/actionstatus', { actionId }),
      ).resolves.toEqual({
        statusCode: 200,
        body: {
          ok: true,
          state: 'completed',
          statusCode: 200,
          result: completedTriage.body,
        },
      });
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(
        writesBeforeStatus,
      );
    } finally {
      releaseWrite();
      await triage.catch(() => undefined);
      await stopWebServer(server);
    }
  });

  it('returns unknown for an action id never seen by triage', async () => {
    const server = await startWebServer(
      serverOptions(dataDir, issueRepository),
    );
    try {
      await expect(
        request(server, '/api/actionstatus', { actionId: 'never-seen' }),
      ).resolves.toEqual({
        statusCode: 200,
        body: { ok: true, state: 'unknown' },
      });
    } finally {
      await stopWebServer(server);
    }
  });

  it('keeps an accepted queued operation in progress and does not execute a resend', async () => {
    let releaseWrite: (() => void) | undefined;
    issueRepository.closeIssueByUrl.mockImplementation(
      async () =>
        new Promise<void>((resolve) => {
          releaseWrite = resolve;
        }),
    );
    const server = await startWebServer(
      serverOptions(dataDir, issueRepository),
    );
    try {
      const body = {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/acme/repo/issues/1',
        projectItemId: 'item-1',
        actionId: 'pending-resend',
        acceptsInProgress: true,
      };
      await expect(request(server, '/api/triage', body)).resolves.toMatchObject(
        {
          statusCode: 200,
          body: { ok: true, state: 'in_progress', actionId: body.actionId },
        },
      );
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (issueRepository.closeIssueByUrl.mock.calls.length > 0) break;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await expect(request(server, '/api/triage', body)).resolves.toEqual({
        statusCode: 200,
        body: { ok: true, state: 'in_progress', actionId: body.actionId },
      });
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      releaseWrite?.();
    } finally {
      releaseWrite?.();
      await stopWebServer(server);
    }
  });
});
