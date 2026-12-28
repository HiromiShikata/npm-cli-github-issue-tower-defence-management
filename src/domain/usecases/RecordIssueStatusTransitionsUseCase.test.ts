import type { StatusTransitionRecord } from '../entities/StatusTransition';
import { RecordIssueStatusTransitionsUseCase } from './RecordIssueStatusTransitionsUseCase';
import type {
  StatusTransitionSyncState,
  StatusTransitionSyncStateRepository,
} from './adapter-interfaces/StatusTransitionSyncStateRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';

type RunInput = Parameters<RecordIssueStatusTransitionsUseCase['run']>[0];
type StatusSnapshot = RunInput['issues'][number];
type StoredStatuses = StatusTransitionSyncState['statusByIssueUrl'];

const issueUrl = (issueNumber: number): string =>
  `https://github.com/example-owner/example-repo/issues/${issueNumber}`;

const projectId = 'PVT_example_1';
const otherProjectId = 'PVT_example_2';

const record = (
  issueNumber: number,
  minute: number,
): StatusTransitionRecord => ({
  issueUrl: issueUrl(issueNumber),
  fromStatus: 'Awaiting Owner',
  toStatus: 'Preparation',
  transitionedAt: `2026-01-05T10:0${minute}:00Z`,
});

const statusSnapshotOf = (
  issueNumber: number,
  status: string,
  statusEnteredAt: string | null,
): StatusSnapshot => ({
  issueUrl: issueUrl(issueNumber),
  status,
  statusEnteredAt,
});

const r1 = record(1, 0);
const r1Later = record(1, 1);
const r2 = record(2, 0);
const r3 = record(3, 0);

type CannedResponse =
  | { kind: 'ok'; transitions: StatusTransitionRecord[]; remaining: number }
  | { kind: 'throw' }
  | { kind: 'throwWith'; message: string }
  | { kind: 'throwWithStatus'; message: string; status: number };

const ok = (
  transitions: StatusTransitionRecord[],
  remaining: number,
): CannedResponse => ({ kind: 'ok', transitions, remaining });
const fail: CannedResponse = { kind: 'throw' };
const failWith = (message: string): CannedResponse => ({
  kind: 'throwWith',
  message,
});
const failWithStatus = (message: string, status: number): CannedResponse => ({
  kind: 'throwWithStatus',
  message,
  status,
});

const inMemorySyncStateRepository = (initial: StatusTransitionSyncState) => {
  let current: StatusTransitionSyncState = initial;
  const writtenStates: StatusTransitionSyncState[] = [];
  let readCount = 0;
  const repository: StatusTransitionSyncStateRepository = {
    read: async () => {
      readCount++;
      return current;
    },
    write: async (state) => {
      writtenStates.push(state);
      current = state;
    },
  };
  return {
    repository,
    writtenStates,
    readCount: (): number => readCount,
    current: (): StatusTransitionSyncState => current,
  };
};

const useCaseWith = (fixture: {
  responses: Record<string, CannedResponse>;
  initialLogRecords: StatusTransitionRecord[];
  initialState: StatusTransitionSyncState;
  rateLimitCounts?: Array<number | null>;
}) => {
  const fetchedIssueUrls: string[] = [];
  const storedLogRecords: StatusTransitionRecord[] = [
    ...fixture.initialLogRecords,
  ];
  const syncState = inMemorySyncStateRepository(fixture.initialState);
  const rateLimitCounts = [...(fixture.rateLimitCounts ?? [null])];
  const rateLimitRepository: GitHubGraphqlRateLimitRepository = {
    getRemainingRequestCount: async () => rateLimitCounts.shift() ?? null,
  };
  const useCase = new RecordIssueStatusTransitionsUseCase({
    transitionRepository: {
      fetchStatusTransitionsOfIssue: async (url: string) => {
        fetchedIssueUrls.push(url);
        const response = fixture.responses[url];
        if (response === undefined || response.kind === 'throw') {
          throw new Error(`fetch failed for ${url}`);
        }
        if (response.kind === 'throwWith') {
          throw new Error(response.message);
        }
        if (response.kind === 'throwWithStatus') {
          throw Object.assign(new Error(response.message), {
            response: { status: response.status },
          });
        }
        return {
          transitions: response.transitions,
          remainingGraphqlRequestCount: response.remaining,
        };
      },
    },
    transitionLog: {
      readAll: async () => [...storedLogRecords],
      append: async (records: StatusTransitionRecord[]) => {
        storedLogRecords.push(...records);
      },
    },
    syncStateRepository: syncState.repository,
    rateLimitRepository,
  });
  return { useCase, fetchedIssueUrls, storedLogRecords, syncState };
};

type FetchScenario = {
  name: string;
  candidateIssueUrls: string[];
  graphqlRateLimitFloor: number;
  persistedPendingIssueUrls: string[];
  initialLogRecords: StatusTransitionRecord[];
  responses: Record<string, CannedResponse>;
  expected: {
    fetchedIssueUrls: string[];
    appendedCount: number;
    stoppedForRateLimit: boolean;
    pendingIssueUrls: string[];
    finalLogRecords: StatusTransitionRecord[];
  };
};

const fetchScenarios: FetchScenario[] = [
  {
    name: 'each candidate issue is fetched once in order and its records are appended',
    candidateIssueUrls: [issueUrl(1), issueUrl(2)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: { [issueUrl(1)]: ok([r1], 4000), [issueUrl(2)]: ok([r2], 3999) },
    expected: {
      fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
      appendedCount: 2,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1, r2],
    },
  },
  {
    name: 'candidate issues come first, then persisted pending issues not already listed',
    candidateIssueUrls: [issueUrl(2), issueUrl(3)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [issueUrl(1), issueUrl(2)],
    initialLogRecords: [],
    responses: {
      [issueUrl(1)]: ok([r1], 4000),
      [issueUrl(2)]: ok([r2], 4000),
      [issueUrl(3)]: ok([r3], 4000),
    },
    expected: {
      fetchedIssueUrls: [issueUrl(2), issueUrl(3), issueUrl(1)],
      appendedCount: 3,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r2, r3, r1],
    },
  },
  {
    name: 'a candidate issue listed twice is fetched once',
    candidateIssueUrls: [issueUrl(1), issueUrl(1)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [issueUrl(1)],
    initialLogRecords: [],
    responses: { [issueUrl(1)]: ok([r1], 4000) },
    expected: {
      fetchedIssueUrls: [issueUrl(1)],
      appendedCount: 1,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1],
    },
  },
  {
    name: 'records already in the log are not appended again',
    candidateIssueUrls: [issueUrl(1)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [r1],
    responses: { [issueUrl(1)]: ok([r1, r1Later], 4000) },
    expected: {
      fetchedIssueUrls: [issueUrl(1)],
      appendedCount: 1,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1, r1Later],
    },
  },
  {
    name: 'records repeated within one fetch are appended once',
    candidateIssueUrls: [issueUrl(1)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: { [issueUrl(1)]: ok([r1, r1, r1Later], 4000) },
    expected: {
      fetchedIssueUrls: [issueUrl(1)],
      appendedCount: 2,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1, r1Later],
    },
  },
  {
    name: 'a failed fetch stays pending while the other issues still run',
    candidateIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: {
      [issueUrl(1)]: ok([r1], 4000),
      [issueUrl(2)]: fail,
      [issueUrl(3)]: ok([r3], 4000),
    },
    expected: {
      fetchedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
      appendedCount: 2,
      stoppedForRateLimit: false,
      pendingIssueUrls: [issueUrl(2)],
      finalLogRecords: [r1, r3],
    },
  },
  {
    name: 'a persisted pending issue that fails again stays pending',
    candidateIssueUrls: [],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [issueUrl(5)],
    initialLogRecords: [],
    responses: { [issueUrl(5)]: fail },
    expected: {
      fetchedIssueUrls: [issueUrl(5)],
      appendedCount: 0,
      stoppedForRateLimit: false,
      pendingIssueUrls: [issueUrl(5)],
      finalLogRecords: [],
    },
  },
  {
    name: 'a persisted pending issue that succeeds is removed from pending',
    candidateIssueUrls: [],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [issueUrl(1)],
    initialLogRecords: [],
    responses: { [issueUrl(1)]: ok([r1], 4000) },
    expected: {
      fetchedIssueUrls: [issueUrl(1)],
      appendedCount: 1,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1],
    },
  },
  {
    name: 'a remaining count of 499 with floor 500 stops before the next fetch',
    candidateIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: { [issueUrl(1)]: ok([r1], 499) },
    expected: {
      fetchedIssueUrls: [issueUrl(1)],
      appendedCount: 1,
      stoppedForRateLimit: true,
      pendingIssueUrls: [issueUrl(2), issueUrl(3)],
      finalLogRecords: [r1],
    },
  },
  {
    name: 'a remaining count of 500 with floor 500 does not stop',
    candidateIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: {
      [issueUrl(1)]: ok([r1], 500),
      [issueUrl(2)]: ok([r2], 500),
      [issueUrl(3)]: ok([r3], 500),
    },
    expected: {
      fetchedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
      appendedCount: 3,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1, r2, r3],
    },
  },
  {
    name: 'a remaining count of 501 with floor 500 does not stop',
    candidateIssueUrls: [issueUrl(1), issueUrl(2)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: {
      [issueUrl(1)]: ok([r1], 501),
      [issueUrl(2)]: ok([r2], 501),
    },
    expected: {
      fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
      appendedCount: 2,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1, r2],
    },
  },
  {
    name: 'the remaining count of the last successful fetch decides, a failure in between does not reset it',
    candidateIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: {
      [issueUrl(1)]: ok([r1], 600),
      [issueUrl(2)]: fail,
      [issueUrl(3)]: ok([r3], 10),
    },
    expected: {
      fetchedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
      appendedCount: 2,
      stoppedForRateLimit: false,
      pendingIssueUrls: [issueUrl(2)],
      finalLogRecords: [r1, r3],
    },
  },
  {
    name: 'a failure before any successful fetch does not stop the run',
    candidateIssueUrls: [issueUrl(1), issueUrl(2)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: {
      [issueUrl(1)]: fail,
      [issueUrl(2)]: ok([r2], 499),
    },
    expected: {
      fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
      appendedCount: 1,
      stoppedForRateLimit: false,
      pendingIssueUrls: [issueUrl(1)],
      finalLogRecords: [r2],
    },
  },
  {
    name: 'a stop keeps unfetched candidate issues ahead of persisted pending issues',
    candidateIssueUrls: [issueUrl(1), issueUrl(2)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [issueUrl(5)],
    initialLogRecords: [],
    responses: { [issueUrl(1)]: ok([r1], 499) },
    expected: {
      fetchedIssueUrls: [issueUrl(1)],
      appendedCount: 1,
      stoppedForRateLimit: true,
      pendingIssueUrls: [issueUrl(2), issueUrl(5)],
      finalLogRecords: [r1],
    },
  },
  {
    name: 'a stop after a failed fetch keeps the failed issue pending as well',
    candidateIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: {
      [issueUrl(1)]: fail,
      [issueUrl(2)]: ok([r2], 450),
    },
    expected: {
      fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
      appendedCount: 1,
      stoppedForRateLimit: true,
      pendingIssueUrls: [issueUrl(1), issueUrl(3)],
      finalLogRecords: [r2],
    },
  },
  {
    name: 'a remaining count under the floor after the last candidate does not report a stop',
    candidateIssueUrls: [issueUrl(1)],
    graphqlRateLimitFloor: 500,
    persistedPendingIssueUrls: [],
    initialLogRecords: [],
    responses: { [issueUrl(1)]: ok([r1], 499) },
    expected: {
      fetchedIssueUrls: [issueUrl(1)],
      appendedCount: 1,
      stoppedForRateLimit: false,
      pendingIssueUrls: [],
      finalLogRecords: [r1],
    },
  },
];

type SnapshotScenario = {
  name: string;
  candidateIssueUrls: string[];
  issues: StatusSnapshot[];
  persistedPendingIssueUrls: string[];
  persistedStatusByIssueUrl: StoredStatuses;
  responses: Record<string, CannedResponse>;
  expected: {
    pendingIssueUrls: string[];
    statusByIssueUrl: StoredStatuses;
  };
};

const snapshotScenarios: SnapshotScenario[] = [
  {
    name: 'the written state holds the status and statusEnteredAt of every given issue',
    candidateIssueUrls: [issueUrl(1), issueUrl(2)],
    issues: [
      statusSnapshotOf(1, 'Preparation', '2026-01-05T09:00:00.000Z'),
      statusSnapshotOf(2, 'Awaiting Owner', null),
    ],
    persistedPendingIssueUrls: [],
    persistedStatusByIssueUrl: {},
    responses: { [issueUrl(1)]: ok([r1], 4000), [issueUrl(2)]: ok([r2], 4000) },
    expected: {
      pendingIssueUrls: [],
      statusByIssueUrl: {
        [issueUrl(1)]: {
          status: 'Preparation',
          statusEnteredAt: '2026-01-05T09:00:00.000Z',
        },
        [issueUrl(2)]: { status: 'Awaiting Owner', statusEnteredAt: null },
      },
    },
  },
  {
    name: 'a stored status of an issue that is not in the given issues is kept',
    candidateIssueUrls: [issueUrl(1)],
    issues: [statusSnapshotOf(1, 'Preparation', null)],
    persistedPendingIssueUrls: [],
    persistedStatusByIssueUrl: {
      [issueUrl(9)]: {
        status: 'Done',
        statusEnteredAt: '2026-01-04T09:00:00.000Z',
      },
    },
    responses: { [issueUrl(1)]: ok([r1], 4000) },
    expected: {
      pendingIssueUrls: [],
      statusByIssueUrl: {
        [issueUrl(1)]: { status: 'Preparation', statusEnteredAt: null },
        [issueUrl(9)]: {
          status: 'Done',
          statusEnteredAt: '2026-01-04T09:00:00.000Z',
        },
      },
    },
  },
  {
    name: 'a stored status of an issue is replaced by the given status when its fetch succeeds',
    candidateIssueUrls: [issueUrl(1)],
    issues: [statusSnapshotOf(1, 'Preparation', null)],
    persistedPendingIssueUrls: [],
    persistedStatusByIssueUrl: {
      [issueUrl(1)]: { status: 'Awaiting Owner', statusEnteredAt: null },
    },
    responses: { [issueUrl(1)]: ok([r1], 4000) },
    expected: {
      pendingIssueUrls: [],
      statusByIssueUrl: {
        [issueUrl(1)]: { status: 'Preparation', statusEnteredAt: null },
      },
    },
  },
  {
    name: 'an issue whose fetch failed is written with its new status and stays pending',
    candidateIssueUrls: [issueUrl(1)],
    issues: [statusSnapshotOf(1, 'Preparation', null)],
    persistedPendingIssueUrls: [],
    persistedStatusByIssueUrl: {
      [issueUrl(1)]: { status: 'Awaiting Owner', statusEnteredAt: null },
    },
    responses: { [issueUrl(1)]: fail },
    expected: {
      pendingIssueUrls: [issueUrl(1)],
      statusByIssueUrl: {
        [issueUrl(1)]: { status: 'Preparation', statusEnteredAt: null },
      },
    },
  },
  {
    name: 'the given statuses are written even when the rate-limit stop leaves an issue unfetched',
    candidateIssueUrls: [issueUrl(1), issueUrl(2)],
    issues: [
      statusSnapshotOf(1, 'Preparation', null),
      statusSnapshotOf(2, 'Awaiting Owner', null),
    ],
    persistedPendingIssueUrls: [],
    persistedStatusByIssueUrl: {},
    responses: { [issueUrl(1)]: ok([r1], 499) },
    expected: {
      pendingIssueUrls: [issueUrl(2)],
      statusByIssueUrl: {
        [issueUrl(1)]: { status: 'Preparation', statusEnteredAt: null },
        [issueUrl(2)]: { status: 'Awaiting Owner', statusEnteredAt: null },
      },
    },
  },
  {
    name: 'a persisted pending issue missing from the given issues keeps its stored status',
    candidateIssueUrls: [],
    issues: [],
    persistedPendingIssueUrls: [issueUrl(5)],
    persistedStatusByIssueUrl: {
      [issueUrl(5)]: { status: 'Done', statusEnteredAt: null },
    },
    responses: { [issueUrl(5)]: fail },
    expected: {
      pendingIssueUrls: [issueUrl(5)],
      statusByIssueUrl: {
        [issueUrl(5)]: { status: 'Done', statusEnteredAt: null },
      },
    },
  },
];

const rateLimitFailureMessage = 'API rate limit exceeded for user ID 12345.';
const genericFailureMessage = 'Unexpected response from GitHub GraphQL.';

type FailureScenario = {
  name: string;
  failure: CannedResponse;
  expected: {
    stoppedForRateLimit: boolean;
    fetchedIssueUrls: string[];
    pendingIssueUrls: string[];
    finalLogRecords: StatusTransitionRecord[];
  };
};

const rateLimitStopScenario: FailureScenario = {
  name: 'a rate-limit failure stops the run for this cycle',
  failure: failWith(rateLimitFailureMessage),
  expected: {
    stoppedForRateLimit: true,
    fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
    pendingIssueUrls: [issueUrl(2), issueUrl(3)],
    finalLogRecords: [r1],
  },
};

const genericFailureContinueScenario: FailureScenario = {
  name: 'a generic failure keeps the issue pending and the run continues',
  failure: failWith(genericFailureMessage),
  expected: {
    stoppedForRateLimit: false,
    fetchedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
    pendingIssueUrls: [issueUrl(2)],
    finalLogRecords: [r1, r3],
  },
};

const httpStatusRateLimitScenarios: FailureScenario[] = [
  {
    name: 'an HTTP 429 failure stops the run for this cycle',
    failure: failWithStatus('Request failed with status code 429', 429),
    expected: {
      stoppedForRateLimit: true,
      fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
      pendingIssueUrls: [issueUrl(2), issueUrl(3)],
      finalLogRecords: [r1],
    },
  },
  {
    name: 'an HTTP 403 failure stops the run for this cycle',
    failure: failWithStatus('Request failed with status code 403', 403),
    expected: {
      stoppedForRateLimit: true,
      fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
      pendingIssueUrls: [issueUrl(2), issueUrl(3)],
      finalLogRecords: [r1],
    },
  },
  {
    name: 'an HTTP 500 failure keeps the issue pending and the run continues',
    failure: failWithStatus('Request failed with status code 500', 500),
    expected: {
      stoppedForRateLimit: false,
      fetchedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
      pendingIssueUrls: [issueUrl(2)],
      finalLogRecords: [r1, r3],
    },
  },
];

const failureScenarios: FailureScenario[] = [
  rateLimitStopScenario,
  genericFailureContinueScenario,
  ...httpStatusRateLimitScenarios,
];

const runFailureScenario = async (scenario: FailureScenario) => {
  const { useCase, fetchedIssueUrls, storedLogRecords, syncState } =
    useCaseWith({
      responses: {
        [issueUrl(1)]: ok([r1], 4000),
        [issueUrl(2)]: scenario.failure,
        [issueUrl(3)]: ok([r3], 4000),
      },
      initialLogRecords: [],
      initialState: {
        pendingIssueUrls: [],
        statusByIssueUrl: {},
      },
    });

  const result = await useCase.run({
    candidateIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
    issues: [],
    graphqlRateLimitFloor: 500,
    projectId,
  });

  return {
    fetchedIssueUrls,
    result,
    finalLogRecords: storedLogRecords,
    lastWrittenPendingIssueUrls:
      syncState.writtenStates[syncState.writtenStates.length - 1]
        ?.pendingIssueUrls,
  };
};

describe('RecordIssueStatusTransitionsUseCase', () => {
  test('fetches one issue per call, appends only new records, keeps failed and unfetched issues pending, and stops at the rate-limit floor', async () => {
    const results = [];
    for (const scenario of fetchScenarios) {
      const { useCase, fetchedIssueUrls, storedLogRecords, syncState } =
        useCaseWith({
          responses: scenario.responses,
          initialLogRecords: scenario.initialLogRecords,
          initialState: {
            pendingIssueUrls: scenario.persistedPendingIssueUrls,
            statusByIssueUrl: {},
          },
        });

      const result = await useCase.run({
        candidateIssueUrls: scenario.candidateIssueUrls,
        issues: [],
        graphqlRateLimitFloor: scenario.graphqlRateLimitFloor,
        projectId,
      });

      results.push({
        case: scenario.name,
        fetchedIssueUrls,
        result: {
          appendedCount: result.appendedCount,
          stoppedForRateLimit: result.stoppedForRateLimit,
          pendingIssueUrls: result.pendingIssueUrls,
        },
        finalLogRecords: storedLogRecords,
        stateReadCount: syncState.readCount(),
        lastWrittenPendingIssueUrls:
          syncState.writtenStates[syncState.writtenStates.length - 1]
            ?.pendingIssueUrls,
      });
    }

    expect(results).toEqual(
      fetchScenarios.map((scenario) => ({
        case: scenario.name,
        fetchedIssueUrls: scenario.expected.fetchedIssueUrls,
        result: {
          appendedCount: scenario.expected.appendedCount,
          stoppedForRateLimit: scenario.expected.stoppedForRateLimit,
          pendingIssueUrls: scenario.expected.pendingIssueUrls,
        },
        finalLogRecords: scenario.expected.finalLogRecords,
        stateReadCount: 1,
        lastWrittenPendingIssueUrls: scenario.expected.pendingIssueUrls,
      })),
    );
  });

  test('the written state holds the given issues statuses, keeps stored statuses of other issues, and keeps failed and unfetched issues pending', async () => {
    const results = [];
    for (const scenario of snapshotScenarios) {
      const { useCase, syncState } = useCaseWith({
        responses: scenario.responses,
        initialLogRecords: [],
        initialState: {
          pendingIssueUrls: scenario.persistedPendingIssueUrls,
          statusByIssueUrl: scenario.persistedStatusByIssueUrl,
        },
      });

      const result = await useCase.run({
        candidateIssueUrls: scenario.candidateIssueUrls,
        issues: scenario.issues,
        graphqlRateLimitFloor: 500,
        projectId,
      });

      const lastWrittenState =
        syncState.writtenStates[syncState.writtenStates.length - 1];
      results.push({
        case: scenario.name,
        result: { pendingIssueUrls: result.pendingIssueUrls },
        lastWrittenState: {
          pendingIssueUrls: lastWrittenState?.pendingIssueUrls,
          statusByIssueUrl: lastWrittenState?.statusByIssueUrl,
        },
      });
    }

    expect(results).toEqual(
      snapshotScenarios.map((scenario) => ({
        case: scenario.name,
        result: { pendingIssueUrls: scenario.expected.pendingIssueUrls },
        lastWrittenState: {
          pendingIssueUrls: scenario.expected.pendingIssueUrls,
          statusByIssueUrl: scenario.expected.statusByIssueUrl,
        },
      })),
    );
  });

  test('prunes a successfully fetched absent issue, but keeps failed and present issues in the written state', async () => {
    const scenarios = [
      {
        name: 'a successfully fetched issue absent from the current issues is removed',
        candidateIssueUrl: issueUrl(9),
        issues: [],
        response: ok([r1], 4000),
        expectedStatusByIssueUrl: {},
        expectedLogRecords: [r1],
      },
      {
        name: 'a failed fetch for an absent issue keeps its stored entry',
        candidateIssueUrl: issueUrl(9),
        issues: [],
        response: fail,
        expectedStatusByIssueUrl: {
          [issueUrl(9)]: { status: 'Done', statusEnteredAt: null },
        },
        expectedLogRecords: [],
      },
      {
        name: 'a present issue keeps its stored entry after a successful fetch',
        candidateIssueUrl: issueUrl(9),
        issues: [statusSnapshotOf(9, 'Preparation', null)],
        response: ok([r1], 4000),
        expectedStatusByIssueUrl: {
          [issueUrl(9)]: { status: 'Preparation', statusEnteredAt: null },
        },
        expectedLogRecords: [r1],
      },
    ];
    const outcomes = [];

    for (const scenario of scenarios) {
      const { useCase, fetchedIssueUrls, syncState, storedLogRecords } =
        useCaseWith({
          responses: { [scenario.candidateIssueUrl]: scenario.response },
          initialLogRecords: [],
          initialState: {
            pendingIssueUrls: [],
            statusByIssueUrl: {
              [issueUrl(9)]: { status: 'Done', statusEnteredAt: null },
            },
          },
        });
      await useCase.run({
        candidateIssueUrls: [scenario.candidateIssueUrl],
        issues: scenario.issues,
        graphqlRateLimitFloor: 500,
        projectId,
      });
      outcomes.push({
        case: scenario.name,
        fetchedIssueUrls,
        statusByIssueUrl:
          syncState.writtenStates[syncState.writtenStates.length - 1]
            ?.statusByIssueUrl,
        logRecords: storedLogRecords,
      });
    }

    expect(outcomes).toEqual(
      scenarios.map((scenario) => ({
        case: scenario.name,
        fetchedIssueUrls: [scenario.candidateIssueUrl],
        statusByIssueUrl: scenario.expectedStatusByIssueUrl,
        logRecords: scenario.expectedLogRecords,
      })),
    );
  });

  test('every status transition fetch of a run is scoped to the projectId given to that run', async () => {
    const fetchedProjectIds: string[] = [];
    const useCase = new RecordIssueStatusTransitionsUseCase({
      transitionRepository: {
        fetchStatusTransitionsOfIssue: async (
          _url: string,
          fetchProjectId: string,
        ) => {
          fetchedProjectIds.push(fetchProjectId);
          return { transitions: [], remainingGraphqlRequestCount: 4000 };
        },
      },
      transitionLog: {
        readAll: async () => [],
        append: async () => undefined,
      },
      syncStateRepository: {
        read: async () => ({
          pendingIssueUrls: [],
          statusByIssueUrl: {},
        }),
        write: async () => undefined,
      },
      rateLimitRepository: {
        getRemainingRequestCount: async () => null,
      },
    });

    const result = await useCase.run({
      candidateIssueUrls: [issueUrl(1), issueUrl(2)],
      issues: [],
      graphqlRateLimitFloor: 500,
      projectId: otherProjectId,
    });

    expect({ fetchedProjectIds, appendedCount: result.appendedCount }).toEqual({
      fetchedProjectIds: [otherProjectId, otherProjectId],
      appendedCount: 0,
    });
  });

  test('run rejects with the readAll error when the transition log is corrupt mid-file', async () => {
    const corruptionMessage = 'Corrupt status transition log at line 2';
    const useCase = new RecordIssueStatusTransitionsUseCase({
      transitionRepository: {
        fetchStatusTransitionsOfIssue: async () => ({
          transitions: [],
          remainingGraphqlRequestCount: 4000,
        }),
      },
      transitionLog: {
        readAll: async () => {
          throw new Error(corruptionMessage);
        },
        append: async () => undefined,
      },
      syncStateRepository: {
        read: async () => ({
          pendingIssueUrls: [],
          statusByIssueUrl: {},
        }),
        write: async () => undefined,
      },
      rateLimitRepository: {
        getRemainingRequestCount: async () => null,
      },
    });

    await expect(
      useCase.run({
        candidateIssueUrls: [issueUrl(1)],
        issues: [],
        graphqlRateLimitFloor: 500,
        projectId,
      }),
    ).rejects.toThrow(corruptionMessage);
  });

  test('a fetch failure is handled per scenario: a rate-limit failure stops the run and keeps the failed and unfetched issues pending, a generic failure keeps only the failed issue pending', async () => {
    const results = [];
    for (const scenario of failureScenarios) {
      const run = await runFailureScenario(scenario);
      results.push({
        case: scenario.name,
        fetchedIssueUrls: run.fetchedIssueUrls,
        result: {
          stoppedForRateLimit: run.result.stoppedForRateLimit,
          pendingIssueUrls: run.result.pendingIssueUrls,
        },
        finalLogRecords: run.finalLogRecords,
        lastWrittenPendingIssueUrls: run.lastWrittenPendingIssueUrls,
      });
    }

    expect(results).toEqual(
      failureScenarios.map((scenario) => ({
        case: scenario.name,
        fetchedIssueUrls: scenario.expected.fetchedIssueUrls,
        result: {
          stoppedForRateLimit: scenario.expected.stoppedForRateLimit,
          pendingIssueUrls: scenario.expected.pendingIssueUrls,
        },
        finalLogRecords: scenario.expected.finalLogRecords,
        lastWrittenPendingIssueUrls: scenario.expected.pendingIssueUrls,
      })),
    );
  });

  test('a rate-limit failure makes fetch calls only up to and including the failing candidate', async () => {
    const run = await runFailureScenario(rateLimitStopScenario);

    expect(run.fetchedIssueUrls).toHaveLength(2);
  });

  test('a cycle that starts below the floor makes no timeline query and leaves every issue pending', async () => {
    const { useCase, fetchedIssueUrls } = useCaseWith({
      responses: {
        [issueUrl(1)]: ok([r1], 4000),
        [issueUrl(2)]: ok([r2], 4000),
      },
      initialLogRecords: [],
      initialState: { pendingIssueUrls: [], statusByIssueUrl: {} },
      rateLimitCounts: [499],
    });

    const result = await useCase.run({
      candidateIssueUrls: [issueUrl(1), issueUrl(2)],
      issues: [],
      graphqlRateLimitFloor: 500,
      projectId,
    });

    expect({
      fetchedIssueUrls,
      stoppedForRateLimit: result.stoppedForRateLimit,
      pendingIssueUrls: result.pendingIssueUrls,
    }).toEqual({
      fetchedIssueUrls: [],
      stoppedForRateLimit: true,
      pendingIssueUrls: [issueUrl(1), issueUrl(2)],
    });
  });

  test('a later cycle fetches pending issues after the quota has refilled', async () => {
    const syncState = inMemorySyncStateRepository({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    });
    const fetchedIssueUrls: string[] = [];
    const rateLimitCounts = [499, 5000];
    const useCase = new RecordIssueStatusTransitionsUseCase({
      transitionRepository: {
        fetchStatusTransitionsOfIssue: async (url: string) => {
          fetchedIssueUrls.push(url);
          return {
            transitions: [],
            remainingGraphqlRequestCount: 5000,
          };
        },
      },
      transitionLog: {
        readAll: async () => [],
        append: async () => undefined,
      },
      syncStateRepository: syncState.repository,
      rateLimitRepository: {
        getRemainingRequestCount: async () => rateLimitCounts.shift() ?? null,
      },
    });

    const firstRun = await useCase.run({
      candidateIssueUrls: [issueUrl(1), issueUrl(2)],
      issues: [],
      graphqlRateLimitFloor: 500,
      projectId,
    });
    const secondRun = await useCase.run({
      candidateIssueUrls: [],
      issues: [],
      graphqlRateLimitFloor: 500,
      projectId,
    });

    expect({
      firstRun: {
        stoppedForRateLimit: firstRun.stoppedForRateLimit,
        pendingIssueUrls: firstRun.pendingIssueUrls,
      },
      secondRun: {
        stoppedForRateLimit: secondRun.stoppedForRateLimit,
        pendingIssueUrls: secondRun.pendingIssueUrls,
      },
      fetchedIssueUrls,
    }).toEqual({
      firstRun: {
        stoppedForRateLimit: true,
        pendingIssueUrls: [issueUrl(1), issueUrl(2)],
      },
      secondRun: {
        stoppedForRateLimit: false,
        pendingIssueUrls: [],
      },
      fetchedIssueUrls: [issueUrl(1), issueUrl(2)],
    });
  });

  test('an unreadable quota does not prevent fetching', async () => {
    const { useCase, fetchedIssueUrls } = useCaseWith({
      responses: { [issueUrl(1)]: ok([r1], 4000) },
      initialLogRecords: [],
      initialState: { pendingIssueUrls: [], statusByIssueUrl: {} },
      rateLimitCounts: [null],
    });

    const result = await useCase.run({
      candidateIssueUrls: [issueUrl(1)],
      issues: [],
      graphqlRateLimitFloor: 500,
      projectId,
    });

    expect({
      fetchedIssueUrls,
      stoppedForRateLimit: result.stoppedForRateLimit,
    }).toEqual({
      fetchedIssueUrls: [issueUrl(1)],
      stoppedForRateLimit: false,
    });
  });
});
