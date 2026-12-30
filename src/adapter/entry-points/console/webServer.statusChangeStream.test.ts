import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { writeConsoleLists } from '../handlers/consoleListsWriter';
import { startWebServer, stopWebServer } from './webServer';

const project = (): Project => ({
  id: 'project-id',
  url: 'https://github.com/orgs/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'todo', name: 'Todo by human', color: 'GRAY', description: '' },
      { id: 'owner', name: 'Awaiting Owner', color: 'RED', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});
const issue = (status: string): Issue => ({
  nameWithOwner: 'acme/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/acme/repo/issues/1',
  assignees: ['alice'],
  labels: [],
  org: 'acme',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  commentCount: 0,
  lastCommentId: null,
  lastCommentUpdatedAt: null,
  lastCommentBodies: [],
});
const request = (
  server: http.Server,
  method: string,
  requestPath: string,
  body?: unknown,
) =>
  new Promise<string>((resolve, reject) => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('not listening');
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: requestPath,
        method,
        headers: {
          'x-pv-token': 'auth',
          ...(payload === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve(Buffer.concat(chunks).toString('utf8')),
        );
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
const revision = (body: string): number => {
  const parsed: unknown = JSON.parse(body);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('revision' in parsed) ||
    typeof parsed.revision !== 'number'
  )
    throw new Error(`response has no numeric revision: ${body}`);
  return parsed.revision;
};

test('publishes status changes to an open stream and replays them for an offline client', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'console-status-stream-'));
  const dataDir = path.join(root, 'data');
  const cacheDir = path.join(root, 'cache');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, 'acme.config.yaml'),
    'manager: alice\n',
  );
  const cachedProject = project();
  const oldIssue = issue('Todo by human');
  const cache = new ProjectIssuesCacheRepository(
    new LocalStorageCacheRepository(new LocalStorageRepository(), cacheDir),
  );
  await cache.withLock(cachedProject.id, (session) =>
    session.write({
      lastFetchedAt: new Date(0).toISOString(),
      lastFullFetchAt: new Date(0).toISOString(),
      project: cachedProject,
      issues: [oldIssue],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    }),
  );
  writeConsoleLists({
    consoleDataOutputDir: dataDir,
    pjcode: 'acme',
    assigneeLogin: 'alice',
    project: cachedProject,
    issues: [oldIssue],
    generatedAt: new Date(0).toISOString(),
  });
  const issueRepository = mock<IssueRepository>();
  issueRepository.readCachedIssues.mockImplementation(() =>
    cache.read(cachedProject.id),
  );
  issueRepository.getIssueByUrl.mockResolvedValue(issue('Awaiting Owner'));
  const projectRepository = mock<ProjectRepository>();
  projectRepository.getProject.mockRejectedValue(
    new Error('must not fetch project'),
  );
  const server = await startWebServer({
    accessToken: 'auth',
    port: 0,
    uiDistDir: process.cwd(),
    consoleDataOutputDir: dataDir,
    dashboardProjectConfigDirectory: configDir,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: ['acme'],
    isPjcodeConfigured: (pjcode) => pjcode === 'acme',
    resolveProject: async () => ({ pjcode: 'acme', project: cachedProject }),
    resolveIssueRepository: () => issueRepository,
    resolveProjectRepository: () => projectRepository,
    projectIssuesCacheRepositoryResolver: () => cache,
  });
  let streamRequest: http.ClientRequest | undefined;
  let streamTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const initial = await request(server, 'GET', '/projects/acme/lists');
    const initialRevision = revision(initial);
    const streamPromise = new Promise<string>((resolve, reject) => {
      const address = server.address();
      if (address === null || typeof address === 'string')
        throw new Error('not listening');
      streamRequest = http.request(
        {
          host: '127.0.0.1',
          port: address.port,
          path: `/projects/acme/lists/stream?since=${initialRevision}`,
          headers: { 'x-pv-token': 'auth' },
        },
        (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            body += chunk;
            if (
              body.split('\n\n').some((frame) => frame.includes('event: patch'))
            )
              resolve(body);
          });
        },
      );
      streamRequest.on('error', (error) => {
        if (
          !(error instanceof Error) ||
          !('code' in error) ||
          error.code !== 'ECONNRESET'
        )
          reject(error);
      });
      streamRequest.end();
      streamTimer = setTimeout(
        () => reject(new Error('stream timeout')),
        5_000,
      );
    });
    await request(server, 'POST', '/api/statuschange', {
      urls: [oldIssue.url],
    });
    const streamBody = await streamPromise;
    expect(streamBody).toContain('event: patch');
    const event = streamBody.match(/id: (\d+)\nevent: patch\ndata: (.+)\n\n/);
    expect(event).not.toBeNull();
    expect(Number(event?.[1])).toBeGreaterThan(initialRevision);
    expect(event?.[2]).toContain('Awaiting Owner');
    const offline = await request(
      server,
      'GET',
      `/projects/acme/lists?since=${initialRevision}`,
    );
    expect(revision(offline)).toBe(Number(event?.[1]));
    expect(offline).toContain('Awaiting Owner');
  } finally {
    if (streamTimer !== undefined) clearTimeout(streamTimer);
    streamRequest?.destroy();
    if (server.listening) await stopWebServer(server);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
