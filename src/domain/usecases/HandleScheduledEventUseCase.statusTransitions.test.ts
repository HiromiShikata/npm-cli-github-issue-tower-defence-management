import { mock } from 'jest-mock-extended';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type {
  StatusTransitionSyncState,
  StatusTransitionSyncStateRepository,
} from './adapter-interfaces/StatusTransitionSyncStateRepository';
import {
  type ChangedIssueStatusTransitionRecorder,
  HandleScheduledEventUseCase,
} from './HandleScheduledEventUseCase';
import { RecordIssueStatusTransitionsUseCase } from './RecordIssueStatusTransitionsUseCase';

type Dependencies = ConstructorParameters<typeof HandleScheduledEventUseCase>;

type RecorderInput = Parameters<
  ChangedIssueStatusTransitionRecorder['recordChangedIssueUrls']
>[0];

const projectId = 'PVT_example_1';
const projectUrl = 'https://github.com/orgs/example-owner/projects/1';

const issueUrlOf = (issueNumber: number): string =>
  `https://github.com/example-owner/example-repo/issues/${issueNumber}`;

const project: Project = {
  id: projectId,
  url: projectUrl,
  databaseId: 1,
  name: 'Example project',
  status: {
    name: 'Status',
    fieldId: 'status',
    statuses: [
      {
        id: 'preparation',
        name: 'Preparation',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'awaiting-owner',
        name: 'Awaiting Owner',
        color: 'BLUE',
        description: '',
      },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const makeIssue = (issueNumber: number, status: string): Issue => ({
  nameWithOwner: 'example-owner/example-repo',
  number: issueNumber,
  title: `Example issue ${issueNumber}`,
  state: 'OPEN',
  status,
  story: 'Example story',
  storyOptionId: 'example-story',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: issueUrlOf(issueNumber),
  assignees: ['manager'],
  labels: [],
  org: 'example-owner',
  repo: 'example-repo',
  body: '',
  itemId: `item-${issueNumber}`,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const runInput = {
  projectName: 'example-project',
  org: 'example-owner',
  projectUrl,
  manager: 'manager',
  workingReport: {
    repo: 'example-repo',
    members: ['manager'],
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/1',
  },
  urlOfStoryView: 'https://github.com/example-owner/example-repo/issues',
  disabled: false,
};

const inMemorySyncStateRepository = (initial: StatusTransitionSyncState) => {
  let current: StatusTransitionSyncState = initial;
  const repository: StatusTransitionSyncStateRepository = {
    read: async () => current,
    write: async (state) => {
      current = state;
    },
  };
  return { repository, current: (): StatusTransitionSyncState => current };
};

const makeUseCase = (input: {
  recorder: ChangedIssueStatusTransitionRecorder;
  syncStateRepository: StatusTransitionSyncStateRepository;
  refreshed: { issues: Issue[] };
  sharedIssueCache: { issues: Issue[] };
}) => {
  const closedStoryIssueReopenUseCase = mock<Dependencies[28]>();
  const dateRepository = mock<Dependencies[29]>();
  const projectRepository = mock<Dependencies[31]>();
  const issueRepository = mock<Dependencies[32]>();
  projectRepository.findProjectIdByUrl.mockResolvedValue(projectId);
  dateRepository.now.mockResolvedValue(new Date('2026-01-05T10:00:00Z'));
  issueRepository.readCachedIssues.mockImplementation(async () => ({
    issues: input.sharedIssueCache.issues,
    lastFetchedAt: '2026-01-05T09:00:00Z',
  }));
  issueRepository.getAllIssues.mockImplementation(async () => ({
    issues: input.refreshed.issues,
    project,
    cacheUsed: false,
  }));
  const dependencies: Dependencies = [
    mock<Dependencies[0]>(),
    mock<Dependencies[1]>(),
    mock<Dependencies[2]>(),
    mock<Dependencies[3]>(),
    mock<Dependencies[4]>(),
    mock<Dependencies[5]>(),
    mock<Dependencies[6]>(),
    mock<Dependencies[7]>(),
    mock<Dependencies[8]>(),
    mock<Dependencies[9]>(),
    mock<Dependencies[10]>(),
    mock<Dependencies[11]>(),
    mock<Dependencies[12]>(),
    mock<Dependencies[13]>(),
    mock<Dependencies[14]>(),
    mock<Dependencies[15]>(),
    mock<Dependencies[16]>(),
    mock<Dependencies[17]>(),
    mock<Dependencies[18]>(),
    mock<Dependencies[19]>(),
    mock<Dependencies[20]>(),
    mock<Dependencies[21]>(),
    mock<Dependencies[22]>(),
    mock<Dependencies[23]>(),
    null,
    null,
    mock<Dependencies[26]>(),
    mock<Dependencies[27]>(),
    closedStoryIssueReopenUseCase,
    dateRepository,
    mock<Dependencies[30]>(),
    projectRepository,
    issueRepository,
    mock<Dependencies[33]>(),
    async () => undefined,
    input.recorder,
    input.syncStateRepository,
  ];
  return {
    useCase: new HandleScheduledEventUseCase(...dependencies),
    closedStoryIssueReopenUseCase,
  };
};

const recordingRecorder = (
  recordedInputs: RecorderInput[],
): ChangedIssueStatusTransitionRecorder => ({
  recordChangedIssueUrls: async (input) => {
    recordedInputs.push(input);
    return undefined;
  },
});

describe('HandleScheduledEventUseCase status transition recording', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('the recorder is called with the candidate urls that differ from the stored snapshot and with every refreshed issue', async () => {
    const recordedInputs: RecorderInput[] = [];
    const { useCase } = makeUseCase({
      recorder: recordingRecorder(recordedInputs),
      syncStateRepository: inMemorySyncStateRepository({
        pendingIssueUrls: [],
        statusByIssueUrl: {
          [issueUrlOf(1)]: { status: 'Preparation', statusEnteredAt: null },
          [issueUrlOf(2)]: { status: 'Awaiting Owner', statusEnteredAt: null },
        },
      }).repository,
      refreshed: {
        issues: [
          makeIssue(1, 'Preparation'),
          makeIssue(2, 'Preparation'),
          makeIssue(3, 'Awaiting Owner'),
        ],
      },
      sharedIssueCache: { issues: [] },
    });

    await useCase.run(runInput);

    const anyNumber: unknown = expect.any(Number);
    expect(recordedInputs).toEqual([
      {
        candidateIssueUrls: [issueUrlOf(2), issueUrlOf(3)],
        issues: [
          {
            issueUrl: issueUrlOf(1),
            status: 'Preparation',
            statusEnteredAt: null,
          },
          {
            issueUrl: issueUrlOf(2),
            status: 'Preparation',
            statusEnteredAt: null,
          },
          {
            issueUrl: issueUrlOf(3),
            status: 'Awaiting Owner',
            statusEnteredAt: null,
          },
        ],
        projectId,
        graphqlRateLimitFloor: anyNumber,
      },
    ]);
  });

  test('the recorder receives a stored URL that is absent from the refreshed issues', async () => {
    const recordedInputs: RecorderInput[] = [];
    const { useCase } = makeUseCase({
      recorder: recordingRecorder(recordedInputs),
      syncStateRepository: inMemorySyncStateRepository({
        pendingIssueUrls: [],
        statusByIssueUrl: {
          [issueUrlOf(9)]: { status: 'Done', statusEnteredAt: null },
        },
      }).repository,
      refreshed: { issues: [makeIssue(1, 'Preparation')] },
      sharedIssueCache: { issues: [] },
    });

    await useCase.run(runInput);

    expect(recordedInputs[0]?.candidateIssueUrls).toEqual([
      issueUrlOf(1),
      issueUrlOf(9),
    ]);
  });

  test('a transition another writer hides from the shared issue cache is still a candidate, because detection reads the stored snapshot', async () => {
    const recordedInputs: RecorderInput[] = [];
    const syncState = inMemorySyncStateRepository({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    });
    const recordUseCase = new RecordIssueStatusTransitionsUseCase({
      transitionRepository: {
        fetchStatusTransitionsOfIssue: async () => ({
          transitions: [],
          remainingGraphqlRequestCount: 4000,
        }),
      },
      transitionLog: {
        readAll: async () => [],
        append: async () => undefined,
      },
      syncStateRepository: syncState.repository,
      rateLimitRepository: {
        getRemainingRequestCount: async () => null,
      },
    });
    const recorder: ChangedIssueStatusTransitionRecorder = {
      recordChangedIssueUrls: async (input) => {
        recordedInputs.push(input);
        return recordUseCase.run(input);
      },
    };
    const refreshed = {
      issues: [makeIssue(1, 'Preparation'), makeIssue(2, 'Awaiting Owner')],
    };
    const sharedIssueCache = { issues: refreshed.issues };
    const { useCase } = makeUseCase({
      recorder,
      syncStateRepository: syncState.repository,
      refreshed,
      sharedIssueCache,
    });

    await useCase.run(runInput);

    sharedIssueCache.issues = [
      makeIssue(1, 'Preparation'),
      makeIssue(2, 'Preparation'),
    ];
    refreshed.issues = [
      makeIssue(1, 'Preparation'),
      makeIssue(2, 'Preparation'),
      makeIssue(3, 'Awaiting Owner'),
    ];
    await useCase.run(runInput);

    expect({
      candidateIssueUrlsOfEachCycle: recordedInputs.map(
        (input) => input.candidateIssueUrls,
      ),
      storedSnapshotAfterCycles: syncState.current(),
    }).toEqual({
      candidateIssueUrlsOfEachCycle: [
        [issueUrlOf(1), issueUrlOf(2)],
        [issueUrlOf(2), issueUrlOf(3)],
      ],
      storedSnapshotAfterCycles: {
        pendingIssueUrls: [],
        statusByIssueUrl: {
          [issueUrlOf(1)]: { status: 'Preparation', statusEnteredAt: null },
          [issueUrlOf(2)]: { status: 'Preparation', statusEnteredAt: null },
          [issueUrlOf(3)]: { status: 'Awaiting Owner', statusEnteredAt: null },
        },
      },
    });
  });

  test('a recorder that throws is logged with console.error and the cycle still completes with the same result as when the recorder succeeds', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const syncStateRepository = inMemorySyncStateRepository({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    }).repository;
    const refreshedIssues = [
      makeIssue(1, 'Preparation'),
      makeIssue(2, 'Awaiting Owner'),
    ];
    const failing = makeUseCase({
      recorder: {
        recordChangedIssueUrls: async () => {
          throw new Error('recorder unavailable');
        },
      },
      syncStateRepository,
      refreshed: { issues: refreshedIssues },
      sharedIssueCache: { issues: [] },
    });
    const succeeding = makeUseCase({
      recorder: recordingRecorder([]),
      syncStateRepository,
      refreshed: { issues: refreshedIssues },
      sharedIssueCache: { issues: [] },
    });

    const resultWithFailingRecorder = await failing.useCase.run(runInput);
    const resultWithSucceedingRecorder = await succeeding.useCase.run(runInput);

    expect(resultWithFailingRecorder).not.toBeNull();
    expect(resultWithFailingRecorder).toEqual(resultWithSucceedingRecorder);
    expect(failing.closedStoryIssueReopenUseCase.run).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('recorder unavailable'),
    );
  });

  test('a stored snapshot that cannot be read is logged with console.error, the recorder is not called, and the cycle still completes', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const recordedInputs: RecorderInput[] = [];
    const unreadableSyncStateRepository: StatusTransitionSyncStateRepository = {
      read: async () => {
        throw new Error('sync state unreadable');
      },
      write: async () => undefined,
    };
    const { useCase, closedStoryIssueReopenUseCase } = makeUseCase({
      recorder: recordingRecorder(recordedInputs),
      syncStateRepository: unreadableSyncStateRepository,
      refreshed: { issues: [makeIssue(1, 'Preparation')] },
      sharedIssueCache: { issues: [] },
    });

    const result = await useCase.run(runInput);

    expect(result).not.toBeNull();
    expect(recordedInputs).toEqual([]);
    expect(closedStoryIssueReopenUseCase.run).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('sync state unreadable'),
    );
  });
});
