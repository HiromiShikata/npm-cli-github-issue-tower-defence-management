import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ProjectIssuesCacheRepository,
  type CachedProjectIssues,
} from '../../repositories/ProjectIssuesCacheRepository';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';
import { mock } from 'jest-mock-extended';
import { createWebServer } from './webServer';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { withInMemoryPendingPatches } from '../../repositories/projectIssuesCacheTestHelper';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { projectReadmeDiskCacheKey } from '../cli/projectConfig';

const request = (port: number, requestPath: string) =>
  new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: requestPath }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      })
      .on('error', reject);
  });

const project = {
  id: 'project-id',
  url: 'https://github.com/users/owner/projects/1',
  databaseId: 1,
  name: 'Example project',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
} satisfies Project;

describe('createWebServer V2 routing', () => {
  const projectNodeId = 'PVT_fixture_node_id_1';
  let previousXdgCacheHome: string | undefined;
  let temporaryXdgCacheHome: string;

  beforeEach(() => {
    previousXdgCacheHome = process.env.XDG_CACHE_HOME;
    temporaryXdgCacheHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-v2-webserver-cache-'),
    );
    process.env.XDG_CACHE_HOME = temporaryXdgCacheHome;
  });

  afterEach(() => {
    if (previousXdgCacheHome === undefined) {
      delete process.env.XDG_CACHE_HOME;
    } else {
      process.env.XDG_CACHE_HOME = previousXdgCacheHome;
    }
    fs.rmSync(temporaryXdgCacheHome, { recursive: true, force: true });
  });

  it('serves V1 and V2 UI while preserving the V1 project route', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const server = createWebServer({
      accessToken: 'test-token',
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      await expect(request(address.port, '/')).resolves.toMatchObject({
        statusCode: 200,
        body: 'v1-index',
      });
      await expect(request(address.port, '/v2/')).resolves.toMatchObject({
        statusCode: 200,
        body: 'v2-index',
      });
      await expect(
        request(address.port, '/v2/projects/abc/todo'),
      ).resolves.toMatchObject({ statusCode: 200, body: 'v2-index' });
      await expect(
        request(address.port, '/projects/abc/todo-by-human'),
      ).resolves.toMatchObject({ statusCode: 200, body: 'v1-index' });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('wires V2 operation POSTs through the project resolvers', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-operation-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const resolveProject = jest.fn().mockResolvedValue({
      pjcode: 'example',
      project,
    });
    const resolveProjectRepository = jest.fn().mockReturnValue({
      updateStoryList: jest.fn(),
      getProject: jest.fn(),
    });
    const server = createWebServer({
      accessToken: 'test-token',
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: fixtureDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      projectIssuesCacheRepository: { read: jest.fn().mockResolvedValue(null) },
      resolveProject,
      resolveProjectRepository,
      resolveUnqueuedIssueRepository: jest.fn(),
      resolveUnqueuedProjectRepository: resolveProjectRepository,
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    const body = JSON.stringify({
      operationId: 'operation-1',
      kind: 'Status',
      projectItemId: 'item-1',
      value: { kind: 'Status', statusName: 'Done', commentBody: null },
    });
    try {
      const response = await new Promise<{ statusCode: number; body: string }>(
        (resolve, reject) => {
          const clientRequest = http.request(
            {
              host: '127.0.0.1',
              port: address.port,
              path: '/v2/api/projects/example/operations',
              method: 'POST',
              headers: {
                'x-pv-token': 'test-token',
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(body)),
              },
            },
            (response) => {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.on('end', () =>
                resolve({
                  statusCode: response.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString('utf8'),
                }),
              );
            },
          );
          clientRequest.on('error', reject);
          clientRequest.end(body);
        },
      );
      expect(response).toEqual({
        statusCode: 501,
        body: '{"kind":"unsupportedKind","operationKind":"Status"}',
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('serves the V2 full snapshot from the project issues cache', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-cache-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const cachedProjectIssues: CachedProjectIssues = {
      lastFetchedAt: '2026-12-24T00:00:00.000Z',
      lastFullFetchAt: '2026-12-24T00:00:00.000Z',
      project: {
        id: projectNodeId,
        url: 'https://github.com/users/owner/projects/1',
        databaseId: 1,
        name: 'Cached project',
        status: { name: 'Status', fieldId: 'status-field', statuses: [] },
        nextActionDate: null,
        nextActionHour: null,
        story: {
          name: 'Story',
          fieldId: 'story-field',
          databaseId: 2,
          stories: [
            {
              id: 'story-1',
              name: 'First',
              color: 'RED',
              description: 'First description',
            },
          ],
          workflowManagementStory: { id: 'story-1', name: 'First' },
        },
        remainingEstimationMinutes: null,
        dependedIssueUrlSeparatedByComma: null,
        completionDate50PercentConfidence: null,
        agent: null,
      },
      issues: [
        {
          nameWithOwner: 'owner/repo',
          number: 7,
          title: 'Cached issue',
          state: 'OPEN',
          status: 'Todo',
          story: 'First',
          storyOptionId: 'story-1',
          nextActionDate: null,
          nextActionHour: null,
          estimationMinutes: null,
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          url: 'https://github.com/owner/repo/issues/7',
          assignees: [],
          labels: [],
          org: 'owner',
          repo: 'repo',
          body: '',
          itemId: 'item-7',
          isPr: false,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2026-12-24T00:00:00.000Z'),
          author: 'owner',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          stateReason: null,
        },
      ],
      storyIssueUrlByOptionName: {},
      storyOptions: [{ name: 'First', description: 'First description' }],
      itemUpdatedAtByItemId: {},
    };
    const cacheKey = new ProjectIssuesCacheRepository(
      withInMemoryPendingPatches({
        getSingle: jest.fn(),
        setSingle: jest.fn(),
        withLock: jest.fn(),
      }),
    ).cacheKey;
    const cachedEntries = new Map([
      [cacheKey(projectNodeId), cachedProjectIssues],
    ]);
    const resolveProject = jest.fn().mockResolvedValue({
      pjcode: 'side-project',
      project: cachedProjectIssues.project,
    });
    const projectIssuesCacheRepository: Pick<
      ProjectIssuesCacheRepository,
      'read'
    > = {
      read: jest.fn(
        async (projectId: string) =>
          cachedEntries.get(cacheKey(projectId)) ?? null,
      ),
    };
    await new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      projectCacheDirectory('side-project'),
    ).setSingle(projectReadmeDiskCacheKey(cachedProjectIssues.project.url), {
      fetchedAtMs: Date.now(),
      readme:
        '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
    });
    const options = {
      accessToken: 'test-token',
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: fixtureDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['side-project'],
      projectIssuesCacheRepository,
      resolveProject,
      resolveGithubToken: jest.fn().mockReturnValue('github-token'),
    };
    const server = createWebServer(options);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      const response = await request(
        address.port,
        '/v2/api/projects/side-project/snapshot?k=test-token',
      );
      expect(response.statusCode).toBe(200);
      expect(resolveProject).toHaveBeenCalledWith('side-project');
      const body: unknown = JSON.parse(response.body);
      if (typeof body !== 'object' || body === null) {
        throw new Error('snapshot body is not an object');
      }
      if (
        !('latestRevision' in body) ||
        !('project' in body) ||
        !('stories' in body) ||
        !('projectItems' in body)
      ) {
        throw new Error('snapshot body is incomplete');
      }
      expect(typeof body.latestRevision).toBe('number');
      expect(body.project).toEqual({
        pjcode: 'side-project',
        name: 'Cached project',
        githubProjectUrl: 'https://github.com/users/owner/projects/1',
        maximumPreparingIssuesCount: 12,
        statusOptions: [],
      });
      expect(Array.isArray(body.stories)).toBe(true);
      expect(Array.isArray(body.projectItems)).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('serves the V2 full snapshot when the cached next action date was stored as JSON', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-json-date-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const storedValues = new Map<string, string>();
    const cache = withInMemoryPendingPatches({
      getSingle: async (key) => {
        const storedValue = storedValues.get(key);
        if (storedValue === undefined) return null;
        const parsed: unknown = JSON.parse(storedValue);
        return parsed;
      },
      setSingle: async (key, value) => {
        storedValues.set(key, JSON.stringify(value));
      },
      withLock: async (_key, fn) => fn(),
    });
    const projectIssuesCacheRepository = new ProjectIssuesCacheRepository(
      cache,
    );
    const project = {
      id: projectNodeId,
      url: 'https://github.com/users/owner/projects/1',
      databaseId: 1,
      name: 'Cached project',
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: {
        name: 'Story',
        fieldId: 'story-field',
        databaseId: 2,
        stories: [],
        workflowManagementStory: null,
      },
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    await cache.setSingle(
      projectIssuesCacheRepository.cacheKey(projectNodeId),
      {
        lastFetchedAt: '2026-12-24T00:00:00.000Z',
        lastFullFetchAt: '2026-12-24T00:00:00.000Z',
        project,
        issues: [
          {
            nameWithOwner: 'owner/repo',
            number: 7,
            title: 'Cached issue',
            state: 'OPEN',
            status: 'Todo',
            story: null,
            storyOptionId: null,
            nextActionDate: '2027-01-22T00:00:00.000Z',
            nextActionHour: null,
            estimationMinutes: null,
            dependedIssueUrls: [],
            completionDate50PercentConfidence: null,
            url: 'https://github.com/owner/repo/issues/7',
            assignees: [],
            labels: [],
            org: 'owner',
            repo: 'repo',
            body: '',
            itemId: 'item-7',
            isPr: false,
            isInProgress: false,
            isClosed: false,
            createdAt: '2026-12-24T00:00:00.000Z',
            author: 'owner',
            closingIssueReferenceUrls: [],
            plainCrossRepoIssueReferenceUrls: [],
            agent: null,
            stateReason: null,
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: { 'item-7': '2026-12-24T00:00:00.000Z' },
      },
    );
    const options = {
      accessToken: 'test-token',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: fixtureDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['side-project'],
      projectIssuesCacheRepository,
      resolveProject: jest.fn().mockResolvedValue({
        pjcode: 'side-project',
        project,
      }),
      resolveGithubToken: jest.fn().mockReturnValue('github-token'),
    };
    const server = createWebServer(options);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      const response = await request(
        address.port,
        '/v2/api/projects/side-project/snapshot?k=test-token',
      );
      expect(response.statusCode).toBe(200);
      const body: unknown = JSON.parse(response.body);
      if (
        typeof body !== 'object' ||
        body === null ||
        !('projectItems' in body) ||
        !Array.isArray(body.projectItems)
      ) {
        throw new Error('snapshot body has no projectItems array');
      }
      const nextActionDates: unknown[] = body.projectItems.map(
        (item: unknown) =>
          typeof item === 'object' && item !== null && 'nextActionDate' in item
            ? item.nextActionDate
            : undefined,
      );
      expect(nextActionDates).toContain('2027-01-22');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('returns unknownProject for a configured pjcode absent from the project issues cache', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-cache-miss-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const projectIssuesCacheRepository: Pick<
      ProjectIssuesCacheRepository,
      'read'
    > = { read: jest.fn().mockResolvedValue(null) };
    const options = {
      accessToken: 'test-token',
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: fixtureDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['side-project'],
      projectIssuesCacheRepository,
      resolveProject: jest.fn().mockResolvedValue({
        pjcode: 'side-project',
        project: {
          id: projectNodeId,
          url: 'https://github.com/users/owner/projects/1',
          databaseId: 1,
          name: 'Cached project',
          status: { name: 'Status', fieldId: 'status-field', statuses: [] },
          nextActionDate: null,
          nextActionHour: null,
          story: null,
          remainingEstimationMinutes: null,
          dependedIssueUrlSeparatedByComma: null,
          completionDate50PercentConfidence: null,
          agent: null,
        },
      }),
    };
    const server = createWebServer(options);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      await expect(
        request(
          address.port,
          '/v2/api/projects/side-project/snapshot?k=test-token',
        ),
      ).resolves.toEqual({
        statusCode: 404,
        body: '{"error":"unknownProject"}',
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('serves each dashboard project from its own project issues cache', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-project-caches-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const cachedProjectIssuesByPjcode: Record<string, CachedProjectIssues> = {
      A: {
        lastFetchedAt: '2026-12-24T00:00:00.000Z',
        lastFullFetchAt: '2026-12-24T00:00:00.000Z',
        project: {
          id: 'project-a-id',
          url: 'https://github.com/users/owner/projects/1',
          databaseId: 1,
          name: 'Project A',
          status: { name: 'Status', fieldId: 'status-field', statuses: [] },
          nextActionDate: null,
          nextActionHour: null,
          story: null,
          remainingEstimationMinutes: null,
          dependedIssueUrlSeparatedByComma: null,
          completionDate50PercentConfidence: null,
          agent: null,
        },
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      },
      B: {
        lastFetchedAt: '2026-12-24T00:00:00.000Z',
        lastFullFetchAt: '2026-12-24T00:00:00.000Z',
        project: {
          id: 'project-b-id',
          url: 'https://github.com/users/owner/projects/2',
          databaseId: 2,
          name: 'Project B',
          status: { name: 'Status', fieldId: 'status-field', statuses: [] },
          nextActionDate: null,
          nextActionHour: null,
          story: null,
          remainingEstimationMinutes: null,
          dependedIssueUrlSeparatedByComma: null,
          completionDate50PercentConfidence: null,
          agent: null,
        },
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      },
    };
    const previousCacheHome = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = fixtureDirectory;
    try {
      for (const [pjcode, cachedProjectIssues] of Object.entries(
        cachedProjectIssuesByPjcode,
      )) {
        const cacheDirectory = path.join(
          fixtureDirectory,
          'tdpm/cache',
          pjcode,
          `allIssues-${cachedProjectIssues.project.id}`,
        );
        fs.mkdirSync(cacheDirectory, { recursive: true });
        fs.writeFileSync(
          path.join(cacheDirectory, 'latest.json'),
          JSON.stringify(cachedProjectIssues),
        );
        const readmeCacheDirectory = path.join(
          fixtureDirectory,
          'tdpm/cache',
          pjcode,
          projectReadmeDiskCacheKey(cachedProjectIssues.project.url),
        );
        fs.mkdirSync(readmeCacheDirectory, { recursive: true });
        fs.writeFileSync(
          path.join(readmeCacheDirectory, 'latest.json'),
          JSON.stringify({ fetchedAtMs: Date.now(), readme: null }),
        );
      }
      const server = createWebServer({
        accessToken: 'test-token',
        repositoryNameWithOwner: 'test-owner/test-repo',
        uiDistDir: v1Directory,
        v2UiDistDir: v2Directory,
        consoleDataOutputDir: fixtureDirectory,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: ['A', 'B'],
        resolveGithubToken: jest.fn().mockReturnValue('github-token'),
        resolveProject: jest.fn(async (pjcode: string) => ({
          pjcode,
          project: cachedProjectIssuesByPjcode[pjcode].project,
        })),
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const address = server.address();
      if (address === null || typeof address === 'string')
        throw new Error('server did not bind');
      try {
        for (const pjcode of ['A', 'B']) {
          const response = await request(
            address.port,
            `/v2/api/projects/${pjcode}/snapshot?k=test-token`,
          );
          expect(response.statusCode).toBe(200);
          const body: unknown = JSON.parse(response.body);
          if (
            typeof body !== 'object' ||
            body === null ||
            !('project' in body)
          ) {
            throw new Error('snapshot body is missing project');
          }
          expect(body.project).toMatchObject({
            pjcode,
            name: cachedProjectIssuesByPjcode[pjcode].project.name,
          });
        }
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    } finally {
      if (previousCacheHome === undefined) {
        delete process.env.XDG_CACHE_HOME;
      } else {
        process.env.XDG_CACHE_HOME = previousCacheHome;
      }
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('serves item detail from the resolver for a non-default dashboard project', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-item-detail-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const cachedProjectIssues: CachedProjectIssues = {
      lastFetchedAt: '2026-12-24T00:00:00.000Z',
      lastFullFetchAt: '2026-12-24T00:00:00.000Z',
      project: {
        id: 'project-side-id',
        url: 'https://github.com/users/owner/projects/2',
        databaseId: 2,
        name: 'Side project',
        status: { name: 'Status', fieldId: 'status-field', statuses: [] },
        nextActionDate: null,
        nextActionHour: null,
        story: null,
        remainingEstimationMinutes: null,
        dependedIssueUrlSeparatedByComma: null,
        completionDate50PercentConfidence: null,
        agent: null,
      },
      issues: [
        {
          nameWithOwner: 'owner/repo',
          number: 7,
          title: 'Side project issue',
          state: 'OPEN',
          status: 'Todo',
          story: null,
          nextActionDate: null,
          nextActionHour: null,
          estimationMinutes: null,
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          url: 'https://github.com/owner/repo/issues/7',
          assignees: [],
          labels: ['bug'],
          org: 'owner',
          repo: 'repo',
          body: 'Issue body',
          itemId: 'item-side',
          isPr: false,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2026-12-24T00:00:00.000Z'),
          updatedAt: new Date('2026-12-24T01:02:03.000Z'),
          author: 'owner',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          stateReason: null,
        },
      ],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: { 'item-side': '2026-12-24T01:02:03.000Z' },
    };
    const projectIssuesCacheRepository: Pick<
      ProjectIssuesCacheRepository,
      'read'
    > = { read: jest.fn().mockResolvedValue(cachedProjectIssues) };
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueOrPullRequestState.mockResolvedValue({
      state: 'OPEN',
      merged: false,
      isPullRequest: false,
      title: 'Side project issue',
      stateReason: 'REOPENED',
    });
    issueRepository.getIssueOrPullRequestBody.mockResolvedValue('Issue body');
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    issueRepository.getIssueOrPullRequestCrossReferences.mockResolvedValue([]);
    issueRepository.findRelatedOpenPRs.mockResolvedValue([]);
    const server = createWebServer({
      accessToken: 'test-token',
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: fixtureDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['dashboard'],
      projectIssuesCacheRepositoryResolver: jest.fn(
        () => projectIssuesCacheRepository,
      ),
      resolveProject: jest.fn().mockResolvedValue({
        pjcode: 'side-project',
        project: cachedProjectIssues.project,
      }),
      resolveIssueRepository: () => issueRepository,
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      const response = await request(
        address.port,
        '/v2/api/projects/side-project/items/item-side/detail?k=test-token',
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        projectItemId: 'item-side',
        url: 'https://github.com/owner/repo/issues/7',
        title: 'Side project issue',
        body: 'Issue body',
        labels: ['bug'],
        state: 'open',
        stateReason: null,
        comments: [],
        crossReferences: [],
        pullRequest: null,
        relatedPullRequests: [],
        updatedAt: '2026-12-24T01:02:03.000Z',
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it('uses the cache fetch time when item detail has no item update time', async () => {
    const fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-server-v2-item-detail-'),
    );
    const v1Directory = path.join(fixtureDirectory, 'v1');
    const v2Directory = path.join(fixtureDirectory, 'v2');
    fs.mkdirSync(v1Directory, { recursive: true });
    fs.mkdirSync(v2Directory, { recursive: true });
    fs.writeFileSync(path.join(v1Directory, 'index.html'), 'v1-index');
    fs.writeFileSync(path.join(v2Directory, 'index.html'), 'v2-index');
    const cachedProjectIssues: CachedProjectIssues = {
      lastFetchedAt: '2026-12-24T00:00:00.000Z',
      lastFullFetchAt: '2026-12-24T00:00:00.000Z',
      project: {
        id: 'project-side-id',
        url: 'https://github.com/users/owner/projects/2',
        databaseId: 2,
        name: 'Side project',
        status: { name: 'Status', fieldId: 'status-field', statuses: [] },
        nextActionDate: null,
        nextActionHour: null,
        story: null,
        remainingEstimationMinutes: null,
        dependedIssueUrlSeparatedByComma: null,
        completionDate50PercentConfidence: null,
        agent: null,
      },
      issues: [
        {
          nameWithOwner: 'owner/repo',
          number: 7,
          title: 'Side project issue',
          state: 'OPEN',
          status: 'Todo',
          story: null,
          nextActionDate: null,
          nextActionHour: null,
          estimationMinutes: null,
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          url: 'https://github.com/owner/repo/issues/7',
          assignees: [],
          labels: ['bug'],
          org: 'owner',
          repo: 'repo',
          body: 'Issue body',
          itemId: 'item-side',
          isPr: false,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2026-12-24T00:00:00.000Z'),
          updatedAt: new Date('2026-12-24T01:02:03.000Z'),
          author: 'owner',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          stateReason: null,
        },
      ],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    };
    const projectIssuesCacheRepository: Pick<
      ProjectIssuesCacheRepository,
      'read'
    > = { read: jest.fn().mockResolvedValue(cachedProjectIssues) };
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueOrPullRequestState.mockResolvedValue({
      state: 'OPEN',
      merged: false,
      isPullRequest: false,
      title: 'Side project issue',
      stateReason: 'REOPENED',
    });
    issueRepository.getIssueOrPullRequestBody.mockResolvedValue('Issue body');
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    issueRepository.getIssueOrPullRequestCrossReferences.mockResolvedValue([]);
    issueRepository.findRelatedOpenPRs.mockResolvedValue([]);
    const server = createWebServer({
      accessToken: 'test-token',
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: v1Directory,
      v2UiDistDir: v2Directory,
      consoleDataOutputDir: fixtureDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['dashboard'],
      projectIssuesCacheRepositoryResolver: jest.fn(
        () => projectIssuesCacheRepository,
      ),
      resolveProject: jest.fn().mockResolvedValue({
        pjcode: 'side-project',
        project: cachedProjectIssues.project,
      }),
      resolveIssueRepository: () => issueRepository,
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    try {
      const response = await request(
        address.port,
        '/v2/api/projects/side-project/items/item-side/detail?k=test-token',
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        projectItemId: 'item-side',
        url: 'https://github.com/owner/repo/issues/7',
        title: 'Side project issue',
        body: 'Issue body',
        labels: ['bug'],
        state: 'open',
        stateReason: null,
        comments: [],
        crossReferences: [],
        pullRequest: null,
        relatedPullRequests: [],
        updatedAt: '2026-12-24T00:00:00.000Z',
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });
});
