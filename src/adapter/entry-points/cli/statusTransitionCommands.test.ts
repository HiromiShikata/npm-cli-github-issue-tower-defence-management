import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Issue } from '../../../domain/entities/Issue';
import type { StatusTransitionRecord } from '../../../domain/entities/StatusTransition';
import type { StatusTransitionRecorder } from '../../repositories/statusTransitionRecorder';
import type { BackfillCandidateIssue } from '../../../domain/usecases/selectBackfillIssueUrls';
import {
  backfillStatusTransitionsOfIssues,
  parseBackfillSince,
  repositoryKeysOf,
  renderStatusTransitionCsvOfFile,
  searchIssueSummariesOfRepositories,
} from './statusTransitionCommands';

const issueUrlOf = (number: number): string =>
  `https://github.com/example-owner/example-repo/issues/${number}`;

const issueOf = (input: {
  number: number;
  createdAt: Date;
  updatedAt?: Date;
  statusEnteredAt?: Date;
  isPr?: boolean;
}): Issue => ({
  nameWithOwner: 'example-owner/example-repo',
  number: input.number,
  title: `Example issue ${input.number}`,
  state: 'OPEN',
  status: 'Preparation',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: issueUrlOf(input.number),
  assignees: [],
  labels: [],
  org: 'example-owner',
  repo: 'example-repo',
  body: '',
  itemId: `example-item-${input.number}`,
  isPr: input.isPr ?? false,
  isInProgress: false,
  isClosed: false,
  createdAt: input.createdAt,
  updatedAt: input.updatedAt,
  statusEnteredAt: input.statusEnteredAt,
  author: 'example-author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

type RecorderInput = Parameters<
  StatusTransitionRecorder['recordChangedIssueUrls']
>[0];

const recorderFakeOf = (
  outcome:
    | {
        resolve: Awaited<
          ReturnType<StatusTransitionRecorder['recordChangedIssueUrls']>
        >;
      }
    | { reject: Error },
): { recorder: StatusTransitionRecorder; recordedInputs: RecorderInput[] } => {
  const recordedInputs: RecorderInput[] = [];
  return {
    recordedInputs,
    recorder: {
      recordChangedIssueUrls: async (input) => {
        recordedInputs.push(input);
        if ('reject' in outcome) {
          throw outcome.reject;
        }
        return outcome.resolve;
      },
    },
  };
};

describe('parseBackfillSince', () => {
  const invalidMessageOf = (value: string): string =>
    `--since must be a real calendar date in YYYY-MM-DD form, got: ${value}`;

  const cases: { input: string; expectedValue: string | null }[] = [
    { input: '2026-01-01', expectedValue: '2026-01-01' },
    { input: '2024-02-29', expectedValue: '2024-02-29' },
    { input: '2026-12-31', expectedValue: '2026-12-31' },
    { input: '2026-02-30', expectedValue: null },
    { input: '2025-02-29', expectedValue: null },
    { input: '2026-13-01', expectedValue: null },
    { input: '2026/01/01', expectedValue: null },
    { input: '2026-1-1', expectedValue: null },
    { input: '2026-01-01T00:00:00Z', expectedValue: null },
    { input: ' 2026-01-01', expectedValue: null },
    { input: 'yesterday', expectedValue: null },
    { input: '', expectedValue: null },
  ];

  test('accepts only real calendar dates in YYYY-MM-DD form and rejects every other input with the same message', () => {
    const outcomes = cases.map((testCase) => {
      try {
        return {
          input: testCase.input,
          outcome: parseBackfillSince(testCase.input),
        };
      } catch (error) {
        return {
          input: testCase.input,
          outcome: error instanceof Error ? error.message : String(error),
        };
      }
    });
    expect(outcomes).toEqual(
      cases.map((testCase) => ({
        input: testCase.input,
        outcome: testCase.expectedValue ?? invalidMessageOf(testCase.input),
      })),
    );
  });
});

describe('repositoryKeysOf', () => {
  test('returns cached and stored repository keys in order without duplicates', () => {
    const cases: {
      name: string;
      issueUrls: string[];
      storedIssueUrls: string[];
      expectedRepositoryKeys: string[];
    }[] = [
      {
        name: 'cached-only',
        issueUrls: [
          'https://github.com/example-org/example-repo/issues/1',
          'https://github.com/example-org/other-repo/issues/2',
        ],
        storedIssueUrls: [],
        expectedRepositoryKeys: [
          'example-org/example-repo',
          'example-org/other-repo',
        ],
      },
      {
        name: 'stored-only',
        issueUrls: [],
        storedIssueUrls: [
          'https://github.com/example-org/stored-repo/issues/3',
        ],
        expectedRepositoryKeys: ['example-org/stored-repo'],
      },
      {
        name: 'both with overlap',
        issueUrls: [
          'https://github.com/example-org/example-repo/issues/1',
          'https://github.com/example-org/example-repo/issues/2',
        ],
        storedIssueUrls: [
          'https://github.com/example-org/example-repo/issues/3',
          'https://github.com/example-org/stored-repo/issues/4',
        ],
        expectedRepositoryKeys: [
          'example-org/example-repo',
          'example-org/stored-repo',
        ],
      },
    ];

    const outcomes = cases.map((testCase) => ({
      name: testCase.name,
      repositoryKeys: repositoryKeysOf(testCase),
    }));

    expect(outcomes).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        repositoryKeys: testCase.expectedRepositoryKeys,
      })),
    );
  });

  test('throws for an invalid issue URL', () => {
    const cases = [
      {
        issueUrls: ['https://example.com/example-org/example-repo/issues/1'],
        storedIssueUrls: [],
      },
      {
        issueUrls: [],
        storedIssueUrls: ['https://github.com/example-org/example-repo/pull/1'],
      },
    ];

    for (const testCase of cases) {
      expect(() => repositoryKeysOf(testCase)).toThrow(Error);
    }
  });
});

describe('searchIssueSummariesOfRepositories', () => {
  type RoundThreeRepositorySearchInput = {
    repositoryKeys: string[];
    projectId: string;
    since: string;
    until: string;
    graphqlRateLimitFloor: number;
    initialRemainingGraphqlRequestCount: number | null;
    fetchGraphql: (query: string) => Promise<unknown>;
  };

  type RoundThreeRepositorySearchResult = {
    issues: Array<{ url: string; createdAt: string; updatedAt: string | null }>;
    graphqlCallCount: number;
    stoppedForRateLimit: boolean;
    unsearchedRepositoryKeys: string[];
    truncatedDaysByRepositoryKey: Record<string, string[]>;
    searchedIssueCountByRepositoryKey: Record<string, number>;
  };

  const searchIssueSummariesOfRepositoriesForRoundThree =
    searchIssueSummariesOfRepositories as unknown as (
      input: RoundThreeRepositorySearchInput,
    ) => Promise<RoundThreeRepositorySearchResult>;

  const pageOf = (input: {
    remaining: number;
    nodes: unknown[];
    issueCount?: number;
  }) => ({
    search: {
      issueCount: input.issueCount ?? input.nodes.length,
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: input.nodes,
    },
    rateLimit: { remaining: input.remaining },
  });

  const issueOf = (number: number, repository = 'example-repo') => ({
    url: `https://github.com/example-org/${repository}/issues/${number}`,
    createdAt: '2026-01-10T00:00:00Z',
    updatedAt: '2026-01-10T00:00:00Z',
    projectItems: { nodes: [{ project: { id: 'PVT_example_1' } }] },
  });

  const issueSummaryOf = (number: number) => ({
    url: `https://github.com/example-org/example-repo/issues/${number}`,
    createdAt: '2026-01-10T00:00:00Z',
    updatedAt: '2026-01-10T00:00:00Z',
  });

  test('passes project and day windows into each repository query and reports truncation', async () => {
    const responses = new Map([
      [
        'example-org/example-repo',
        pageOf({ remaining: 90, issueCount: 2, nodes: [issueOf(1)] }),
      ],
      [
        'example-org/other-repo',
        pageOf({ remaining: 80, nodes: [issueOf(2, 'other-repo')] }),
      ],
    ]);
    const queries: string[] = [];
    const fetchGraphql = jest.fn(async (query: string) => {
      queries.push(query);
      const repositoryKey = [...responses.keys()].find((key) =>
        query.includes(`repo:${key} is:issue`),
      );
      return responses.get(repositoryKey as string);
    });

    const result = await searchIssueSummariesOfRepositoriesForRoundThree({
      repositoryKeys: [...responses.keys()],
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-10',
      graphqlRateLimitFloor: 10,
      initialRemainingGraphqlRequestCount: null,
      fetchGraphql,
    });

    expect(result).toEqual({
      issues: [
        {
          url: 'https://github.com/example-org/example-repo/issues/1',
          createdAt: '2026-01-10T00:00:00Z',
          updatedAt: '2026-01-10T00:00:00Z',
        },
        {
          url: 'https://github.com/example-org/other-repo/issues/2',
          createdAt: '2026-01-10T00:00:00Z',
          updatedAt: '2026-01-10T00:00:00Z',
        },
      ],
      graphqlCallCount: 2,
      stoppedForRateLimit: false,
      unsearchedRepositoryKeys: [],
      truncatedDaysByRepositoryKey: {
        'example-org/example-repo': ['2026-01-10'],
      },
      searchedIssueCountByRepositoryKey: {
        'example-org/example-repo': 1,
        'example-org/other-repo': 1,
      },
    });
    expect(queries[0]).toContain(
      'repo:example-org/example-repo is:issue updated:2026-01-10..2026-01-10',
    );
    expect(queries[0]).toContain('PVT_example_1');
    expect(queries[1]).toContain(
      'repo:example-org/other-repo is:issue updated:2026-01-10..2026-01-10',
    );
  });

  test('carries quota across repositories and lists the repository left unsearched', async () => {
    const fetchGraphql = jest.fn(async () =>
      pageOf({ remaining: 9, nodes: [issueOf(1)] }),
    );
    const result = await searchIssueSummariesOfRepositoriesForRoundThree({
      repositoryKeys: ['example-org/example-repo', 'example-org/other-repo'],
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-10',
      graphqlRateLimitFloor: 10,
      initialRemainingGraphqlRequestCount: null,
      fetchGraphql,
    });

    expect(result).toEqual({
      issues: [issueSummaryOf(1)],
      graphqlCallCount: 1,
      stoppedForRateLimit: true,
      unsearchedRepositoryKeys: ['example-org/other-repo'],
      truncatedDaysByRepositoryKey: {},
      searchedIssueCountByRepositoryKey: { 'example-org/example-repo': 1 },
    });
    expect(fetchGraphql).toHaveBeenCalledTimes(1);
  });

  test('does not search repositories when the initial quota is below the floor', async () => {
    const fetchGraphql = jest.fn();
    const result = await searchIssueSummariesOfRepositoriesForRoundThree({
      repositoryKeys: ['example-org/example-repo', 'example-org/other-repo'],
      projectId: 'PVT_example_1',
      since: '2026-01-10',
      until: '2026-01-10',
      graphqlRateLimitFloor: 10,
      initialRemainingGraphqlRequestCount: 9,
      fetchGraphql,
    });

    expect(result).toEqual({
      issues: [],
      graphqlCallCount: 0,
      stoppedForRateLimit: true,
      unsearchedRepositoryKeys: [
        'example-org/example-repo',
        'example-org/other-repo',
      ],
      truncatedDaysByRepositoryKey: {},
      searchedIssueCountByRepositoryKey: {},
    });
    expect(fetchGraphql).not.toHaveBeenCalled();
  });
});

describe('renderStatusTransitionCsvOfFile', () => {
  const header =
    'day,preparationEntryCount,reEntryCount,preparationIntervalMedianMinutes,firstPreparationToHandoffMedianMinutes';

  const recordLine = (record: StatusTransitionRecord): string =>
    JSON.stringify(record);

  const issueUrl = 'https://github.com/example-owner/example-repo/issues/7';
  const firstPreparation: StatusTransitionRecord = {
    issueUrl,
    fromStatus: 'Awaiting Workspace',
    toStatus: 'Preparation',
    transitionedAt: '2026-01-05T00:00:00Z',
  };
  const awaitingOwner: StatusTransitionRecord = {
    issueUrl,
    fromStatus: 'Preparation',
    toStatus: 'Awaiting Owner',
    transitionedAt: '2026-01-05T00:30:00Z',
  };
  const backToAwaitingOwner: StatusTransitionRecord = {
    issueUrl,
    fromStatus: 'Awaiting Owner',
    toStatus: 'Preparation',
    transitionedAt: '2026-01-06T00:00:00Z',
  };
  const done: StatusTransitionRecord = {
    issueUrl,
    fromStatus: 'Preparation',
    toStatus: 'Done',
    transitionedAt: '2026-01-06T01:00:00Z',
  };

  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(
      path.join(os.tmpdir(), 'status-transition-commands-'),
    );
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const cases: {
    name: string;
    fileContent: string | null;
    expectedCsv: string;
  }[] = [
    {
      name: 'a missing file renders the header only',
      fileContent: null,
      expectedCsv: `${header}\n`,
    },
    {
      name: 'an empty file renders the header only',
      fileContent: '',
      expectedCsv: `${header}\n`,
    },
    {
      name: 'blank lines are ignored',
      fileContent: '\n   \n',
      expectedCsv: `${header}\n`,
    },
    {
      name: 'records are aggregated per UTC day in transition time order',
      fileContent: [
        recordLine(backToAwaitingOwner),
        recordLine(firstPreparation),
        recordLine(done),
        recordLine(awaitingOwner),
        '',
      ].join('\n'),
      expectedCsv: `${header}\n2026-01-05,1,0,30,30\n2026-01-06,1,1,60,\n`,
    },
  ];

  test('renders the daily summary CSV of the transition file, or the header when there is no record', async () => {
    const outcomes: { name: string; csv: string }[] = [];
    for (const [index, testCase] of cases.entries()) {
      const filePath = path.join(directory, `transitions-${index}.jsonl`);
      if (testCase.fileContent !== null) {
        await writeFile(filePath, testCase.fileContent, 'utf8');
      }
      const missingPath =
        testCase.fileContent === null
          ? path.join(directory, 'does-not-exist.jsonl')
          : filePath;
      outcomes.push({
        name: testCase.name,
        csv: await renderStatusTransitionCsvOfFile(missingPath),
      });
    }
    expect(outcomes).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        csv: testCase.expectedCsv,
      })),
    );
  });

  const invalidRecordCases: { name: string; line: string }[] = [
    {
      name: 'an object missing its fields',
      line: '{"issueUrl":"https://github.com/example-owner/example-repo/issues/7"}',
    },
    {
      name: 'a field of the wrong type',
      line: '{"issueUrl":1,"fromStatus":"Preparation","toStatus":"Done","transitionedAt":"2026-01-05T00:00:00Z"}',
    },
    {
      name: 'a JSON value that is not an object',
      line: '"just a string"',
    },
  ];

  test('a line that is not a status transition record makes the render fail with that line', async () => {
    const outcomes: { name: string; error: string }[] = [];
    for (const [index, testCase] of invalidRecordCases.entries()) {
      const filePath = path.join(directory, `invalid-${index}.jsonl`);
      await writeFile(filePath, `${testCase.line}\n`, 'utf8');
      const error = await renderStatusTransitionCsvOfFile(filePath).then(
        () => 'resolved',
        (caught: unknown) =>
          caught instanceof Error ? caught.message : String(caught),
      );
      outcomes.push({ name: testCase.name, error });
    }
    expect(outcomes).toEqual(
      invalidRecordCases.map((testCase) => ({
        name: testCase.name,
        error: `Invalid status transition record line: ${testCase.line}`,
      })),
    );
  });
});

describe('backfillStatusTransitionsOfIssues', () => {
  const since = '2026-01-05';
  const projectId = 'PVT_example_1';

  const selectionIssues: Issue[] = [
    issueOf({
      number: 1,
      createdAt: new Date('2026-01-04T23:59:59Z'),
    }),
    issueOf({
      number: 2,
      createdAt: new Date('2026-01-05T00:00:00Z'),
      statusEnteredAt: new Date('2026-01-04T08:30:00Z'),
    }),
    issueOf({
      number: 3,
      createdAt: new Date('2025-12-01T00:00:00Z'),
      updatedAt: new Date('2026-01-05T00:00:00Z'),
    }),
    issueOf({
      number: 4,
      createdAt: new Date('2025-12-01T00:00:00Z'),
      updatedAt: new Date('2026-01-04T12:00:00Z'),
    }),
    issueOf({
      number: 5,
      createdAt: new Date('2026-02-01T00:00:00Z'),
      isPr: true,
    }),
  ];

  const allIssueStatuses = [
    {
      issueUrl: issueUrlOf(1),
      status: 'Preparation',
      statusEnteredAt: null,
    },
    {
      issueUrl: issueUrlOf(2),
      status: 'Preparation',
      statusEnteredAt: '2026-01-04T08:30:00.000Z',
    },
    {
      issueUrl: issueUrlOf(3),
      status: 'Preparation',
      statusEnteredAt: null,
    },
    {
      issueUrl: issueUrlOf(4),
      status: 'Preparation',
      statusEnteredAt: null,
    },
    {
      issueUrl: issueUrlOf(5),
      status: 'Preparation',
      statusEnteredAt: null,
    },
  ];

  const canned = {
    appendedCount: 3,
    stoppedForRateLimit: false,
    pendingIssueUrls: [],
  };

  test('selects the issues created or updated on or after since, skips pull requests, passes every loaded issue status and the projectId to the recorder, and returns the recorder result', async () => {
    const { recorder, recordedInputs } = recorderFakeOf({ resolve: canned });

    const output = await backfillStatusTransitionsOfIssues({
      issues: selectionIssues,
      since,
      recorder,
      projectId,
    });

    expect({
      selectedIssueUrls: output.selectedIssueUrls,
      result: output.result,
      recordedInputs,
    }).toEqual({
      selectedIssueUrls: [issueUrlOf(2), issueUrlOf(3)],
      result: canned,
      recordedInputs: [
        {
          candidateIssueUrls: [issueUrlOf(2), issueUrlOf(3)],
          issues: allIssueStatuses,
          projectId,
        },
      ],
    });
  });

  test('when no issue qualifies, the recorder is still called once with an empty candidate list and the loaded issue statuses', async () => {
    const { recorder, recordedInputs } = recorderFakeOf({ resolve: canned });

    const output = await backfillStatusTransitionsOfIssues({
      issues: [
        issueOf({ number: 9, createdAt: new Date('2025-01-01T00:00:00Z') }),
      ],
      since,
      recorder,
      projectId,
    });

    expect({
      selectedIssueUrls: output.selectedIssueUrls,
      recordedInputs,
    }).toEqual({
      selectedIssueUrls: [],
      recordedInputs: [
        {
          candidateIssueUrls: [],
          issues: [
            {
              issueUrl: issueUrlOf(9),
              status: 'Preparation',
              statusEnteredAt: null,
            },
          ],
          projectId,
        },
      ],
    });
  });

  test('an unparseable since selects no candidate, because validation is the job of parseBackfillSince', async () => {
    const { recorder, recordedInputs } = recorderFakeOf({ resolve: canned });

    const output = await backfillStatusTransitionsOfIssues({
      issues: selectionIssues,
      since: '2026-02-30',
      recorder,
      projectId,
    });

    expect({
      selectedIssueUrls: output.selectedIssueUrls,
      recordedInputs,
    }).toEqual({
      selectedIssueUrls: [],
      recordedInputs: [
        {
          candidateIssueUrls: [],
          issues: allIssueStatuses,
          projectId,
        },
      ],
    });
  });

  test('a failure of the recorder propagates to the caller', async () => {
    const { recorder } = recorderFakeOf({
      reject: new Error('example recorder failure'),
    });

    await expect(
      backfillStatusTransitionsOfIssues({
        issues: selectionIssues,
        since,
        recorder,
        projectId,
      }),
    ).rejects.toThrow('example recorder failure');
  });

  test('includes searched issues outside the cache and lists a cached URL only once', async () => {
    const { recorder, recordedInputs } = recorderFakeOf({ resolve: canned });
    const cachedIssue = issueOf({
      number: 1,
      createdAt: new Date('2026-01-05T00:00:00Z'),
    });
    const searchedIssues: BackfillCandidateIssue[] = [
      {
        url: issueUrlOf(1),
        createdAt: '2026-01-05T00:00:00Z',
        updatedAt: '2026-01-05T00:00:00Z',
      },
      {
        url: issueUrlOf(2),
        createdAt: '2025-12-01T00:00:00Z',
        updatedAt: '2026-01-05T00:00:00Z',
      },
    ];

    const output = await backfillStatusTransitionsOfIssues({
      issues: [cachedIssue],
      searchedIssues,
      since,
      recorder,
      projectId,
    });

    expect({
      selectedIssueUrls: output.selectedIssueUrls,
      candidateIssueUrls: recordedInputs[0]?.candidateIssueUrls,
    }).toEqual({
      selectedIssueUrls: [issueUrlOf(1), issueUrlOf(2)],
      candidateIssueUrls: [issueUrlOf(1), issueUrlOf(2)],
    });
  });
});
