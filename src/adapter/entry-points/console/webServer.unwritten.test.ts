import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectItemReference } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { GraphqlRateLimitError } from '../../repositories/issue/GraphqlProjectItemRepository';
import { createWebServer, stopWebServer } from './webServer';

const request = (
  server: http.Server,
  method: string,
  requestPath: string,
  body?: unknown,
): Promise<{ statusCode: number; body: unknown }> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const client = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: requestPath,
        method,
        headers:
          payload === null
            ? { 'x-pv-token': 'access-token' }
            : {
                'x-pv-token': 'access-token',
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          }),
        );
      },
    );
    client.on('error', reject);
    client.end(payload ?? undefined);
  });
};

describe('webServer unwritten operations endpoint', () => {
  let dataDir: string;
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;
  let limited: boolean;
  let successfulWrites: number;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-unwritten-'));
    issueRepository = mock<IssueRepository>();
    limited = true;
    successfulWrites = 0;
    issueRepository.createCommentByUrl.mockImplementation(async () => {
      if (limited)
        throw new GitHubRateLimitError(
          'exhausted',
          new Date(Date.now() + 300).toISOString(),
        );
      successfulWrites += 1;
      return mock();
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps a rate-limited comment unwritten until it is written once', async () => {
    const server = createWebServer({
      accessToken: 'access-token',
      uiDistDir: path.join(dataDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveIssueRepository: () => issueRepository,
      isRepositoryConfigured: () => true,
      isPjcodeConfigured: () => true,
      pressedOperationResendIntervalMs: 100,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const acceptedAt = Date.now();
      const pressed = await request(server, 'POST', '/api/comment', {
        pjcode: 'example',
        url: 'https://github.com/example/repository/issues/42',
        body: 'comment',
      });
      expect(Date.now() - acceptedAt).toBeLessThan(2000);
      expect(pressed.body).toEqual({ ok: true, queued: true });
      expect((await request(server, 'GET', '/api/unwritten')).body).toEqual({
        operations: [],
      });

      const afterMinute = jest
        .spyOn(Date, 'now')
        .mockReturnValue(acceptedAt + 61000);
      const listed = await request(server, 'GET', '/api/unwritten');
      expect(listed.body).toEqual({
        operations: [
          {
            id: expect.any(String),
            issueUrl: 'https://github.com/example/repository/issues/42',
            acceptedAt: expect.any(String),
          },
        ],
      });

      limited = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (successfulWrites === 1) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
      expect(successfulWrites).toBe(1);
      expect((await request(server, 'GET', '/api/unwritten')).body).toEqual({
        operations: [],
      });
      afterMinute.mockRestore();
    } finally {
      await stopWebServer(server);
    }
  });

  it('keeps a triage press unwritten when its project pre-read is GraphQL rate-limited', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/42';
    const project = mock<Project>();
    project.id = 'PVT_1';
    issueRepository.getProjectItemById.mockImplementation(async () => {
      if (limited)
        throw new GraphqlRateLimitError(
          'exhausted',
          new Date(Date.now() + 300).toISOString(),
        );
      const item: ProjectItemReference = {
        itemId: 'PVTI_42',
        projectId: project.id,
        url: issueUrl,
        isPr: false,
      };
      return item;
    });
    issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    const server = createWebServer({
      accessToken: 'access-token',
      uiDistDir: path.join(dataDir, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => ({ pjcode: 'example', project }),
      isRepositoryConfigured: () => true,
      isPjcodeConfigured: () => true,
      pressedOperationResendIntervalMs: 100,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const acceptedAt = Date.now();
      const pressed = await request(server, 'POST', '/api/triage', {
        pjcode: 'example',
        action: 'close',
        actionId: 'triage-unwritten-1',
        issueUrl,
        projectItemId: 'PVTI_42',
      });
      expect(pressed.body).toEqual({ ok: true, queued: true });
      jest.spyOn(Date, 'now').mockReturnValue(acceptedAt + 61000);
      expect((await request(server, 'GET', '/api/unwritten')).body).toEqual({
        operations: [expect.objectContaining({ issueUrl })],
      });
      limited = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (issueRepository.closeIssueByUrl.mock.calls.length === 1) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
    } finally {
      jest.restoreAllMocks();
      await stopWebServer(server);
    }
  });
});
