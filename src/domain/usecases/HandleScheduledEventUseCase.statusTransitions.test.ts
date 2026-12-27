import { mock } from 'jest-mock-extended';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import {
  type ChangedIssueStatusTransitionRecorder,
  HandleScheduledEventUseCase,
} from './HandleScheduledEventUseCase';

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

const previousIssues: Issue[] = [
  makeIssue(1, 'Preparation'),
  makeIssue(2, 'Awaiting Owner'),
];

const currentIssues: Issue[] = [
  makeIssue(1, 'Preparation'),
  makeIssue(2, 'Preparation'),
  makeIssue(3, 'Awaiting Owner'),
];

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

const makeUseCase = (
  recorder: ChangedIssueStatusTransitionRecorder | null,
  cachedIssues: Issue[],
  refreshedIssues: Issue[],
) => {
  const closedStoryIssueReopenUseCase = mock<Dependencies[28]>();
  const dateRepository = mock<Dependencies[29]>();
  const projectRepository = mock<Dependencies[31]>();
  const issueRepository = mock<Dependencies[32]>();
  projectRepository.findProjectIdByUrl.mockResolvedValue(projectId);
  dateRepository.now.mockResolvedValue(new Date('2026-01-05T10:00:00Z'));
  issueRepository.readCachedIssues.mockResolvedValue({
    issues: cachedIssues,
    lastFetchedAt: '2026-01-05T09:00:00Z',
  });
  issueRepository.getAllIssues.mockResolvedValue({
    issues: refreshedIssues,
    project,
    cacheUsed: false,
  });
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
    recorder,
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

  test('records exactly the urls of the refreshed issues whose status changed or that the cache did not hold', async () => {
    const recordedInputs: RecorderInput[] = [];
    const { useCase } = makeUseCase(
      recordingRecorder(recordedInputs),
      previousIssues,
      currentIssues,
    );

    await useCase.run(runInput);

    expect(recordedInputs).toEqual([
      expect.objectContaining({
        changedIssueUrls: [issueUrlOf(2), issueUrlOf(3)],
      }),
    ]);
  });

  test('calls the recorder once per cycle with the project id and the graphql rate limit floor', async () => {
    const recordedInputs: RecorderInput[] = [];
    const { useCase } = makeUseCase(
      recordingRecorder(recordedInputs),
      previousIssues,
      currentIssues,
    );

    await useCase.run(runInput);

    const anyNumber: unknown = expect.any(Number);
    expect(recordedInputs).toEqual([
      {
        changedIssueUrls: [issueUrlOf(2), issueUrlOf(3)],
        projectId,
        graphqlRateLimitFloor: anyNumber,
      },
    ]);
  });

  test('a recorder that throws is logged with console.error and the cycle still returns the result it returns when the recorder succeeds', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const failing = makeUseCase(
      {
        recordChangedIssueUrls: async () => {
          throw new Error('recorder unavailable');
        },
      },
      previousIssues,
      currentIssues,
    );
    const succeeding = makeUseCase(
      recordingRecorder([]),
      previousIssues,
      currentIssues,
    );

    const resultWithFailingRecorder = await failing.useCase.run(runInput);
    const resultWithSucceedingRecorder = await succeeding.useCase.run(runInput);

    expect(resultWithFailingRecorder).not.toBeNull();
    expect(resultWithFailingRecorder).toEqual(resultWithSucceedingRecorder);
    expect(failing.closedStoryIssueReopenUseCase.run).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('recorder unavailable'),
    );
  });
});
