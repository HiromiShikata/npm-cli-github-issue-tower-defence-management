import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import type { CachedProjectIssues } from '../../repositories/ProjectIssuesCacheRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { projectReadmeDiskCacheKey } from '../cli/projectConfig';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { IssueAttachmentRepository } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import { mock } from 'jest-mock-extended';

type MockApplierContext = {
  resolveContentRepository: (issueUrl: string) => IssueRepository;
  resolveProjectRepository: unknown;
};
type MockOperationApplier = {
  kinds: string[];
  apply: jest.Mock;
  readApplicationState: jest.Mock;
};
let mockApplierContext: MockApplierContext | undefined;

const mockApplierFactory = jest.fn(
  (context: MockApplierContext): MockOperationApplier => {
    mockApplierContext = context;
    return {
      kinds: [],
      apply: jest.fn(),
      readApplicationState: jest.fn(),
    };
  },
);

jest.mock(
  './v2/server/adapter/repository/githubConsoleOperationKindApplierFactories',
  () => ({
    githubConsoleProjectOperationKindApplierFactories: [mockApplierFactory],
    githubConsoleIssueOperationKindApplierFactories: [],
  }),
);

import * as consoleHttpHost from './consoleHttpHost';

const createConsoleHttpRequestListener =
  consoleHttpHost.createConsoleHttpRequestListener;
type CacheHostFactory = (input: {
  projectIssuesCacheRepository: Pick<ProjectIssuesCacheRepository, 'read'>;
  v2: Parameters<typeof createConsoleHttpRequestListener>[0]['v2'];
}) => ReturnType<typeof createConsoleHttpRequestListener>;
type CacheHostModule = typeof consoleHttpHost & {
  createConsoleHttpRequestListenerWithProjectIssuesCache: CacheHostFactory;
};
const hasCacheHostFactory = (
  module: typeof consoleHttpHost,
): module is CacheHostModule =>
  'createConsoleHttpRequestListenerWithProjectIssuesCache' in module;

const request = (
  port: number,
  requestPath: string,
  method = 'GET',
): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const clientRequest = http.request(
      { host: '127.0.0.1', port, path: requestPath, method },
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
    clientRequest.end();
  });

const postJson = (
  port: number,
  requestPath: string,
  body: unknown,
): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const serializedBody = JSON.stringify(body);
    const clientRequest = http.request(
      {
        host: '127.0.0.1',
        port,
        path: requestPath,
        method: 'POST',
        headers: {
          'x-pv-token': 'test-token',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(serializedBody)),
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
    clientRequest.end(serializedBody);
  });

describe('createConsoleHttpRequestListener', () => {
  let server: http.Server | undefined;
  let fixtureDirectory: string;

  beforeEach(() => {
    fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-http-host-'),
    );
    fs.mkdirSync(path.join(fixtureDirectory, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(fixtureDirectory, 'index.html'), 'v2-index');
    fs.writeFileSync(path.join(fixtureDirectory, 'assets/app.js'), 'v2-app');
    fs.writeFileSync(path.join(fixtureDirectory, 'sw.js'), 'v2-sw');
  });

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server?.close((error) => (error ? reject(error) : resolve())),
      );
    }
    fs.rmSync(fixtureDirectory, { recursive: true, force: true });
  });

  const start = async (
    input: Parameters<typeof createConsoleHttpRequestListener>[0],
  ) => {
    const v1Paths: string[] = [];
    const handleV1 = (
      request: http.IncomingMessage,
      response: http.ServerResponse,
    ) => {
      v1Paths.push(request.url ?? '/');
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(
        `v1:${new URL(request.url ?? '/', 'http://localhost').pathname}`,
      );
    };
    server = http.createServer(
      createConsoleHttpRequestListener({ ...input, handleV1 }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    return { port: address.port, v1Paths };
  };

  it('routes V2 UI and non-V2 requests to their respective listeners', async () => {
    const { port, v1Paths } = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
        repositoryNameWithOwner: 'test-owner/test-repo',
      },
    });
    const cases = [
      ['/v2/', 200, 'v2-index'],
      ['/v2', 200, 'v2-index'],
      ['/v2/projects/abc/todo', 200, 'v2-index'],
      ['/v2/assets/app.js', 200, 'v2-app'],
      ['/v2/sw.js', 200, 'v2-sw'],
      ['/v2x', 200, 'v1:/v2x'],
      ['/', 200, 'v1:/'],
      ['/projects/abc/todo', 200, 'v1:/projects/abc/todo'],
      ['/sw.js', 200, 'v1:/sw.js'],
    ] as const;
    for (const [requestPath, statusCode, body] of cases) {
      await expect(request(port, requestPath)).resolves.toEqual({
        statusCode,
        body,
      });
    }
    expect(v1Paths).toEqual(['/v2x', '/', '/projects/abc/todo', '/sw.js']);
  });

  it('serves V2 API authorization and unknown-project responses', async () => {
    const withData = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
        repositoryNameWithOwner: 'test-owner/test-repo',
      },
    });
    await expect(
      request(withData.port, '/v2/api/projects/abc/snapshot'),
    ).resolves.toMatchObject({ statusCode: 401, body: 'Unauthorized' });
    await expect(
      request(withData.port, '/v2/api/projects/abc/snapshot?k=test-token'),
    ).resolves.not.toMatchObject({ statusCode: 401 });

    await new Promise<void>((resolve, reject) =>
      server?.close((error) => (error ? reject(error) : resolve())),
    );
    server = undefined;
    const withoutData = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: null,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
        repositoryNameWithOwner: 'test-owner/test-repo',
      },
    });
    await expect(
      request(withoutData.port, '/v2/api/projects/abc/snapshot?k=test-token'),
    ).resolves.toMatchObject({
      statusCode: 404,
      body: '{"error":"unknownProject"}',
    });
  });

  it('serves an unsent local attachment through the reader the host was given', async () => {
    const { port } = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
        readLocalAttachment: async (id) =>
          id === 'fictional-attachment'
            ? {
                contentType: 'text/plain',
                content: new TextEncoder().encode('fictional attachment'),
              }
            : null,
      },
    });
    await expect(
      request(
        port,
        '/v2/api/attachment-local?id=fictional-attachment&k=test-token',
      ),
    ).resolves.toEqual({ statusCode: 200, body: 'fictional attachment' });
    await expect(
      request(
        port,
        '/v2/api/attachment-local?id=missing-attachment&k=test-token',
      ),
    ).resolves.toMatchObject({ statusCode: 404 });
  });

  it('rejects unsupported methods on V2 UI paths', async () => {
    const { port } = await start({
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
        repositoryNameWithOwner: 'test-owner/test-repo',
      },
    });
    await expect(request(port, '/v2/', 'POST')).resolves.toMatchObject({
      statusCode: 405,
    });
  });

  it.each([
    { name: 'missing', value: undefined, expectedToThrow: true },
    { name: 'empty', value: '', expectedToThrow: true },
    { name: 'whitespace-only', value: '   ', expectedToThrow: true },
    { name: 'valid owner/name', value: 'owner/name', expectedToThrow: false },
  ])(
    'validates the repository name with owner at host construction for $name',
    ({ value, expectedToThrow }) => {
      const input: Parameters<typeof createConsoleHttpRequestListener>[0] = {
        v2: {
          accessToken: 'test-token',
          changeLogBaseDirectory: fixtureDirectory,
          uiDistDir: fixtureDirectory,
          logError: jest.fn(),
          repositoryNameWithOwner: value,
          v2ProjectOperationWritesEnabled: true,
        },
      };

      const construction = () => createConsoleHttpRequestListener(input);

      if (expectedToThrow) {
        expect(construction).toThrow(/repository name/i);
      } else {
        expect(construction).not.toThrow();
      }
    },
  );
});

describe('createConsoleHttpRequestListenerWithProjectIssuesCache', () => {
  let server: http.Server | undefined;
  let fixtureDirectory: string;

  beforeEach(() => {
    fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-http-cache-'),
    );
    fs.writeFileSync(path.join(fixtureDirectory, 'index.html'), 'v2-index');
  });

  afterEach(async () => {
    mockApplierFactory.mockClear();
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server?.close((error) => (error ? reject(error) : resolve())),
      );
    }
    fs.rmSync(fixtureDirectory, { recursive: true, force: true });
  });

  it('serves a cached project, its story options, and cached issues in the full snapshot', async () => {
    if (!hasCacheHostFactory(consoleHttpHost))
      throw new Error(
        'createConsoleHttpRequestListenerWithProjectIssuesCache is not exported',
      );
    const createConsoleHttpRequestListenerWithProjectIssuesCache =
      consoleHttpHost.createConsoleHttpRequestListenerWithProjectIssuesCache;
    const cachedProjectIssues: CachedProjectIssues = {
      lastFetchedAt: '2026-12-24T00:00:00.000Z',
      lastFullFetchAt: '2026-12-24T00:00:00.000Z',
      project: {
        id: 'side-project',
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
            {
              id: 'story-2',
              name: 'Second',
              color: 'BLUE',
              description: 'Second description',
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
      storyOptions: [
        { name: 'First', description: 'First description' },
        { name: 'Second', description: 'Second description' },
      ],
      itemUpdatedAtByItemId: {},
    };
    await new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      projectCacheDirectory('side-project'),
    ).setSingle(projectReadmeDiskCacheKey(cachedProjectIssues.project.url), {
      fetchedAtMs: Date.now(),
      readme: null,
    });
    const projectIssuesCacheRepository: Pick<
      ProjectIssuesCacheRepository,
      'read'
    > = {
      read: jest.fn().mockResolvedValue(cachedProjectIssues),
    };
    server = http.createServer(
      createConsoleHttpRequestListenerWithProjectIssuesCache({
        projectIssuesCacheRepository,
        v2: {
          accessToken: 'test-token',
          changeLogBaseDirectory: fixtureDirectory,
          uiDistDir: fixtureDirectory,
          logError: jest.fn(),
          repositoryNameWithOwner: 'test-owner/test-repo',
          resolveProjectId: async (projectCode) =>
            projectCode === 'side-project' ? 'side-project' : null,
          resolveGithubToken: jest.fn().mockReturnValue('github-token'),
        },
      }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');

    const response = await request(
      address.port,
      '/v2/api/projects/side-project/snapshot?k=test-token',
    );

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('"latestRevision":');
    expect(response.body).toContain('"pjcode":"side-project"');
    expect(response.body).toContain('"name":"Cached project"');
    expect(response.body).toContain(
      '"githubProjectUrl":"https://github.com/users/owner/projects/1"',
    );
    expect(response.body).toContain(
      '"stories":[{"storyOptionId":"story-1","name":"First"',
    );
    expect(response.body).toContain(
      '"storyOptionId":"story-2","name":"Second"',
    );
    expect(response.body).toContain(
      '"projectItems":[{"projectItemId":"item-7"',
    );
    expect(response.body).not.toContain('unknownProject');
    expect(response.body).not.toContain('recordedStateMissing');
  });

  it('routes an authenticated operation POST to V2 and reports an unsupported kind', async () => {
    const projectIssuesCacheRepository = {
      read: jest.fn().mockResolvedValue(null),
    };
    const v2Input = {
      accessToken: 'test-token',
      changeLogBaseDirectory: fixtureDirectory,
      uiDistDir: fixtureDirectory,
      logError: jest.fn(),
      repositoryNameWithOwner: 'test-owner/test-repo',
      projectIssuesCacheRepository,
      resolveProject: async () => null,
      resolveProjectRepository: null,
      resolveUnqueuedContentRepository: jest.fn(),
      attachmentRepository: mock<IssueAttachmentRepository>(),
      isRepositoryConfigured: () => true,
      writeLogLine: jest.fn(),
      now: () => new Date(),
    };
    server = http.createServer(
      createConsoleHttpRequestListener({
        v2: v2Input,
      }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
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
    await expect(
      new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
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
      }),
    ).resolves.toEqual({
      statusCode: 501,
      body: '{"kind":"unsupportedKind","operationKind":"Status"}',
    });
  });

  it('routes a supported StoryAdd POST through the V2 GitHub applier', async () => {
    const apply = jest.fn().mockResolvedValue({ kind: 'applied' });
    mockApplierFactory.mockImplementationOnce((): MockOperationApplier => ({
      kinds: ['StoryAdd'],
      apply,
      readApplicationState: jest.fn(),
    }));
    server = http.createServer(
      createConsoleHttpRequestListener({
        v2: {
          accessToken: 'test-token',
          changeLogBaseDirectory: fixtureDirectory,
          uiDistDir: fixtureDirectory,
          logError: jest.fn(),
          repositoryNameWithOwner: 'test-owner/test-repo',
          v2ProjectOperationWritesEnabled: true,
          projectIssuesCacheRepository: {
            read: jest.fn().mockResolvedValue(null),
          },
          resolveProject: jest.fn().mockResolvedValue(null),
          resolveProjectRepository: jest.fn(),
          resolveUnqueuedContentRepository: jest.fn(),
          writeLogLine: jest.fn(),
          now: () => new Date(),
        },
      }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');

    const response = await postJson(
      address.port,
      '/v2/api/projects/example/operations',
      {
        operationId: 'operation-story-add',
        kind: 'StoryAdd',
        projectItemId: null,
        value: { kind: 'StoryAdd', storyName: 'New', color: 'BLUE' },
      },
    );

    expect(response).toEqual({ statusCode: 200, body: '{"kind":"applied"}' });
    expect(apply).toHaveBeenCalledWith(
      'example',
      expect.objectContaining({ kind: 'StoryAdd', projectItemId: null }),
    );
  });

  it('does not register the GitHub applier when V2 project writes are disabled', async () => {
    const apply = jest.fn().mockResolvedValue({ kind: 'applied' });
    server = http.createServer(
      createConsoleHttpRequestListener({
        v2: {
          accessToken: 'test-token',
          changeLogBaseDirectory: fixtureDirectory,
          uiDistDir: fixtureDirectory,
          logError: jest.fn(),
          repositoryNameWithOwner: 'test-owner/test-repo',
          projectIssuesCacheRepository: {
            read: jest.fn().mockResolvedValue(null),
          },
          resolveProject: jest.fn().mockResolvedValue(null),
          resolveProjectRepository: jest.fn(),
          resolveUnqueuedContentRepository: jest.fn(),
          writeLogLine: jest.fn(),
          now: () => new Date(),
        },
      }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');

    const response = await postJson(
      address.port,
      '/v2/api/projects/example/operations',
      {
        operationId: 'operation-story-add-disabled',
        kind: 'StoryAdd',
        projectItemId: null,
        value: { kind: 'StoryAdd', storyName: 'New', color: 'BLUE' },
      },
    );

    expect(response).toEqual({
      statusCode: 501,
      body: '{"kind":"unsupportedKind","operationKind":"StoryAdd"}',
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it('passes unqueued repositories to each operation applier factory', () => {
    const queuedContentRepository = mock<IssueRepository>();
    const unqueuedContentRepository = mock<IssueRepository>();
    const queuedProjectRepository = jest.fn();
    const unqueuedProjectRepository = jest.fn();

    const input = {
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
        repositoryNameWithOwner: 'test-owner/test-repo',
        v2ProjectOperationWritesEnabled: true,
        projectIssuesCacheRepository: {
          read: jest.fn().mockResolvedValue(null),
        },
        resolveProject: jest.fn().mockResolvedValue(null),
        resolveContentRepository: () => queuedContentRepository,
        resolveUnqueuedContentRepository: () => unqueuedContentRepository,
        resolveProjectRepository: queuedProjectRepository,
        resolveUnqueuedProjectRepository: unqueuedProjectRepository,
        attachmentRepository: mock<IssueAttachmentRepository>(),
        isRepositoryConfigured: () => true,
        writeLogLine: jest.fn(),
        now: () => new Date(),
      },
    };
    createConsoleHttpRequestListener(input);

    expect(mockApplierFactory).toHaveBeenCalledTimes(1);
    if (mockApplierContext === undefined)
      throw new Error('operation applier context was not captured');
    expect(
      mockApplierContext.resolveContentRepository(
        'https://github.com/o/r/issues/1',
      ),
    ).toBe(unqueuedContentRepository);
    expect(mockApplierContext.resolveProjectRepository).toBe(
      unqueuedProjectRepository,
    );
    expect(
      mockApplierContext.resolveContentRepository(
        'https://github.com/o/r/issues/1',
      ),
    ).not.toBe(queuedContentRepository);
    expect(mockApplierContext.resolveProjectRepository).not.toBe(
      queuedProjectRepository,
    );
  });

  it('passes the caller repository name with owner to the V2 applier factory', () => {
    const input = {
      v2: {
        accessToken: 'test-token',
        changeLogBaseDirectory: fixtureDirectory,
        uiDistDir: fixtureDirectory,
        logError: jest.fn(),
        repositoryNameWithOwner: 'owner/name',
        v2ProjectOperationWritesEnabled: true,
        projectIssuesCacheRepository: {
          read: jest.fn().mockResolvedValue(null),
        },
        resolveProject: jest.fn().mockResolvedValue(null),
        resolveContentRepository: jest.fn(),
        resolveProjectRepository: jest.fn(),
        resolveUnqueuedContentRepository: jest.fn(),
        resolveUnqueuedProjectRepository: jest.fn(),
        writeLogLine: jest.fn(),
        now: () => new Date(),
      },
    };
    createConsoleHttpRequestListener(input);

    expect(mockApplierContext).toMatchObject({
      repositoryNameWithOwner: 'owner/name',
    });
  });

  it('keeps operation POST unavailable without the unqueued content resolver', async () => {
    const projectIssuesCacheRepository = {
      read: jest.fn().mockResolvedValue(null),
    };
    const v2Input = {
      accessToken: 'test-token',
      changeLogBaseDirectory: fixtureDirectory,
      uiDistDir: fixtureDirectory,
      logError: jest.fn(),
      repositoryNameWithOwner: 'test-owner/test-repo',
      projectIssuesCacheRepository,
      resolveProject: async () => null,
      resolveContentRepository: jest.fn(),
      resolveProjectRepository: null,
    };
    server = http.createServer(
      createConsoleHttpRequestListener({ v2: v2Input }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');

    const body = JSON.stringify({
      operationId: 'operation-without-unqueued-resolver',
      kind: 'Status',
      projectItemId: 'item-1',
      value: { kind: 'Status', statusName: 'Done', commentBody: null },
    });
    await expect(
      new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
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
      }),
    ).resolves.toMatchObject({ statusCode: 405 });
  });

  it('returns unknownProject when the project id cannot be resolved', async () => {
    if (!hasCacheHostFactory(consoleHttpHost))
      throw new Error(
        'createConsoleHttpRequestListenerWithProjectIssuesCache is not exported',
      );
    const createConsoleHttpRequestListenerWithProjectIssuesCache =
      consoleHttpHost.createConsoleHttpRequestListenerWithProjectIssuesCache;
    const projectIssuesCacheRepository: Pick<
      ProjectIssuesCacheRepository,
      'read'
    > = {
      read: jest.fn(),
    };
    server = http.createServer(
      createConsoleHttpRequestListenerWithProjectIssuesCache({
        projectIssuesCacheRepository,
        v2: {
          accessToken: 'test-token',
          changeLogBaseDirectory: fixtureDirectory,
          uiDistDir: fixtureDirectory,
          logError: jest.fn(),
          repositoryNameWithOwner: 'test-owner/test-repo',
          resolveProjectId: async () => null,
        },
      }),
    );
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');

    await expect(
      request(
        address.port,
        '/v2/api/projects/side-project/snapshot?k=test-token',
      ),
    ).resolves.toEqual({
      statusCode: 404,
      body: '{"error":"unknownProject"}',
    });
    expect(projectIssuesCacheRepository.read).not.toHaveBeenCalled();
  });
});

describe('createConsoleHttpRequestListener projects route wiring', () => {
  let server: http.Server | undefined;
  let fixtureDirectory: string;
  let previousXdgCacheHome: string | undefined;
  let temporaryXdgCacheHome: string;

  beforeEach(() => {
    fixtureDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-http-projects-route-'),
    );
    fs.writeFileSync(path.join(fixtureDirectory, 'index.html'), 'v2-index');
    previousXdgCacheHome = process.env.XDG_CACHE_HOME;
    temporaryXdgCacheHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-http-projects-cache-'),
    );
    process.env.XDG_CACHE_HOME = temporaryXdgCacheHome;
  });

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server?.close((error) => (error ? reject(error) : resolve())),
      );
    }
    if (previousXdgCacheHome === undefined) {
      delete process.env.XDG_CACHE_HOME;
    } else {
      process.env.XDG_CACHE_HOME = previousXdgCacheHome;
    }
    fs.rmSync(temporaryXdgCacheHome, { recursive: true, force: true });
    fs.rmSync(fixtureDirectory, { recursive: true, force: true });
  });

  const project = {
    id: 'project-id',
    url: 'https://github.com/users/owner/projects/7',
    databaseId: 7,
    name: 'Example project',
    status: { name: 'Status', fieldId: 'status-field', statuses: [] },
    nextActionDate: null,
    nextActionHour: null,
    story: null,
    remainingEstimationMinutes: null,
    dependedIssueUrlSeparatedByComma: null,
    completionDate50PercentConfidence: null,
    agent: null,
  };

  const start = async (
    v2: Parameters<typeof createConsoleHttpRequestListener>[0]['v2'],
  ) => {
    server = http.createServer(createConsoleHttpRequestListener({ v2 }));
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server did not bind');
    return address.port;
  };

  it('serves project preparation limits from a fresh README cache entry', async () => {
    await new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      projectCacheDirectory('UMINO-1'),
    ).setSingle(projectReadmeDiskCacheKey(project.url), {
      fetchedAtMs: Date.now(),
      readme:
        '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
    });
    const resolveGithubToken = jest.fn().mockReturnValue('github-token');
    const port = await start({
      accessToken: 'test-token',
      changeLogBaseDirectory: null,
      uiDistDir: fixtureDirectory,
      repositoryNameWithOwner: 'test-owner/test-repo',
      logError: jest.fn(),
      listProjectCodes: async () => ['UMINO-1'],
      resolveProject: async (pjcode) => {
        expect(pjcode).toBe('UMINO-1');
        return project;
      },
      projectIssuesCacheRepository: { read: jest.fn().mockResolvedValue(null) },
      resolveGithubToken,
    });

    await expect(
      request(port, '/v2/api/projects?k=test-token'),
    ).resolves.toEqual({
      statusCode: 200,
      body: JSON.stringify({
        projects: [{ pjcode: 'UMINO-1', maximumPreparingIssuesCount: 12 }],
      }),
    });
    expect(resolveGithubToken).toHaveBeenCalledWith('owner');
  });

  it('returns not found when project codes are not provided', async () => {
    const port = await start({
      accessToken: 'test-token',
      changeLogBaseDirectory: null,
      uiDistDir: fixtureDirectory,
      repositoryNameWithOwner: 'test-owner/test-repo',
      logError: jest.fn(),
      projectIssuesCacheRepository: { read: jest.fn().mockResolvedValue(null) },
    });

    await expect(
      request(port, '/v2/api/projects?k=test-token'),
    ).resolves.toEqual({
      statusCode: 404,
      body: '{"error":"notFound"}',
    });
  });
});
