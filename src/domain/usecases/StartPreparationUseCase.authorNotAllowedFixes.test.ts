import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { SearchedIssue } from '../entities/SearchedIssue';
import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';

const sourceIssueUrl = 'https://github.com/user/repo/issues/100';
const taskUrl = 'https://github.com/example-org/example-tasks/issues/7';
const allowedAuthor = 'allowed-user';
const sourceAuthor = 'not-allowed-user';
const creatorLogin = 'example-creator';

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'user/repo',
  number: 100,
  title: 'Disallowed Author Issue',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: 'Default Story',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: sourceIssueUrl,
  assignees: ['manager'],
  labels: ['category:impl'],
  org: 'user',
  repo: 'repo',
  body: '',
  itemId: 'item-100',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2020-01-01T00:00:00Z'),
  author: sourceAuthor,
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const createSearchResult = (
  overrides: Partial<SearchedIssue> = {},
): SearchedIssue => ({
  url: taskUrl,
  org: 'example-org',
  repo: 'example-tasks',
  number: 7,
  state: 'OPEN',
  author: allowedAuthor,
  assignees: [],
  ...overrides,
});

const createTask = (overrides: Partial<Issue> = {}): Issue =>
  createIssue({
    url: taskUrl,
    org: 'example-org',
    repo: 'example-tasks',
    number: 7,
    title: 'Decide whether to handle: Disallowed Author Issue',
    author: allowedAuthor,
    body: `Source issue: ${sourceIssueUrl}`,
    ...overrides,
  });

const setup = (sourceIssue: Issue = createIssue()) => {
  const harness = createHarness([]);
  const project = {} as Project;
  harness.projectRepository.getByUrl.mockResolvedValue(project);
  harness.issueRepository.getStoryObjectMap.mockResolvedValue(
    new Map([
      [
        'Default Story',
        {
          story: {
            id: 'story',
            name: 'Default Story',
            color: 'BLUE',
            description: '',
          },
          storyIssue: null,
          issues: [sourceIssue],
        },
      ],
    ]),
  );
  harness.issueRepository.createNewIssue.mockResolvedValue(7);
  harness.issueRepository.addIssueToProject.mockResolvedValue(taskUrl);
  harness.issueRepository.removeIssueFromProject.mockResolvedValue(undefined);
  harness.issueRepository.searchIssues.mockResolvedValue([]);
  harness.issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
    creatorLogin,
  );
  harness.issueRepository.getIssueBodyByUrl.mockResolvedValue(null);
  harness.issueRepository.get.mockResolvedValue(sourceIssue);
  return { harness, project };
};

const run = (
  harness: ReturnType<typeof createHarness>,
  overrides: Partial<typeof parameters> = {},
) =>
  harness.useCase.run({
    ...parameters,
    projectUrl: 'https://github.com/user/repo',
    allowedIssueAuthors: [allowedAuthor],
    defaultTaskNameWithOwner: 'example-org/example-tasks',
    ...overrides,
  });

describe('StartPreparationUseCase author-not-allowed handoff', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps the source on the board and warns when the task creator is not allowed', async () => {
    const { harness } = setup();
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    await run(harness);

    expect(harness.issueRepository.createNewIssue).not.toHaveBeenCalled();
    expect(
      harness.issueRepository.removeIssueFromProject,
    ).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('creates a task and removes the source when the task creator is allowed', async () => {
    const { harness, project } = setup();

    await run(harness, { allowedIssueAuthors: [allowedAuthor, creatorLogin] });

    expect(harness.issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(harness.issueRepository.removeIssueFromProject).toHaveBeenCalledWith(
      project,
      sourceIssueUrl,
    );
  });

  it.each([
    {
      name: 'an open task with the exact source line by an allowed author',
      result: createSearchResult(),
      body: `Source issue: ${sourceIssueUrl}`,
      expectedCreateCount: 0,
    },
    {
      name: 'an open task that only mentions the source URL',
      result: createSearchResult(),
      body: `This mentions ${sourceIssueUrl} in prose`,
      expectedCreateCount: 1,
    },
    {
      name: 'an open task whose source URL has an extra digit',
      result: createSearchResult(),
      body: `Source issue: ${sourceIssueUrl}1`,
      expectedCreateCount: 1,
    },
    {
      name: 'a closed task with the exact source line',
      result: createSearchResult({ state: 'CLOSED' }),
      body: `Source issue: ${sourceIssueUrl}`,
      expectedCreateCount: 1,
    },
    {
      name: 'an exact-line task by an author outside the allowed list',
      result: createSearchResult({ author: sourceAuthor }),
      body: `Source issue: ${sourceIssueUrl}`,
      expectedCreateCount: 1,
    },
  ])(
    'counts only $name as an existing task',
    async ({ result, body, expectedCreateCount }) => {
      const { harness } = setup();
      harness.issueRepository.searchIssues.mockResolvedValue([result]);
      harness.issueRepository.getIssueBodyByUrl.mockResolvedValue(body);

      await run(harness, {
        allowedIssueAuthors: [allowedAuthor, creatorLogin],
      });

      expect(harness.issueRepository.getIssueBodyByUrl).toHaveBeenCalledWith(
        taskUrl,
      );
      expect(harness.issueRepository.createNewIssue).toHaveBeenCalledTimes(
        expectedCreateCount,
      );
      expect(
        harness.issueRepository.removeIssueFromProject,
      ).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      name: 'closed',
      liveIssue: createIssue({ state: 'CLOSED', isClosed: true }),
    },
    {
      name: 'status changed',
      liveIssue: createIssue({ status: 'Preparation' }),
    },
    {
      name: 'author allowed',
      liveIssue: createIssue({ author: allowedAuthor }),
    },
  ])('does nothing when the live issue is $name', async ({ liveIssue }) => {
    const { harness } = setup();
    harness.issueRepository.get.mockResolvedValue(liveIssue);

    await run(harness, { allowedIssueAuthors: [allowedAuthor, creatorLogin] });

    expect(harness.issueRepository.createNewIssue).not.toHaveBeenCalled();
    expect(
      harness.issueRepository.removeIssueFromProject,
    ).not.toHaveBeenCalled();
  });

  it('creates exactly one task across two consecutive cycles after the fake board removes the source', async () => {
    const sourceIssue = createIssue();
    const { harness } = setup(sourceIssue);
    harness.issueRepository.get
      .mockResolvedValueOnce(sourceIssue)
      .mockResolvedValue(null);

    await run(harness, { allowedIssueAuthors: [allowedAuthor, creatorLogin] });
    harness.issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
    await run(harness, { allowedIssueAuthors: [allowedAuthor, creatorLogin] });

    expect(harness.issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(
      harness.issueRepository.removeIssueFromProject,
    ).toHaveBeenCalledTimes(1);
  });
});
