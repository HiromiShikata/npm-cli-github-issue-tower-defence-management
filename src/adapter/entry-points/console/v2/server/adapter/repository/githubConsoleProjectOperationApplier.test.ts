import type { Project } from '../../../../../../../domain/entities/Project';
import type { ConsoleTimeTrackingSettings } from '../../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';
import type { ConsoleOperation } from '../../domain/consoleOperation';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { Issue } from '../../../../../../../domain/entities/Issue';
import { consoleOperationDispatcher } from '../../usecase/consoleOperationDispatcher';
import type { ConsoleOperationKindApplier } from '../../usecase/adapter-interface/consoleOperationApplier';
import {
  createGithubConsoleProjectOperationApplier,
  type ConsoleProjectOperationApplierDependencies,
} from './githubConsoleProjectOperationApplier';

const projectWithStories = (
  storyOptions: NonNullable<Project['story']>['stories'],
): Project => ({
  id: 'project-id',
  url: 'https://github.com/orgs/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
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
    stories: storyOptions,
    workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
  },
});

const stories: NonNullable<Project['story']>['stories'] = [
  { id: 'story-a', name: 'Alpha', color: 'BLUE', description: '' },
  { id: 'story-b', name: 'Beta', color: 'RED', description: 'old' },
  { id: 'story-c', name: 'Gamma', color: 'GREEN', description: '' },
];

const storyIssue = (
  story: NonNullable<Project['story']>['stories'][number],
  url: string,
): Issue => ({
  nameWithOwner: 'org/repo',
  number: 1,
  title: story.name,
  state: 'OPEN',
  status: null,
  story: story.name,
  storyOptionId: story.id,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url,
  assignees: [],
  labels: ['story'],
  org: 'org',
  repo: 'repo',
  body: '',
  itemId: `item-${story.id}`,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const operation = (
  kind: ConsoleOperation['kind'],
  value?: ConsoleOperation['value'],
): ConsoleOperation => ({
  operationId: `operation-${kind}`,
  kind,
  projectItemId: null,
  ...(value === undefined ? {} : { value }),
});

type ProjectRepositoryFake = {
  getProject: jest.MockedFunction<ProjectRepository['getProject']>;
  updateStoryList: jest.MockedFunction<ProjectRepository['updateStoryList']>;
};

type IssueRepositoryFake = {
  [
    methodName in keyof Pick<
      IssueRepository,
      | 'updateStoryOptionColor'
      | 'getStoryObjectMap'
      | 'getAllIssues'
      | 'updateIssue'
      | 'closeIssueByUrl'
      | 'clearProjectField'
    >
  ]: jest.MockedFunction<IssueRepository[methodName]>;
};

type TestDependencies = Omit<
  ConsoleProjectOperationApplierDependencies,
  | 'resolveProjectRepository'
  | 'resolveContentRepository'
  | 'projectReadmeGateway'
  | 'onProjectStoriesChanged'
> & {
  resolveProjectRepository: jest.MockedFunction<
    (projectUrl: string) => ProjectRepositoryFake
  >;
  resolveContentRepository: jest.MockedFunction<
    (issueUrl: string) => IssueRepositoryFake
  >;
  projectReadmeGateway: {
    fetchReadme: jest.MockedFunction<
      (project: Project) => Promise<string | null>
    >;
    updateReadme: jest.MockedFunction<
      (project: Project, readme: string) => Promise<void>
    >;
  };
  onProjectStoriesChanged: jest.MockedFunction<
    ConsoleProjectOperationApplierDependencies['onProjectStoriesChanged']
  >;
};

const makeDependencies = (
  project: Project | null = projectWithStories(stories),
): TestDependencies => {
  const projectRepository: ProjectRepositoryFake = {
    getProject: jest.fn(async (_projectId: string) => project),
    updateStoryList: jest.fn(
      async (
        _projectId: Project,
        _stories: Parameters<ProjectRepository['updateStoryList']>[1],
      ) => project?.story?.stories ?? [],
    ),
  };
  const issueRepository: IssueRepositoryFake = {
    updateStoryOptionColor: jest.fn(
      async (_project, _optionId, _color) => undefined,
    ),
    getStoryObjectMap: jest.fn(async (_project) => new Map()),
    getAllIssues: jest.fn(async (_projectId: string, _options) => ({
      issues: [],
      project: project ?? projectWithStories([]),
      cacheUsed: false,
    })),
    updateIssue: jest.fn(async (_issue) => undefined),
    closeIssueByUrl: jest.fn(async (_url: string, _reason) => undefined),
    clearProjectField: jest.fn(async (_project, _fieldId, _issue) => undefined),
  };
  const timerSettings: ConsoleTimeTrackingSettings = {
    timerMode: true,
    projectMinutes: { acme: 15 },
  };
  return {
    resolveProject: jest.fn(async (projectCode: string) =>
      projectCode === 'acme' ? project : null,
    ),
    isProjectCodeConfigured: jest.fn(
      (projectCode: string) => projectCode === 'acme',
    ),
    resolveProjectRepository: jest.fn(
      (_projectUrl: string) => projectRepository,
    ),
    resolveContentRepository: jest.fn((_issueUrl: string) => issueRepository),
    repositoryNameWithOwner: 'owner/repository',
    projectReadmeGateway: {
      fetchReadme: jest.fn(
        async (_project) =>
          '<details><summary>config</summary>maximumPreparingIssuesCount: 3</details>',
      ),
      updateReadme: jest.fn(async (_project, _readme) => undefined),
    },
    timerSettingsStore: {
      read: jest.fn(() => timerSettings),
      write: jest.fn(),
    },
    onProjectStoriesChanged: jest.fn(
      async (_projectCode: string, _project: Project) => undefined,
    ),
  };
};

describe('createGithubConsoleProjectOperationApplier apply', () => {
  it('implements the shared console operation kind applier contract', () => {
    const applier: ConsoleOperationKindApplier =
      createGithubConsoleProjectOperationApplier(makeDependencies());

    expect(applier.kinds).toEqual([
      'StoryAdd',
      'StoryRename',
      'StoryColor',
      'StoryDescription',
      'StoryReorder',
      'StorySortByColor',
      'DeleteStory',
      'TimerSettings',
      'ProjectMaximumPreparingIssues',
    ]);
  });

  it('routes StoryAdd through the console operation dispatcher', async () => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    const apply = jest
      .spyOn(applier, 'apply')
      .mockResolvedValue({ kind: 'applied' });
    const dispatcher = consoleOperationDispatcher([applier]);
    const requested = operation('StoryAdd', {
      kind: 'StoryAdd',
      storyName: 'New',
      color: 'BLUE',
    });

    await expect(dispatcher.apply('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
    expect(apply).toHaveBeenCalledWith('acme', requested);
    expect(dispatcher.supports('Timer')).toBe(false);
  });

  it.each([
    {
      name: 'unknown project',
      dependencies: makeDependencies(null),
      operation: operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: 'New',
        color: 'BLUE',
      }),
      expected: { kind: 'rejected', reason: 'projectNotConfigured' },
    },
    {
      name: 'missing story field',
      dependencies: makeDependencies({
        ...projectWithStories(stories),
        story: null,
      }),
      operation: operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: 'New',
        color: 'BLUE',
      }),
      expected: { kind: 'rejected', reason: 'storyFieldMissing' },
    },
    {
      name: 'missing story option',
      dependencies: makeDependencies(),
      operation: operation('StoryRename', {
        kind: 'StoryRename',
        storyOptionId: 'missing',
        newName: 'New',
      }),
      expected: { kind: 'rejected', reason: 'storyOptionNotFound' },
    },
    {
      name: 'move past the end',
      dependencies: makeDependencies(),
      operation: operation('StoryReorder', {
        kind: 'StoryReorder',
        storyOptionId: 'story-a',
        direction: 'up',
        targetStoryOptionId: null,
      }),
      expected: { kind: 'rejected', reason: 'storyMoveNotPossible' },
    },
    {
      name: 'workflow story deletion',
      dependencies: makeDependencies(),
      operation: operation('DeleteStory', {
        kind: 'DeleteStory',
        storyOptionId: 'workflow-id',
      }),
      expected: {
        kind: 'rejected',
        reason: 'workflowManagementStoryNotDeletable',
      },
    },
    {
      name: 'missing value',
      dependencies: makeDependencies(),
      operation: operation('StoryAdd'),
      expected: { kind: 'rejected', reason: 'operationValueInvalid' },
    },
    {
      name: 'empty required value',
      dependencies: makeDependencies(),
      operation: operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: '',
        color: 'BLUE',
      }),
      expected: { kind: 'rejected', reason: 'operationValueInvalid' },
    },
    {
      name: 'unsupported kind',
      dependencies: makeDependencies(),
      operation: operation('Status', {
        kind: 'Status',
        statusName: 'Todo',
        commentBody: null,
      }),
      expected: { kind: 'unsupportedKind', operationKind: 'Status' },
    },
  ])('$name', async ({ dependencies, operation: requested, expected }) => {
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    const outcome = await applier.apply('acme', requested);
    expect(outcome).toEqual(expected);
  });

  it('applies story writes and reports the changed project', async () => {
    const dependencies = makeDependencies();
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    const outcome = await applier.apply(
      'acme',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'new description',
      }),
    );

    expect(outcome).toEqual({ kind: 'applied' });
    const callbackProject =
      dependencies.onProjectStoriesChanged.mock.calls[0]?.[1];
    expect(dependencies.onProjectStoriesChanged).toHaveBeenCalledWith(
      'acme',
      callbackProject,
    );
    expect(callbackProject?.story?.stories).toEqual(expect.any(Array));
  });

  it('resolves story issue operations through the configured repository', async () => {
    const dependencies = makeDependencies();
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await applier.apply(
      'acme',
      operation('StoryRename', {
        kind: 'StoryRename',
        storyOptionId: 'story-a',
        newName: 'Renamed',
      }),
    );

    expect(dependencies.resolveContentRepository).toHaveBeenCalledWith(
      'https://github.com/owner/repository/issues/0',
    );
  });

  it.each([
    [
      'StoryAdd',
      operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: 'Delta',
        color: 'BLUE',
      }),
    ],
    [
      'StoryRename',
      operation('StoryRename', {
        kind: 'StoryRename',
        storyOptionId: 'story-a',
        newName: 'Renamed',
      }),
    ],
    [
      'StoryDescription',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'changed',
      }),
    ],
  ])('applies %s with the requested write', async (_name, requested) => {
    const dependencies = makeDependencies();
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    projectRepository.updateStoryList.mockImplementation(
      async (_project, updatedStories) =>
        updatedStories.map((story) => ({
          ...story,
          id: story.id ?? 'new-story',
        })),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
    expect(projectRepository.updateStoryList).toHaveBeenCalled();
    expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
  });

  it('applies StoryColor with the requested write', async () => {
    const dependencies = makeDependencies();
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(
      applier.apply(
        'acme',
        operation('StoryColor', {
          kind: 'StoryColor',
          storyOptionId: 'story-a',
          newColor: 'RED',
        }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
    expect(issueRepository.updateStoryOptionColor).toHaveBeenCalledWith(
      expect.anything(),
      'story-a',
      'RED',
    );
  });

  it.each<['up' | 'down', string | null, string[]]>([
    ['up', null, ['story-b', 'story-a', 'story-c']],
    ['down', null, ['story-a', 'story-c', 'story-b']],
    ['up', 'story-c', ['story-a', 'story-b', 'story-c']],
    ['down', 'story-a', ['story-a', 'story-b', 'story-c']],
  ])(
    'writes the exact order for StoryReorder %s',
    async (direction: 'up' | 'down', target: string | null, ids: string[]) => {
      const dependencies = makeDependencies();
      const projectRepository =
        dependencies.resolveProjectRepository('project-url');
      const applier = createGithubConsoleProjectOperationApplier(dependencies);
      await applier.apply(
        'acme',
        operation('StoryReorder', {
          kind: 'StoryReorder',
          storyOptionId: 'story-b',
          direction,
          targetStoryOptionId: target,
        }),
      );
      expect(
        projectRepository.updateStoryList.mock.calls[0]?.[1].map(
          (story) => story.id,
        ),
      ).toEqual(ids);
    },
  );

  it('sorts stories and skips the write when already sorted', async () => {
    const dependencies = makeDependencies(
      projectWithStories([
        { id: 'story-a', name: 'Alpha', color: 'RED', description: '' },
        { id: 'story-b', name: 'Beta', color: 'BLUE', description: '' },
      ]),
    );
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await applier.apply(
      'acme',
      operation('StorySortByColor', { kind: 'StorySortByColor' }),
    );
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
  });

  it('rejects reorder when the moved option is absent from the live list', async () => {
    const dependencies = makeDependencies();
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    projectRepository.getProject.mockResolvedValue(projectWithStories(stories));
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(
      applier.apply(
        'acme',
        operation('StoryReorder', {
          kind: 'StoryReorder',
          storyOptionId: 'missing',
          direction: 'up',
          targetStoryOptionId: null,
        }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'storyOptionNotFound' });
  });

  it('closes the story issue found in the story object map when deleting', async () => {
    const dependencies = makeDependencies();
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    const storyIssue: Issue = {
      nameWithOwner: 'org/repo',
      number: 1,
      title: 'Beta',
      state: 'OPEN',
      status: null,
      story: 'Beta',
      storyOptionId: 'story-b',
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      dependedIssueUrls: [],
      completionDate50PercentConfidence: null,
      url: 'https://github.com/org/repo/issues/1',
      assignees: [],
      labels: ['story'],
      org: 'org',
      repo: 'repo',
      body: '',
      itemId: 'item-1',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date(0),
      author: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
    };
    issueRepository.getStoryObjectMap.mockResolvedValue(
      new Map([['story-b', { story: stories[1], storyIssue, issues: [] }]]),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(
      applier.apply(
        'acme',
        operation('DeleteStory', {
          kind: 'DeleteStory',
          storyOptionId: 'story-b',
        }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
      storyIssue.url,
      'completed',
    );
  });

  it.each([
    ['first affected task', 'https://github.com/org/repo/issues/2'],
    ['second affected task', 'https://github.com/org/repo/issues/3'],
  ])(
    'returns retryable and clears the other task when clearing the project field fails for the %s',
    async (_name, failingUrl) => {
      const dependencies = makeDependencies();
      const issueRepository =
        dependencies.resolveContentRepository('issue-url');
      const affectedTasks = [
        storyIssue(stories[1], 'https://github.com/org/repo/issues/2'),
        storyIssue(stories[1], 'https://github.com/org/repo/issues/3'),
      ];
      issueRepository.getAllIssues.mockResolvedValue({
        issues: affectedTasks,
        project: projectWithStories(stories),
        cacheUsed: false,
      });
      issueRepository.getStoryObjectMap.mockResolvedValue(
        new Map([
          [
            'story-b',
            {
              story: stories[1],
              storyIssue: storyIssue(
                stories[1],
                'https://github.com/org/repo/issues/1',
              ),
              issues: affectedTasks,
            },
          ],
        ]),
      );
      issueRepository.clearProjectField.mockImplementation(
        async (_project, _fieldId, issue) => {
          if (issue.url === failingUrl) throw new Error('clear failed');
        },
      );
      const applier = createGithubConsoleProjectOperationApplier(dependencies);

      await expect(
        applier.apply(
          'acme',
          operation('DeleteStory', {
            kind: 'DeleteStory',
            storyOptionId: 'story-b',
          }),
        ),
      ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
      expect(issueRepository.clearProjectField).toHaveBeenCalledTimes(2);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        expect.anything(),
        'story-field',
        expect.objectContaining({
          url: 'https://github.com/org/repo/issues/2',
        }),
      );
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        expect.anything(),
        'story-field',
        expect.objectContaining({
          url: 'https://github.com/org/repo/issues/3',
        }),
      );
    },
  );

  it('returns retryable when closing the story fails and retries the close', async () => {
    const dependencies = makeDependencies();
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    const storyIssueToClose = storyIssue(
      stories[1],
      'https://github.com/org/repo/issues/1',
    );
    issueRepository.getStoryObjectMap.mockResolvedValue(
      new Map([
        [
          'story-b',
          { story: stories[1], storyIssue: storyIssueToClose, issues: [] },
        ],
      ]),
    );
    issueRepository.closeIssueByUrl.mockRejectedValueOnce(
      new Error('close failed'),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    const requested = operation('DeleteStory', {
      kind: 'DeleteStory',
      storyOptionId: 'story-b',
    });

    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'retryable',
      reason: 'githubRequestFailed',
    });
    expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
    expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(2);
    expect(issueRepository.closeIssueByUrl).toHaveBeenLastCalledWith(
      storyIssueToClose.url,
      'completed',
    );
  });

  it('returns retryable when renaming the story title fails', async () => {
    const dependencies = makeDependencies();
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    const storyIssueToRename = storyIssue(
      stories[0],
      'https://github.com/org/repo/issues/1',
    );
    issueRepository.getStoryObjectMap.mockResolvedValue(
      new Map([
        [
          'story-a',
          { story: stories[0], storyIssue: storyIssueToRename, issues: [] },
        ],
      ]),
    );
    issueRepository.updateIssue.mockRejectedValue(
      new Error('title update failed'),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(
      applier.apply(
        'acme',
        operation('StoryRename', {
          kind: 'StoryRename',
          storyOptionId: 'story-a',
          newName: 'Renamed',
        }),
      ),
    ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
    expect(issueRepository.updateIssue).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Renamed' }),
    );
  });

  it('updates the README with the exact maximum-preparing-issues text', async () => {
    const dependencies = makeDependencies();
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await applier.apply(
      'acme',
      operation('ProjectMaximumPreparingIssues', {
        kind: 'ProjectMaximumPreparingIssues',
        maximumPreparingIssuesCount: 8,
      }),
    );
    expect(dependencies.projectReadmeGateway.updateReadme).toHaveBeenCalledWith(
      expect.anything(),
      '<details><summary>config</summary>\nmaximumPreparingIssuesCount: 8\n</details>',
    );
  });

  it('writes timer settings exactly', async () => {
    const dependencies = makeDependencies();
    const value: Extract<ConsoleOperation['value'], { kind: 'TimerSettings' }> =
      {
        kind: 'TimerSettings',
        timerMode: false,
        projectMinutes: { acme: 30 },
      };
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await applier.apply('acme', operation('TimerSettings', value));
    expect(dependencies.timerSettingsStore.write).toHaveBeenCalledWith({
      timerMode: false,
      projectMinutes: { acme: 30 },
    });
  });

  it('rejects timer settings without a resolvable project', async () => {
    const dependencies = makeDependencies(null);
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await expect(
      applier.apply(
        'acme',
        operation('TimerSettings', {
          kind: 'TimerSettings',
          timerMode: true,
          projectMinutes: { acme: 10 },
        }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'projectNotConfigured' });
    expect(dependencies.timerSettingsStore.write).not.toHaveBeenCalled();
  });

  it('uses the live project rather than the resolved cached project', async () => {
    const cached = projectWithStories([
      { id: 'cached', name: 'Cached', color: 'BLUE', description: '' },
    ]);
    const live = projectWithStories([
      { id: 'live', name: 'Live', color: 'BLUE', description: '' },
    ]);
    const dependencies = makeDependencies(cached);
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    projectRepository.getProject.mockResolvedValue(live);
    projectRepository.updateStoryList.mockImplementation(
      async (_project, updatedStories) =>
        updatedStories.map((story) => ({
          ...story,
          id: story.id ?? 'new-story',
        })),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await applier.apply(
      'acme',
      operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: 'New',
        color: 'GREEN',
      }),
    );
    expect(
      projectRepository.updateStoryList.mock.calls[0]?.[1]?.map(
        (story) => story.name,
      ),
    ).toEqual(['Live', 'New']);
  });

  it.each([
    [
      'getProject returns null',
      async (dependencies: TestDependencies) => {
        dependencies
          .resolveProjectRepository('project-url')
          .getProject.mockResolvedValue(null);
      },
    ],
    [
      'updateStoryList throws',
      async (dependencies: TestDependencies) => {
        dependencies
          .resolveProjectRepository('project-url')
          .updateStoryList.mockRejectedValue(new Error('write failed'));
      },
    ],
    [
      'README update throws',
      async (dependencies: TestDependencies) => {
        dependencies.projectReadmeGateway.updateReadme.mockRejectedValue(
          new Error('write failed'),
        );
      },
    ],
  ])('returns retryable for %s', async (_name, configure) => {
    const dependencies = makeDependencies();
    await configure(dependencies);
    const errors = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const applier = createGithubConsoleProjectOperationApplier(dependencies);
      const requested =
        _name === 'README update throws'
          ? operation('ProjectMaximumPreparingIssues', {
              kind: 'ProjectMaximumPreparingIssues',
              maximumPreparingIssuesCount: 8,
            })
          : operation('StoryAdd', {
              kind: 'StoryAdd',
              storyName: 'New',
              color: 'BLUE',
            });
      await expect(applier.apply('acme', requested)).resolves.toEqual({
        kind: 'retryable',
        reason: 'githubRequestFailed',
      });
    } finally {
      errors.mockRestore();
    }
  });

  it('keeps the applied result when the story-change callback throws', async () => {
    const dependencies = makeDependencies();
    dependencies.onProjectStoriesChanged = jest.fn(
      async (_projectCode: string, _project: Project) => {
        throw new Error('callback failed');
      },
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await expect(
      applier.apply(
        'acme',
        operation('StoryDescription', {
          kind: 'StoryDescription',
          storyOptionId: 'story-a',
          description: 'x',
        }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
  });

  it('serializes concurrent story writes', async () => {
    const dependencies = makeDependencies();
    const repository = dependencies.resolveProjectRepository('project-url');
    let releaseFirstWrite: () => void = () => undefined;
    const firstWriteSettled = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    repository.updateStoryList.mockImplementationOnce(async () => {
      await firstWriteSettled;
      return stories;
    });
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    const first = applier.apply(
      'acme',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'one',
      }),
    );
    const second = applier.apply(
      'acme',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-b',
        description: 'two',
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(repository.getProject).toHaveBeenCalledTimes(1);
    releaseFirstWrite();
    await Promise.all([first, second]);
    expect(repository.getProject).toHaveBeenCalledTimes(2);
  });

  it.each([
    operation('StoryColor', {
      kind: 'StoryColor',
      storyOptionId: 'story-a',
      newColor: 'NOT_A_COLOR',
    }),
    operation('ProjectMaximumPreparingIssues', {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: -1,
    }),
    operation('ProjectMaximumPreparingIssues', {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 1.5,
    }),
    operation('TimerSettings', {
      kind: 'TimerSettings',
      timerMode: true,
      projectMinutes: { other: -1 },
    }),
  ])('rejects invalid values', async (requested) => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'rejected',
      reason: 'operationValueInvalid',
    });
  });

  it('rejects an unconfigured project code for timer settings', async () => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(
      applier.apply(
        'other',
        operation('TimerSettings', {
          kind: 'TimerSettings',
          timerMode: true,
          projectMinutes: { other: 10 },
        }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationValueInvalid' });
  });

  it.each<ConsoleOperation>([
    operation('StoryAdd', {
      kind: 'StoryAdd',
      storyName: 'Alpha',
      color: 'BLUE',
    }),
    operation('StoryRename', {
      kind: 'StoryRename',
      storyOptionId: 'story-a',
      newName: 'Alpha',
    }),
    operation('StoryColor', {
      kind: 'StoryColor',
      storyOptionId: 'story-a',
      newColor: 'BLUE',
    }),
    operation('StoryDescription', {
      kind: 'StoryDescription',
      storyOptionId: 'story-a',
      description: '',
    }),
    operation('ProjectMaximumPreparingIssues', {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 3,
    }),
    operation('TimerSettings', {
      kind: 'TimerSettings',
      timerMode: true,
      projectMinutes: { acme: 15 },
    }),
  ])('judges %s as applied when current state matches', async (requested) => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(
      applier.readApplicationState('acme', requested),
    ).resolves.toEqual({
      kind: 'applied',
    });
  });

  it('judges an already color-sorted story list as applied', async () => {
    const dependencies = makeDependencies(
      projectWithStories([
        { id: 'story-b', name: 'Beta', color: 'RED', description: 'old' },
        { id: 'story-a', name: 'Alpha', color: 'BLUE', description: '' },
        { id: 'story-c', name: 'Gamma', color: 'GREEN', description: '' },
      ]),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await expect(
      applier.readApplicationState(
        'acme',
        operation('StorySortByColor', { kind: 'StorySortByColor' }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
  });

  it.each([
    operation('StoryAdd', {
      kind: 'StoryAdd',
      storyName: 'Missing',
      color: 'BLUE',
    }),
    operation('StoryRename', {
      kind: 'StoryRename',
      storyOptionId: 'story-a',
      newName: 'Missing',
    }),
    operation('StoryColor', {
      kind: 'StoryColor',
      storyOptionId: 'story-a',
      newColor: 'RED',
    }),
    operation('StoryDescription', {
      kind: 'StoryDescription',
      storyOptionId: 'story-a',
      description: 'Missing',
    }),
    operation('StorySortByColor', { kind: 'StorySortByColor' }),
    operation('ProjectMaximumPreparingIssues', {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 4,
    }),
    operation('TimerSettings', {
      kind: 'TimerSettings',
      timerMode: false,
      projectMinutes: {},
    }),
  ])('judges a changed current state as notApplied', async (requested) => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(
      applier.readApplicationState('acme', requested),
    ).resolves.toEqual({
      kind: 'notApplied',
    });
  });

  it.each([
    operation('StoryReorder', {
      kind: 'StoryReorder',
      storyOptionId: 'story-a',
      direction: 'up',
      targetStoryOptionId: 'story-b',
    }),
    operation('StoryReorder', {
      kind: 'StoryReorder',
      storyOptionId: 'story-c',
      direction: 'down',
      targetStoryOptionId: 'story-b',
    }),
  ])('judges an adjacent reorder as applied', async (requested) => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(
      applier.readApplicationState('acme', requested),
    ).resolves.toEqual({
      kind: 'applied',
    });
  });

  it.each([
    operation('StoryReorder', {
      kind: 'StoryReorder',
      storyOptionId: 'story-b',
      direction: 'up',
      targetStoryOptionId: 'story-a',
    }),
    operation('StoryReorder', {
      kind: 'StoryReorder',
      storyOptionId: 'story-a',
      direction: 'down',
      targetStoryOptionId: 'story-c',
    }),
  ])('judges a non-adjacent reorder as notApplied', async (requested) => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(
      applier.readApplicationState('acme', requested),
    ).resolves.toEqual({
      kind: 'notApplied',
    });
  });

  it('judges reorder with an absent target as notApplied', async () => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(
      applier.readApplicationState(
        'acme',
        operation('StoryReorder', {
          kind: 'StoryReorder',
          storyOptionId: 'story-b',
          direction: 'up',
          targetStoryOptionId: 'missing',
        }),
      ),
    ).resolves.toEqual({ kind: 'notApplied' });
  });

  it('judges maximum preparing issues without a story field', async () => {
    const dependencies = makeDependencies({
      ...projectWithStories(stories),
      story: null,
    });
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await expect(
      applier.readApplicationState(
        'acme',
        operation('ProjectMaximumPreparingIssues', {
          kind: 'ProjectMaximumPreparingIssues',
          maximumPreparingIssuesCount: 3,
        }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
  });

  it.each([
    operation('StoryReorder', {
      kind: 'StoryReorder',
      storyOptionId: 'story-a',
      direction: 'up',
      targetStoryOptionId: null,
    }),
    operation('Status', {
      kind: 'Status',
      statusName: 'Todo',
      commentBody: null,
    }),
    operation('StoryAdd'),
  ])(
    'returns unreadable when the judgement has no usable current-state evidence',
    async (requested) => {
      const applier =
        createGithubConsoleProjectOperationApplier(makeDependencies());
      await expect(
        applier.readApplicationState('acme', requested),
      ).resolves.toEqual({
        kind: 'unreadable',
      });
    },
  );

  it('returns unreadable when a current-state read fails', async () => {
    const dependencies = makeDependencies();
    dependencies.resolveProject = jest.fn(async () => {
      throw new Error('read failed');
    });
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const applier = createGithubConsoleProjectOperationApplier(dependencies);
      await expect(
        applier.readApplicationState(
          'acme',
          operation('StoryAdd', {
            kind: 'StoryAdd',
            storyName: 'Alpha',
            color: 'BLUE',
          }),
        ),
      ).resolves.toEqual({ kind: 'unreadable' });
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('createGithubProjectReadmeGateway', () => {
  it('passes project URL and ID and the project owner token to its functions', async () => {
    const { createGithubProjectReadmeGateway } =
      await import('./githubConsoleProjectOperationApplier');
    const fetchReadme = jest.fn(
      async (url: string, token: string) => `${url}:${token}`,
    );
    const updateReadme = jest.fn(
      async (_id: string, _readme: string, _token: string) => undefined,
    );
    const gateway = createGithubProjectReadmeGateway(
      (owner) => `token-${owner}`,
      { fetchProjectReadme: fetchReadme, updateProjectV2Readme: updateReadme },
    );
    const project = projectWithStories([]);
    await gateway.fetchReadme(project);
    await gateway.updateReadme(project, 'new readme');
    expect(fetchReadme).toHaveBeenCalledWith(project.url, 'token-acme');
    expect(updateReadme).toHaveBeenCalledWith(
      project.id,
      'new readme',
      'token-acme',
    );
  });
});
