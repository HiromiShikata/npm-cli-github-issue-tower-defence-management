import * as consoleListStreamHub from './consoleListStreamHub';
import * as http from 'node:http';
import * as fs from 'node:fs';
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
import { startWebServer, stopWebServer } from './webServer';

const testProject = (): Project => ({
  id: 'project-id',
  url: 'https://github.com/users/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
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

const testIssue = (
  url: string,
  itemId: string,
  status: string | null,
): Issue => ({
  nameWithOwner: 'acme/repo',
  number: Number(url.split('/').pop()),
  title: 'Issue',
  state: 'OPEN',
  status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url,
  assignees: ['alice'],
  labels: [],
  org: 'acme',
  repo: 'repo',
  body: '',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  commentCount: 3,
  lastCommentId: 9,
  lastCommentUpdatedAt: new Date(0),
  lastCommentBodies: ['cached comment'],
});

const request = (
  server: http.Server,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
) =>
  new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server is not listening');
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path,
        method,
        headers: {
          ...(payload === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              }),
          ...(token === undefined ? {} : { 'x-pv-token': token }),
        },
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });

describe('web server status change endpoint', () => {
  it('answers 202 and accepted count, 400 for malformed body, and the existing unauthorized status without a token', async () => {
    const server = await startWebServer({
      accessToken: 'auth-value',
      port: 0,
      uiDistDir: process.cwd(),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
    });
    try {
      await expect(
        request(
          server,
          'POST',
          '/api/statuschange',
          { urls: ['https://github.com/acme/repo/issues/1'] },
          'auth-value',
        ),
      ).resolves.toEqual({
        statusCode: 202,
        body: JSON.stringify({ accepted: 1 }),
      });
      expect(
        (await request(server, 'POST', '/api/statuschange', {}, 'auth-value'))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await request(
            server,
            'POST',
            '/api/statuschange',
            { urls: [] },
            'auth-value',
          )
        ).statusCode,
      ).toBe(400);
      expect(
        (await request(server, 'POST', '/api/statuschange', { urls: [] }))
          .statusCode,
      ).toBe(401);
    } finally {
      if (server.listening) await stopWebServer(server);
    }
  });

  it('accepts itemIds, reports the combined count, and dispatches them after the 202', async () => {
    const submit = jest.fn(async () => true);
    const submitItemIds = jest.fn(async () => true);
    const server = await startWebServer({
      accessToken: 'auth-value',
      port: 0,
      uiDistDir: process.cwd(),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
      statusChangeProcessor: { submit, submitItemIds },
    });
    try {
      await expect(
        request(
          server,
          'POST',
          '/api/statuschange',
          { itemIds: ['item-1', 'item-2'] },
          'auth-value',
        ),
      ).resolves.toEqual({
        statusCode: 202,
        body: JSON.stringify({ accepted: 2 }),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(submitItemIds).toHaveBeenCalledWith(['item-1', 'item-2'], 'api');
      expect(submit).not.toHaveBeenCalled();
      await expect(
        request(
          server,
          'POST',
          '/api/statuschange',
          { urls: ['url'], itemIds: ['id'] },
          'auth-value',
        ),
      ).resolves.toEqual({
        statusCode: 202,
        body: JSON.stringify({ accepted: 2 }),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(submit).toHaveBeenCalledWith(['url'], 'api');
      expect(submitItemIds).toHaveBeenCalledWith(['id'], 'api');
      expect(
        (
          await request(
            server,
            'POST',
            '/api/statuschange',
            { itemIds: [1] },
            'auth-value',
          )
        ).body,
      ).toBe(JSON.stringify({ error: 'invalid status change body' }));
      expect(
        (
          await request(
            server,
            'POST',
            '/api/statuschange',
            { itemIds: [1] },
            'auth-value',
          )
        ).statusCode,
      ).toBe(400);
    } finally {
      if (server.listening) await stopWebServer(server);
    }
  });

  it.each(['a recent lists request', 'an open list stream'])(
    'runs the status watch for %s and stops it with the server',
    async (pageSignal) => {
      const openStream = jest
        .spyOn(consoleListStreamHub, 'hasOpenListStream')
        .mockReturnValue(pageSignal === 'an open list stream');
      const root = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-status-watch-server-'),
      );
      const dataDir = path.join(root, 'data');
      const cacheDir = path.join(root, 'cache');
      const configDir = path.join(root, 'config');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'acme.config.yaml'),
        'manager: alice\n',
      );
      const cachedProject = testProject();
      const cache = new ProjectIssuesCacheRepository(
        new LocalStorageCacheRepository(new LocalStorageRepository(), cacheDir),
      );
      await cache.withLock(cachedProject.id, async (session) =>
        session.write({
          lastFetchedAt: new Date(0).toISOString(),
          lastFullFetchAt: new Date(0).toISOString(),
          project: cachedProject,
          issues: [],
          storyIssueUrlByOptionName: {},
          storyOptions: [],
          itemUpdatedAtByItemId: {},
        }),
      );
      const projectRepository = mock<ProjectRepository>();
      projectRepository.getProject.mockRejectedValue(
        new Error('getProject must not be called'),
      );
      const statusWatchFetch = jest.fn(async (input: string | URL | Request) =>
        (input instanceof Request ? input.url : input.toString()).includes(
          '/fields?',
        )
          ? new Response(
              JSON.stringify([
                { id: 12, node_id: 'status-field', name: 'Status' },
              ]),
            )
          : new Response(null, { status: 304 }),
      );
      const server = await startWebServer({
        accessToken: 'auth-value',
        port: 0,
        uiDistDir: process.cwd(),
        consoleDataOutputDir: dataDir,
        dashboardProjectConfigDirectory: configDir,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: ['acme'],
        isPjcodeConfigured: (pjcode) => pjcode === 'acme',
        resolveProject: async () => ({
          pjcode: 'acme',
          project: cachedProject,
        }),
        resolveProjectRepository: () => projectRepository,
        resolveGithubToken: () => 'token',
        projectIssuesCacheRepositoryResolver: () => cache,
        statusWatchFetch,
      });
      try {
        if (pageSignal === 'a recent lists request')
          await request(server, 'GET', '/projects/acme/lists');
        await new Promise((resolve) => setTimeout(resolve, 5_500));
        expect(statusWatchFetch).toHaveBeenCalledTimes(2);
        const url = statusWatchFetch.mock.calls[1]?.[0];
        expect(url).toEqual(
          expect.stringContaining('/users/acme/projectsV2/1/items'),
        );
        expect(url).toEqual(
          expect.stringContaining('q=status%3A%22Awaiting%20Owner%22'),
        );
        expect(url).toEqual(expect.stringContaining('fields=12'));
        expect(url).toEqual(expect.stringContaining('per_page=100'));
        if (server.listening) await stopWebServer(server);
        await new Promise((resolve) => setTimeout(resolve, 5_500));
        expect(statusWatchFetch).toHaveBeenCalledTimes(2);
      } finally {
        if (server.listening) await stopWebServer(server);
        openStream.mockRestore();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it('updates real cached lists without fetching the project, drops unconfigured URLs, and preserves comments after a failed read', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-status-change-'),
    );
    const dataDir = path.join(root, 'data');
    const cacheDir = path.join(root, 'cache');
    const configDir = path.join(root, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'manager: alice\n',
    );
    const cachedProject = testProject();
    const leavingUrl = 'https://github.com/acme/repo/issues/1';
    const enteringUrl = 'https://github.com/acme/repo/issues/2';
    const cachedIssue = testIssue(leavingUrl, 'item-1', 'Todo by human');
    const cache = new ProjectIssuesCacheRepository(
      new LocalStorageCacheRepository(new LocalStorageRepository(), cacheDir),
    );
    await cache.withLock(cachedProject.id, async (session) =>
      session.write({
        lastFetchedAt: new Date(0).toISOString(),
        lastFullFetchAt: new Date(0).toISOString(),
        project: cachedProject,
        issues: [cachedIssue],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      }),
    );
    const issueRepository = mock<IssueRepository>();
    issueRepository.readCachedIssues.mockImplementation((projectId) =>
      cache.read(projectId),
    );
    issueRepository.getIssueByUrl.mockImplementation(async (url) =>
      url === enteringUrl
        ? testIssue(enteringUrl, 'item-2', 'Awaiting Owner')
        : null,
    );
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockRejectedValue(
      new Error('getProject must not be called'),
    );
    const server = await startWebServer({
      accessToken: 'auth-value',
      port: 0,
      uiDistDir: process.cwd(),
      consoleDataOutputDir: dataDir,
      dashboardProjectConfigDirectory: configDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['acme'],
      dashboardProjectUrls: { acme: testProject().url },
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProject: async () => ({ pjcode: 'acme', project: cachedProject }),
      resolveIssueRepository: () => issueRepository,
      resolveProjectRepository: () => projectRepository,
      projectIssuesCacheRepositoryResolver: () => cache,
    });
    try {
      const before = fs.existsSync(
        path.join(dataDir, 'acme', 'todo-by-human', 'list.json'),
      )
        ? fs.readFileSync(
            path.join(dataDir, 'acme', 'todo-by-human', 'list.json'),
            'utf8',
          )
        : '';
      const response = await request(
        server,
        'POST',
        '/api/statuschange',
        {
          urls: [
            leavingUrl,
            enteringUrl,
            'https://github.com/unknown/repo/issues/3',
          ],
        },
        'auth-value',
      );
      expect(response.statusCode).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(projectRepository.getProject).not.toHaveBeenCalled();
      const readOptions = issueRepository.getIssueByUrl.mock.calls.find(
        ([url]) => url === enteringUrl,
      )?.[1];
      expect(readOptions).toEqual({
        bypassCache: true,
        projectId: 'project-id',
        onRequest: readOptions?.onRequest,
      });
      expect(typeof readOptions?.onRequest).toBe('function');
      expect(fs.existsSync(path.join(dataDir, 'acme'))).toBe(true);
      const after = fs.readFileSync(
        path.join(dataDir, 'acme', 'prs', 'list.json'),
        'utf8',
      );
      expect(after).toContain(enteringUrl);
      expect(after).toContain('"commentCount":3');
      expect(after).toContain('"lastCommentId":9');
      const cachedAfter = await cache.read(cachedProject.id);
      expect(
        cachedAfter?.issues.find((issue) => issue.url === enteringUrl)
          ?.lastCommentBodies,
      ).toEqual(['cached comment']);
      issueRepository.getIssueByUrl.mockRejectedValueOnce(
        new Error('read failed'),
      );
      await request(
        server,
        'POST',
        '/api/statuschange',
        { urls: [enteringUrl] },
        'auth-value',
      );
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(
        fs.readFileSync(path.join(dataDir, 'acme', 'prs', 'list.json'), 'utf8'),
      ).toBe(after);
      expect(before).not.toBe(after);
    } finally {
      if (server.listening) await stopWebServer(server);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses the default per-project cache resolver when the CLI supplies no cache option', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-status-change-default-cache-'),
    );
    const previousCacheHome = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = root;
    const dataDir = path.join(root, 'data');
    const configDir = path.join(root, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'manager: alice\n',
    );
    const cachedProject = testProject();
    cachedProject.status.statuses = [
      { id: 'todo', name: 'Todo by human', color: 'GRAY', description: '' },
    ];
    const enteringUrl = 'https://github.com/acme/repo/issues/9';
    const cache = new ProjectIssuesCacheRepository(
      new LocalStorageCacheRepository(
        new LocalStorageRepository(),
        path.join(root, 'tdpm', 'cache', 'acme'),
      ),
    );
    await cache.withLock(cachedProject.id, async (session) =>
      session.write({
        lastFetchedAt: new Date(0).toISOString(),
        lastFullFetchAt: new Date(0).toISOString(),
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      }),
    );
    const issueRepository = mock<IssueRepository>();
    issueRepository.readCachedIssues.mockImplementation((projectId) =>
      cache.read(projectId),
    );
    issueRepository.getIssueByUrl.mockResolvedValue(
      testIssue(enteringUrl, 'item-9', 'Todo by human'),
    );
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockRejectedValue(
      new Error('getProject must not be called'),
    );
    const server = await startWebServer({
      accessToken: 'auth-value',
      port: 0,
      uiDistDir: process.cwd(),
      consoleDataOutputDir: dataDir,
      dashboardProjectConfigDirectory: configDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['acme'],
      dashboardProjectUrls: { acme: testProject().url },
      isPjcodeConfigured: () => true,
      resolveProject: async () => ({ pjcode: 'acme', project: cachedProject }),
      resolveIssueRepository: () => issueRepository,
      resolveProjectRepository: () => projectRepository,
    });
    try {
      expect(
        (
          await request(
            server,
            'POST',
            '/api/statuschange',
            { urls: [enteringUrl] },
            'auth-value',
          )
        ).statusCode,
      ).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(
        fs.readFileSync(
          path.join(dataDir, 'acme', 'todo-by-human', 'list.json'),
          'utf8',
        ),
      ).toContain(enteringUrl);
    } finally {
      if (server.listening) await stopWebServer(server);
      if (previousCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = previousCacheHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
