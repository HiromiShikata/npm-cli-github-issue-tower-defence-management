import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StatusTransitionRecord } from '../../domain/entities/StatusTransition';
import type { IssueStatusSnapshot } from '../../domain/usecases/issueStatusSnapshotOf';
import { postGithubGraphqlJson } from './githubGraphqlClient';
import { fetchGithubRateLimitJson } from './githubRateLimitQuota';
import {
  createStatusTransitionRecorder,
  statusTransitionLogFilePathOf,
  statusTransitionSyncStateFilePathOf,
} from './statusTransitionRecorder';

jest.mock('./githubGraphqlClient', () => ({
  postGithubGraphqlJson: jest.fn(),
}));

jest.mock('./githubRateLimitQuota', () => ({
  ...jest.requireActual<typeof import('./githubRateLimitQuota')>(
    './githubRateLimitQuota',
  ),
  fetchGithubRateLimitJson: jest.fn(),
}));

const postGraphqlMock = jest.mocked(postGithubGraphqlJson);
const fetchRateLimitMock = jest.mocked(fetchGithubRateLimitJson);

const projectName = 'example-project';
const projectId = 'PVT_example_1';
const otherProjectId = 'PVT_example_2';
const ghToken = 'example-token';
const issueUrl = 'https://github.com/example-owner/example-repo/issues/42';
const otherIssueUrl = 'https://github.com/example-owner/example-repo/issues/43';
const invalidIssueUrl = 'https://example.com/not-a-github-issue';

const timelineData = (
  remaining: number,
  nodes: {
    createdAt: string;
    previousStatus: string;
    status: string;
    project: { id: string };
  }[],
): unknown => ({
  repository: {
    issue: {
      timelineItems: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes,
      },
    },
  },
  rateLimit: { remaining },
});

const successNodes = [
  {
    createdAt: '2026-01-05T10:00:00Z',
    previousStatus: 'Awaiting Owner',
    status: 'Preparation',
    project: { id: projectId },
  },
  {
    createdAt: '2026-01-05T11:00:00Z',
    previousStatus: 'Preparation',
    status: 'Awaiting Owner',
    project: { id: projectId },
  },
];

const issueSnapshotsOf = (issueUrls: string[]): IssueStatusSnapshot[] =>
  issueUrls.map((url) => ({
    issueUrl: url,
    status: 'Preparation',
    statusEnteredAt: '2026-01-05T10:00:00Z',
  }));

let cacheHome: string;
let previousXdgCacheHome: string | undefined;
let consoleErrorSpy: jest.SpyInstance<
  void,
  [message?: unknown, ...optionalParams: unknown[]]
>;

beforeEach(async () => {
  cacheHome = await mkdtemp(
    path.join(os.tmpdir(), 'status-transition-recorder-'),
  );
  previousXdgCacheHome = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cacheHome;
  postGraphqlMock.mockReset();
  fetchRateLimitMock.mockReset();
  fetchRateLimitMock.mockResolvedValue({
    resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
  });
  consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  if (previousXdgCacheHome === undefined) {
    delete process.env.XDG_CACHE_HOME;
  } else {
    process.env.XDG_CACHE_HOME = previousXdgCacheHome;
  }
  consoleErrorSpy.mockRestore();
  await rm(cacheHome, { recursive: true, force: true });
});

const createRecorder = (input: {
  rateLimitFloor?: number;
  loadGraphqlRateLimitFloor?: () => number;
}) =>
  createStatusTransitionRecorder({
    projectName,
    ghToken,
    loadGraphqlRateLimitFloor:
      input.loadGraphqlRateLimitFloor ?? (() => input.rateLimitFloor ?? 100),
  });

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isStatusTransitionRecord = (
  value: unknown,
): value is StatusTransitionRecord =>
  typeof value === 'object' &&
  value !== null &&
  'issueUrl' in value &&
  typeof value.issueUrl === 'string' &&
  'fromStatus' in value &&
  typeof value.fromStatus === 'string' &&
  'toStatus' in value &&
  typeof value.toStatus === 'string' &&
  'transitionedAt' in value &&
  typeof value.transitionedAt === 'string';

const readSyncStatePendingUrls = async (): Promise<string[]> => {
  const content = await readFile(
    statusTransitionSyncStateFilePathOf(projectName),
    'utf8',
  );
  const state: unknown = JSON.parse(content);
  if (
    typeof state !== 'object' ||
    state === null ||
    !('pendingIssueUrls' in state) ||
    !isStringArray(state.pendingIssueUrls)
  ) {
    throw new Error(`Unexpected sync state: ${content}`);
  }
  return state.pendingIssueUrls;
};

const readLogRecords = async (): Promise<StatusTransitionRecord[]> => {
  const content = await readFile(
    statusTransitionLogFilePathOf(projectName),
    'utf8',
  );
  return content
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const record: unknown = JSON.parse(line);
      if (!isStatusTransitionRecord(record)) {
        throw new Error(`Unexpected log record: ${line}`);
      }
      return record;
    });
};

const logFileExists = async (): Promise<boolean> =>
  access(statusTransitionLogFilePathOf(projectName))
    .then(() => true)
    .catch(() => false);

test('the log and sync state paths sit under the project directory of the tdpm cache', () => {
  const cases = [
    {
      name: 'transition log',
      actual: statusTransitionLogFilePathOf(projectName),
      expected: path.join(
        cacheHome,
        'tdpm',
        'cache',
        projectName,
        'status-transitions.jsonl',
      ),
    },
    {
      name: 'sync state',
      actual: statusTransitionSyncStateFilePathOf(projectName),
      expected: path.join(
        cacheHome,
        'tdpm',
        'cache',
        projectName,
        'status-transition-sync-state.json',
      ),
    },
  ];
  expect(
    cases.map((testCase) => ({ name: testCase.name, actual: testCase.actual })),
  ).toEqual(
    cases.map((testCase) => ({
      name: testCase.name,
      actual: testCase.expected,
    })),
  );
});

test('recording an empty list fetches nothing, reads the rate limit floor once and persists no pending urls', async () => {
  const loadFloor = jest.fn(() => 100);
  const result = await createRecorder({
    loadGraphqlRateLimitFloor: loadFloor,
  }).recordChangedIssueUrls({
    candidateIssueUrls: [],
    issues: [],
    projectId,
  });

  expect(result).toEqual({
    appendedCount: 0,
    stoppedForRateLimit: false,
    pendingIssueUrls: [],
  });
  expect(loadFloor).toHaveBeenCalledTimes(1);
  expect(postGraphqlMock).not.toHaveBeenCalled();
  expect(await readSyncStatePendingUrls()).toEqual([]);
});

test('an issue whose url is not a GitHub issue url is kept pending, logged and never sent to GitHub', async () => {
  const result = await createRecorder({}).recordChangedIssueUrls({
    candidateIssueUrls: [invalidIssueUrl],
    issues: issueSnapshotsOf([invalidIssueUrl]),
    projectId,
  });

  expect(result).toEqual({
    appendedCount: 0,
    stoppedForRateLimit: false,
    pendingIssueUrls: [invalidIssueUrl],
  });
  expect(postGraphqlMock).not.toHaveBeenCalled();
  expect(consoleErrorSpy).toHaveBeenCalledWith(
    expect.stringContaining(`Not a GitHub issue URL: ${invalidIssueUrl}`),
  );
  expect(await readSyncStatePendingUrls()).toEqual([invalidIssueUrl]);
});

const graphqlFailureCases: {
  name: string;
  response: unknown;
  expectedMessage: string;
}[] = [
  {
    name: 'a response with GraphQL errors',
    response: { errors: [{ message: 'example graphql error' }] },
    expectedMessage:
      'GitHub GraphQL returned errors: [{"message":"example graphql error"}]',
  },
  {
    name: 'a response without data',
    response: {},
    expectedMessage: 'GitHub GraphQL response has no data',
  },
];

test('a GraphQL failure of one issue is logged, the issue stays pending, and nothing is appended', async () => {
  const outcomes: {
    name: string;
    result: unknown;
    pendingUrls: string[];
    matchingLogCount: number;
    requestedTokens: string[];
    logFileExists: boolean;
  }[] = [];
  for (const testCase of graphqlFailureCases) {
    postGraphqlMock.mockReset();
    consoleErrorSpy.mockClear();
    postGraphqlMock.mockResolvedValueOnce(testCase.response);
    const result = await createRecorder({}).recordChangedIssueUrls({
      candidateIssueUrls: [issueUrl],
      issues: issueSnapshotsOf([issueUrl]),
      projectId,
    });
    outcomes.push({
      name: testCase.name,
      result,
      pendingUrls: await readSyncStatePendingUrls(),
      matchingLogCount: consoleErrorSpy.mock.calls.filter((call) =>
        String(call[0]).includes(testCase.expectedMessage),
      ).length,
      requestedTokens: postGraphqlMock.mock.calls.map(
        (call) => call[0].ghToken,
      ),
      logFileExists: await logFileExists(),
    });
  }
  expect(outcomes).toEqual(
    graphqlFailureCases.map((testCase) => ({
      name: testCase.name,
      result: {
        appendedCount: 0,
        stoppedForRateLimit: false,
        pendingIssueUrls: [issueUrl],
      },
      pendingUrls: [issueUrl],
      matchingLogCount: 1,
      requestedTokens: [ghToken],
      logFileExists: false,
    })),
  );
});

test('a successful fetch appends its status transitions to the log and clears the pending state', async () => {
  postGraphqlMock.mockResolvedValueOnce({
    data: timelineData(4990, successNodes),
  });

  const result = await createRecorder({}).recordChangedIssueUrls({
    candidateIssueUrls: [issueUrl],
    issues: issueSnapshotsOf([issueUrl]),
    projectId,
  });

  expect(result).toEqual({
    appendedCount: 2,
    stoppedForRateLimit: false,
    pendingIssueUrls: [],
  });
  expect(await readLogRecords()).toEqual([
    {
      issueUrl,
      fromStatus: 'Awaiting Owner',
      toStatus: 'Preparation',
      transitionedAt: '2026-01-05T10:00:00Z',
    },
    {
      issueUrl,
      fromStatus: 'Preparation',
      toStatus: 'Awaiting Owner',
      transitionedAt: '2026-01-05T11:00:00Z',
    },
  ]);
  expect(await readSyncStatePendingUrls()).toEqual([]);
});

test('only transitions of this project are appended and transitions of another project are excluded', async () => {
  postGraphqlMock.mockResolvedValueOnce({
    data: timelineData(4990, [
      {
        createdAt: '2026-01-05T10:00:00Z',
        previousStatus: 'Awaiting Owner',
        status: 'Preparation',
        project: { id: projectId },
      },
      {
        createdAt: '2026-01-05T11:00:00Z',
        previousStatus: 'Preparation',
        status: 'Awaiting Owner',
        project: { id: otherProjectId },
      },
    ]),
  });

  const result = await createRecorder({}).recordChangedIssueUrls({
    candidateIssueUrls: [issueUrl],
    issues: issueSnapshotsOf([issueUrl]),
    projectId,
  });

  expect(result).toEqual({
    appendedCount: 1,
    stoppedForRateLimit: false,
    pendingIssueUrls: [],
  });
  expect(await readLogRecords()).toEqual([
    {
      issueUrl,
      fromStatus: 'Awaiting Owner',
      toStatus: 'Preparation',
      transitionedAt: '2026-01-05T10:00:00Z',
    },
  ]);
  expect(await readSyncStatePendingUrls()).toEqual([]);
});

test('when the remaining GraphQL requests fall below the floor, the remaining issues are left pending', async () => {
  postGraphqlMock.mockResolvedValueOnce({
    data: timelineData(4990, successNodes),
  });

  const result = await createRecorder({
    rateLimitFloor: 5000,
  }).recordChangedIssueUrls({
    candidateIssueUrls: [issueUrl, otherIssueUrl],
    issues: issueSnapshotsOf([issueUrl, otherIssueUrl]),
    projectId,
  });

  expect(result).toEqual({
    appendedCount: 2,
    stoppedForRateLimit: true,
    pendingIssueUrls: [otherIssueUrl],
  });
  expect(postGraphqlMock).toHaveBeenCalledTimes(1);
  expect(await readSyncStatePendingUrls()).toEqual([otherIssueUrl]);
});

test('a cycle that starts below the quota floor makes no timeline query and a later refilled cycle fetches pending issues', async () => {
  fetchRateLimitMock
    .mockResolvedValueOnce({
      resources: { core: { remaining: 5000 }, graphql: { remaining: 499 } },
    })
    .mockResolvedValueOnce({
      resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
    });
  postGraphqlMock
    .mockResolvedValueOnce({ data: timelineData(5000, []) })
    .mockResolvedValueOnce({ data: timelineData(5000, []) });
  const recorder = createRecorder({ rateLimitFloor: 500 });

  const firstRun = await recorder.recordChangedIssueUrls({
    candidateIssueUrls: [issueUrl, otherIssueUrl],
    issues: issueSnapshotsOf([issueUrl, otherIssueUrl]),
    projectId,
  });
  const secondRun = await recorder.recordChangedIssueUrls({
    candidateIssueUrls: [],
    issues: [],
    projectId,
  });

  expect({
    firstRun,
    secondRun,
    timelineQueryCount: postGraphqlMock.mock.calls.length,
    pendingUrls: await readSyncStatePendingUrls(),
  }).toEqual({
    firstRun: {
      appendedCount: 0,
      stoppedForRateLimit: true,
      pendingIssueUrls: [issueUrl, otherIssueUrl],
    },
    secondRun: {
      appendedCount: 0,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
    },
    timelineQueryCount: 2,
    pendingUrls: [],
  });
});

test('an unreadable quota lets the recorder query the timeline', async () => {
  fetchRateLimitMock.mockResolvedValueOnce({ invalid: true });
  postGraphqlMock.mockResolvedValueOnce({ data: timelineData(5000, []) });

  const result = await createRecorder({
    rateLimitFloor: 500,
  }).recordChangedIssueUrls({
    candidateIssueUrls: [issueUrl],
    issues: issueSnapshotsOf([issueUrl]),
    projectId,
  });

  expect({
    result,
    timelineQueryCount: postGraphqlMock.mock.calls.length,
  }).toEqual({
    result: {
      appendedCount: 0,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
    },
    timelineQueryCount: 1,
  });
});
