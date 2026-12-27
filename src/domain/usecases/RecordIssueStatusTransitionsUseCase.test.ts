import type { StatusTransitionRecord } from '../entities/StatusTransition';
import { RecordIssueStatusTransitionsUseCase } from './RecordIssueStatusTransitionsUseCase';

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

const r1 = record(1, 0);
const r1Later = record(1, 1);
const r2 = record(2, 0);
const r3 = record(3, 0);

type CannedResponse =
  | { kind: 'ok'; transitions: StatusTransitionRecord[]; remaining: number }
  | { kind: 'throw' };

const ok = (
  transitions: StatusTransitionRecord[],
  remaining: number,
): CannedResponse => ({ kind: 'ok', transitions, remaining });
const fail: CannedResponse = { kind: 'throw' };

type Scenario = {
  name: string;
  changedIssueUrls: string[];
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

const scenarios: Scenario[] = [
  {
    name: 'each changed issue is fetched once in order and its records are appended',
    changedIssueUrls: [issueUrl(1), issueUrl(2)],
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
    name: 'changed issues come first, then persisted pending issues not already listed',
    changedIssueUrls: [issueUrl(2), issueUrl(3)],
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
    name: 'a changed issue listed twice is fetched once',
    changedIssueUrls: [issueUrl(1), issueUrl(1)],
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
    changedIssueUrls: [issueUrl(1)],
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
    changedIssueUrls: [issueUrl(1)],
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
    changedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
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
    changedIssueUrls: [],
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
    changedIssueUrls: [],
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
    changedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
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
    changedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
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
    changedIssueUrls: [issueUrl(1), issueUrl(2)],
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
    changedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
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
    changedIssueUrls: [issueUrl(1), issueUrl(2)],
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
    name: 'a stop keeps unfetched changed issues ahead of persisted pending issues',
    changedIssueUrls: [issueUrl(1), issueUrl(2)],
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
    changedIssueUrls: [issueUrl(1), issueUrl(2), issueUrl(3)],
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
    changedIssueUrls: [issueUrl(1)],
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

describe('RecordIssueStatusTransitionsUseCase', () => {
  test('fetches one issue per call, appends only new records, keeps failed and unfetched issues pending, and stops at the rate-limit floor', async () => {
    for (const scenario of scenarios) {
      const fetchedIssueUrls: string[] = [];
      const storedLogRecords: StatusTransitionRecord[] = [
        ...scenario.initialLogRecords,
      ];
      const writtenPendingLists: string[][] = [];
      let pendingIssueUrls: string[] = [...scenario.persistedPendingIssueUrls];
      let stateReadCount = 0;

      const useCase = new RecordIssueStatusTransitionsUseCase({
        transitionRepository: {
          fetchStatusTransitionsOfIssue: async (url: string) => {
            fetchedIssueUrls.push(url);
            const response = scenario.responses[url];
            if (response === undefined || response.kind === 'throw') {
              throw new Error(`fetch failed for ${url}`);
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
        syncStateRepository: {
          read: async () => {
            stateReadCount++;
            return { pendingIssueUrls: [...pendingIssueUrls] };
          },
          write: async (state: { pendingIssueUrls: string[] }) => {
            writtenPendingLists.push([...state.pendingIssueUrls]);
            pendingIssueUrls = [...state.pendingIssueUrls];
          },
        },
      });

      const result = await useCase.run({
        changedIssueUrls: scenario.changedIssueUrls,
        graphqlRateLimitFloor: scenario.graphqlRateLimitFloor,
        projectId,
      });

      expect({
        case: scenario.name,
        fetchedIssueUrls,
        result,
        finalLogRecords: storedLogRecords,
        stateReadCount,
        lastWrittenPendingIssueUrls:
          writtenPendingLists[writtenPendingLists.length - 1],
      }).toEqual({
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
      });
    }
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
        read: async () => ({ pendingIssueUrls: [] }),
        write: async () => undefined,
      },
    });

    const result = await useCase.run({
      changedIssueUrls: [issueUrl(1), issueUrl(2)],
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
        read: async () => ({ pendingIssueUrls: [] }),
        write: async () => undefined,
      },
    });

    await expect(
      useCase.run({
        changedIssueUrls: [issueUrl(1)],
        graphqlRateLimitFloor: 500,
        projectId,
      }),
    ).rejects.toThrow(corruptionMessage);
  });
});
