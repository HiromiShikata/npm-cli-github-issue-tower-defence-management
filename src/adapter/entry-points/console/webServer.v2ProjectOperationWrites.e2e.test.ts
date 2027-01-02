import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';
import { startWebServer, stopWebServer } from './webServer';

const ACCESS_TOKEN = 'test-token';
const PJCODE = 'example';
const REPOSITORY_NAME_WITH_OWNER = 'example-owner/example-repo';
const PROJECT_URL = 'https://github.com/orgs/example-owner/projects/1';
const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';
const INITIAL_README = [
  '# Example',
  '<details>',
  '<summary>config</summary>',
  'maximumPreparingIssuesCount: 3',
  '</details>',
  '',
].join('\n');

type GithubRequest = { query: string; variables: Record<string, unknown> };

const temporaryDirectories: string[] = [];
const githubRequests: GithubRequest[] = [];
const fetchSpy = jest.spyOn(globalThis, 'fetch');
const realFetch = globalThis.fetch;

const createTemporaryDirectory = (): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-v2-project-writes-'),
  );
  temporaryDirectories.push(directory);
  return directory;
};

const createFreePort = async (): Promise<number> => {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('free port server is not listening on a TCP port');
  }
  const port = address.port;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  return port;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const answerGithubGraphql = (body: unknown): Response => {
  if (
    !isRecord(body) ||
    typeof body.query !== 'string' ||
    !isRecord(body.variables)
  )
    throw new Error('unexpected GitHub GraphQL request body');
  const request: GithubRequest = {
    query: body.query,
    variables: body.variables,
  };
  githubRequests.push(request);
  if (request.query.includes('UpdateProjectV2Readme'))
    return Response.json({
      data: { updateProjectV2: { projectV2: { id: 'project-id' } } },
    });
  if (request.query.includes('ProjectReadme'))
    return Response.json({
      data: {
        organization: { projectV2: { readme: INITIAL_README } },
        user: null,
      },
    });
  throw new Error(`unexpected GitHub GraphQL query: ${request.query}`);
};

const project: Project = {
  id: 'project-id',
  url: PROJECT_URL,
  databaseId: 1,
  name: 'Example',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories: [],
    workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
  },
};

const postOperation = (
  port: number,
  body: unknown,
): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const serializedBody = JSON.stringify(body);
    const clientRequest = http.request(
      {
        host: '127.0.0.1',
        port,
        path: `/v2/api/projects/${PJCODE}/operations`,
        method: 'POST',
        headers: {
          'x-pv-token': ACCESS_TOKEN,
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

const timerSettingsOperation = {
  operationId: 'operation-timer-settings',
  kind: 'TimerSettings',
  projectItemId: null,
  value: {
    kind: 'TimerSettings',
    timerMode: true,
    projectMinutes: { [PJCODE]: 30 },
  },
};

const maximumPreparingIssuesOperation = {
  operationId: 'operation-maximum-preparing-issues',
  kind: 'ProjectMaximumPreparingIssues',
  projectItemId: null,
  value: {
    kind: 'ProjectMaximumPreparingIssues',
    maximumPreparingIssuesCount: 7,
  },
};

const startConsoleHost = async (input: {
  writesEnabled: boolean;
  dataDir: string;
}): Promise<{ port: number; stop: () => Promise<void> }> => {
  const uiDistDir = createTemporaryDirectory();
  fs.writeFileSync(path.join(uiDistDir, 'index.html'), '<!doctype html>');
  const port = await createFreePort();
  const server = await startWebServer({
    port,
    listenHost: '127.0.0.1',
    accessToken: ACCESS_TOKEN,
    v2ProjectOperationWritesEnabled: input.writesEnabled,
    repositoryNameWithOwner: REPOSITORY_NAME_WITH_OWNER,
    uiDistDir,
    consoleDataOutputDir: input.dataDir,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [PJCODE],
    resolveGithubToken: () => 'github-token',
    resolveProject: async (pjcode) =>
      pjcode === PJCODE ? { pjcode, project } : null,
    isPjcodeConfigured: (pjcode) => pjcode === PJCODE,
    isRepositoryConfigured: (owner, repository) =>
      `${owner}/${repository}` === REPOSITORY_NAME_WITH_OWNER,
    resolveUnqueuedIssueRepository: () => unusedIssueRepository,
    resolveIssueRepository: () => unusedIssueRepository,
    warmIssueCachesAtStart: false,
  });
  return {
    port,
    stop: () => stopWebServer(server),
  };
};

const unusedIssueRepository = mock<IssueRepository>();

const timerSettingsPath = (dataDir: string): string =>
  path.join(dataDir, 'timer-settings.json');

let stopHost: (() => Promise<void>) | null = null;

beforeEach(() => {
  githubRequests.length = 0;
  fetchSpy.mockImplementation((input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url !== GITHUB_GRAPHQL_URL) return realFetch(input, init);
    const bodyText = typeof init?.body === 'string' ? init.body : '{}';
    return Promise.resolve(answerGithubGraphql(JSON.parse(bodyText)));
  });
});

afterEach(async () => {
  await stopHost?.();
  stopHost = null;
  jest.clearAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('console V2 project operations over the real HTTP route', () => {
  test('with TDPM_CONSOLE_V2_PROJECT_WRITES on, applies TimerSettings and writes the timer settings file', async () => {
    const dataDir = createTemporaryDirectory();
    const host = await startConsoleHost({ writesEnabled: true, dataDir });
    stopHost = host.stop;

    const response = await postOperation(host.port, timerSettingsOperation);

    expect(response).toEqual({ statusCode: 200, body: '{"kind":"applied"}' });
    expect(
      JSON.parse(fs.readFileSync(timerSettingsPath(dataDir), 'utf8')),
    ).toEqual(
      expect.objectContaining({
        timerMode: true,
        projectMinutes: { [PJCODE]: 30 },
      }),
    );
    expect(unusedIssueRepository.getAllIssues).not.toHaveBeenCalled();
  });

  test('with the flag on, applies ProjectMaximumPreparingIssues by updating the project README on GitHub', async () => {
    const dataDir = createTemporaryDirectory();
    const host = await startConsoleHost({ writesEnabled: true, dataDir });
    stopHost = host.stop;

    const response = await postOperation(
      host.port,
      maximumPreparingIssuesOperation,
    );

    expect(response).toEqual({ statusCode: 200, body: '{"kind":"applied"}' });
    const update = githubRequests.find((request) =>
      request.query.includes('UpdateProjectV2Readme'),
    );
    expect(update?.variables).toEqual(
      expect.objectContaining({
        projectId: 'project-id',
        readme: expect.stringContaining('maximumPreparingIssuesCount: 7'),
      }),
    );
  });

  test('with the flag off, rejects TimerSettings as unsupported and writes nothing', async () => {
    const dataDir = createTemporaryDirectory();
    const host = await startConsoleHost({ writesEnabled: false, dataDir });
    stopHost = host.stop;

    const response = await postOperation(host.port, timerSettingsOperation);

    expect(response.statusCode).toBe(501);
    expect(JSON.parse(response.body)).toEqual(
      expect.objectContaining({
        kind: 'unsupportedKind',
        operationKind: 'TimerSettings',
      }),
    );
    expect(fs.existsSync(timerSettingsPath(dataDir))).toBe(false);
  });

  test('with the flag off, rejects ProjectMaximumPreparingIssues as unsupported and does not call GitHub', async () => {
    const dataDir = createTemporaryDirectory();
    const host = await startConsoleHost({ writesEnabled: false, dataDir });
    stopHost = host.stop;

    const response = await postOperation(
      host.port,
      maximumPreparingIssuesOperation,
    );

    expect(response.statusCode).toBe(501);
    expect(JSON.parse(response.body)).toEqual(
      expect.objectContaining({
        kind: 'unsupportedKind',
        operationKind: 'ProjectMaximumPreparingIssues',
      }),
    );
    expect(githubRequests).toEqual([]);
  });
});
