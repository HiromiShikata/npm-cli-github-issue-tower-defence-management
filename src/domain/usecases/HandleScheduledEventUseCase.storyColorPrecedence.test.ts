import { mock } from 'jest-mock-extended';
import { HandleScheduledEventUseCase } from './HandleScheduledEventUseCase';
import { ChangeStatusByStoryColorUseCase } from './ChangeStatusByStoryColorUseCase';
import { UpdateIssueStatusByLabelUseCase } from './UpdateIssueStatusByLabelUseCase';
import type { Issue } from '../entities/Issue';
import type { FieldOption, Project } from '../entities/Project';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import type { IssueRepository } from './adapter-interfaces/IssueRepository';

type Dependencies = ConstructorParameters<typeof HandleScheduledEventUseCase>;

const makeDependency = <Index extends keyof Dependencies>(
  index: Index,
): Dependencies[Index] => {
  void index;
  return mock<Dependencies[Index]>();
};

const disabledStory: FieldOption = {
  id: 'disabled-story',
  name: 'Disabled story',
  color: 'GRAY',
  description: '',
};

const project: Project = {
  id: 'project',
  url: 'https://github.com/orgs/org/projects/1',
  databaseId: 1,
  name: 'Project',
  status: {
    name: 'Status',
    fieldId: 'status',
    statuses: [
      {
        id: 'awaiting-workspace',
        name: 'Awaiting Workspace',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'todo-by-human',
        name: 'Todo by human',
        color: 'BLUE',
        description: '',
      },
      { id: 'icebox', name: 'Icebox', color: 'GRAY', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story',
    databaseId: 2,
    stories: [disabledStory],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const makeIssue = (): Issue => ({
  nameWithOwner: 'org/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: 'Disabled story',
  storyOptionId: 'disabled-story',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/org/repo/issues/1',
  assignees: ['manager'],
  labels: ['status:todo-by-human'],
  org: 'org',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2024-01-01T00:00:00Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const makeUseCase = (issue: Issue, issueRepository: IssueRepository) => {
  const dependencies: Dependencies = [
    makeDependency(0),
    makeDependency(1),
    makeDependency(2),
    makeDependency(3),
    makeDependency(4),
    makeDependency(5),
    makeDependency(6),
    makeDependency(7),
    makeDependency(8),
    makeDependency(9),
    makeDependency(10),
    makeDependency(11),
    makeDependency(12),
    makeDependency(13),
    makeDependency(14),
    makeDependency(15),
    makeDependency(16),
    makeDependency(17),
    makeDependency(18),
    makeDependency(19),
    makeDependency(20),
    makeDependency(21),
    makeDependency(22),
    makeDependency(23),
    makeDependency(24),
    makeDependency(25),
    makeDependency(26),
    makeDependency(27),
    makeDependency(28),
    makeDependency(29),
    makeDependency(30),
    makeDependency(31),
    makeDependency(32),
    makeDependency(33),
    makeDependency(34),
  ];
  for (const dependency of dependencies.slice(0, 24)) {
    if (
      dependency !== null &&
      dependency !== undefined &&
      'run' in dependency &&
      typeof dependency.run === 'function'
    ) {
      dependency.run = jest.fn().mockResolvedValue(undefined);
    }
  }
  dependencies[5].removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue =
    jest.fn().mockResolvedValue(undefined);
  dependencies[16].run = jest.fn().mockResolvedValue({
    rotationOrder: null,
    launchedWorkerCount: 0,
  });
  if (dependencies[24] !== null) {
    dependencies[24].run = jest.fn().mockResolvedValue(undefined);
  }
  if (dependencies[25] !== null) {
    dependencies[25].run = jest.fn().mockResolvedValue(undefined);
  }
  issueRepository.get = jest.fn().mockResolvedValue(issue);
  issueRepository.getIssueOrPullRequestComments = jest
    .fn()
    .mockResolvedValue([]);
  issueRepository.createComment = jest.fn().mockResolvedValue(undefined);
  issueRepository.updateStatus = jest
    .fn()
    .mockImplementation(
      async (_project: Project, targetIssue: Issue, statusId: string) => {
        const status = project.status.statuses.find(
          ({ id }) => id === statusId,
        );
        targetIssue.status = status?.name ?? null;
      },
    );
  issueRepository.removeLabel = jest
    .fn()
    .mockImplementation(async (targetIssue: Issue, label: string) => {
      targetIssue.labels = targetIssue.labels.filter(
        (issueLabel: string) => issueLabel !== label,
      );
    });
  dependencies[9] = new ChangeStatusByStoryColorUseCase(
    mock<Dependencies[29]>(),
    issueRepository,
    async () => undefined,
  );
  dependencies[14] = new UpdateIssueStatusByLabelUseCase(issueRepository);
  return new HandleScheduledEventUseCase(...dependencies);
};

describe('HandleScheduledEventUseCase story-colour precedence', () => {
  it('lets the status label win over the disabled-story Icebox write in a non-slow run', async () => {
    const issue = makeIssue();
    const issueRepository = mock<IssueRepository>();
    const useCase = makeUseCase(issue, issueRepository);
    const storyObjectMap: StoryObjectMap = new Map([
      [
        'disabled-story',
        {
          story: disabledStory,
          storyIssue: null,
          issues: [issue],
        },
      ],
    ]);

    await useCase.runEachUseCases(
      {
        projectName: 'project',
        org: 'org',
        projectUrl: 'https://github.com/org/repo',
        manager: 'manager',
        workingReport: {
          repo: 'repo',
          members: ['manager'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/1',
        },
        urlOfStoryView: 'https://github.com/org/repo/issues',
        disabled: false,
      },
      project,
      [issue],
      false,
      [],
      storyObjectMap,
      false,
      new Date('2024-01-01T00:10:00Z'),
    );

    expect(issue.status).toBe('Todo by human');
    expect(issue.labels).not.toContain('status:todo-by-human');
    expect(issueRepository.updateStatus).not.toHaveBeenCalledWith(
      project,
      issue,
      'icebox',
    );
  });

  it('lets the status label win over the disabled-story Icebox write in a slow-sweep run', async () => {
    const issue = makeIssue();
    const issueRepository = mock<IssueRepository>();
    const useCase = makeUseCase(issue, issueRepository);
    const storyObjectMap: StoryObjectMap = new Map([
      [
        'disabled-story',
        {
          story: disabledStory,
          storyIssue: null,
          issues: [issue],
        },
      ],
    ]);

    await useCase.runEachUseCases(
      {
        projectName: 'project',
        org: 'org',
        projectUrl: 'https://github.com/org/repo',
        manager: 'manager',
        workingReport: {
          repo: 'repo',
          members: ['manager'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/1',
        },
        urlOfStoryView: 'https://github.com/org/repo/issues',
        disabled: false,
      },
      project,
      [issue],
      false,
      [],
      storyObjectMap,
      true,
      new Date('2024-01-01T00:10:00Z'),
    );

    expect(issue.status).toBe('Todo by human');
    expect(issue.labels).not.toContain('status:todo-by-human');
    expect(issueRepository.updateStatus).not.toHaveBeenCalledWith(
      project,
      issue,
      'icebox',
    );
  });
});
