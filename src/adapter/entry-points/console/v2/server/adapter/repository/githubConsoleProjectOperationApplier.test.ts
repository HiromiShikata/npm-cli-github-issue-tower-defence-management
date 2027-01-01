import type { Project } from '../../../../../../../domain/entities/Project';
import type { ConsoleTimeTrackingSettings } from '../../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';
import type { ConsoleOperation } from '../../domain/consoleOperation';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { Issue } from '../../../../../../../domain/entities/Issue';
import { consoleOperationDispatcher } from '../../usecase/consoleOperationDispatcher';
import type { ConsoleOperationKindApplier } from '../../usecase/adapter-interface/consoleOperationApplier';
import {
  createConsoleV2StoryWriteTurn,
  runConsoleV2StoryWriteExclusively,
  type ConsoleV2StoryWriteTask,
} from './consoleV2StoryWriteQueue';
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

const flushMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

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
  let liveStories = project?.story?.stories ?? [];
  const projectRepository: ProjectRepositoryFake = {
    getProject: jest.fn(async (_projectId: string) =>
      project === null || project.story === null
        ? project
        : { ...project, story: { ...project.story, stories: liveStories } },
    ),
    updateStoryList: jest.fn(
      async (
        _projectId: Project,
        written: Parameters<ProjectRepository['updateStoryList']>[1],
      ) => {
        liveStories = written.map((story, index) => ({
          id: story.id ?? `created-option-${index}`,
          name: story.name,
          color: story.color,
          description: story.description,
        }));
        return liveStories;
      },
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
    runStoryWriteExclusively: runConsoleV2StoryWriteExclusively,
    onProjectStoriesChanged: jest.fn(
      async (_projectCode: string, _project: Project) => undefined,
    ),
  };
};

describe('createGithubConsoleProjectOperationApplier apply', () => {
  it.each([
    { name: 'undefined', value: undefined, expectedToThrow: true },
    { name: 'empty', value: '', expectedToThrow: true },
    { name: 'whitespace-only', value: '   ', expectedToThrow: true },
    { name: 'valid owner/name', value: 'owner/name', expectedToThrow: false },
  ])(
    'validates the repository name with owner at construction for $name',
    ({ value, expectedToThrow }) => {
      const dependencies = makeDependencies();
      if (value !== undefined) {
        dependencies.repositoryNameWithOwner = value;
      } else {
        Reflect.deleteProperty(dependencies, 'repositoryNameWithOwner');
      }

      const construction = () =>
        createGithubConsoleProjectOperationApplier(dependencies);

      if (expectedToThrow) {
        expect(construction).toThrow(/repository name/i);
      } else {
        expect(construction).not.toThrow();
      }
    },
  );

  it.each(['', 'missing'] as const)(
    'requires a non-empty repository name with owner at construction (%s)',
    (repositoryNameWithOwner) => {
      const dependencies = makeDependencies();
      if (repositoryNameWithOwner === 'missing') {
        Reflect.deleteProperty(dependencies, 'repositoryNameWithOwner');
      } else {
        dependencies.repositoryNameWithOwner = repositoryNameWithOwner;
      }

      expect(() =>
        createGithubConsoleProjectOperationApplier(dependencies),
      ).toThrow();
    },
  );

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

  it.each([
    {
      name: 'StoryAdd',
      requested: operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: 'V2 story',
        color: 'BLUE',
      }),
      applyV1Change: (
        liveStories: typeof stories,
      ): NonNullable<Project['story']>['stories'] => [
        ...liveStories,
        { id: 'story-v1', name: 'V1 story', color: 'RED', description: '' },
      ],
    },
  ])(
    're-reads a story list write after V1 changes the list during the first read for $name',
    async ({ requested, applyV1Change }) => {
      const turn = createConsoleV2StoryWriteTurn({
        v1AnswerLimitMilliseconds: 60_000,
        v2WaitLimitMilliseconds: 15_000,
        logError: jest.fn(),
      });
      const dependencies = makeDependencies();
      dependencies.runStoryWriteExclusively = turn.runV2StoryWrite;
      const projectRepository =
        dependencies.resolveProjectRepository('project-url');
      let liveStories = stories;
      let releaseV1: () => void = () => undefined;
      let readCount = 0;
      projectRepository.getProject.mockImplementation(async () => {
        readCount += 1;
        if (readCount === 1) {
          turn.runV1StoryRequest((release) => {
            liveStories = applyV1Change(liveStories);
            releaseV1 = release;
          });
        }
        return projectWithStories(liveStories);
      });
      projectRepository.updateStoryList.mockImplementation(
        async (_project, written) => {
          liveStories = written.map((story, index) => ({
            id: story.id ?? `created-option-${index}`,
            name: story.name,
            color: story.color,
            description: story.description,
          }));
          return liveStories;
        },
      );
      const applier = createGithubConsoleProjectOperationApplier(dependencies);
      const result = applier.apply('acme', requested);

      await flushMicrotasks();
      expect(readCount).toBe(1);
      expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
      releaseV1();

      await expect(result).resolves.toEqual({ kind: 'applied' });
      expect(readCount).toBeGreaterThanOrEqual(2);
      expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
      expect(projectRepository.updateStoryList.mock.calls[0]?.[1]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'story-v1', name: 'V1 story' }),
          expect.objectContaining({ name: 'V2 story', color: 'BLUE' }),
        ]),
      );
    },
  );

  it('re-reads a StoryColor write after V1 changes the list during the first read', async () => {
    const turn = createConsoleV2StoryWriteTurn({
      v1AnswerLimitMilliseconds: 60_000,
      v2WaitLimitMilliseconds: 15_000,
      logError: jest.fn(),
    });
    const dependencies = makeDependencies();
    dependencies.runStoryWriteExclusively = turn.runV2StoryWrite;
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    let liveStories = stories;
    let releaseV1: () => void = () => undefined;
    let readCount = 0;
    projectRepository.getProject.mockImplementation(async () => {
      readCount += 1;
      if (readCount === 1) {
        turn.runV1StoryRequest((release) => {
          liveStories = liveStories.map((story) =>
            story.id === 'story-a' ? { ...story, color: 'RED' } : story,
          );
          releaseV1 = release;
        });
      }
      return projectWithStories(liveStories);
    });
    issueRepository.updateStoryOptionColor.mockImplementation(
      async (_project, storyOptionId, newColor) => {
        liveStories = liveStories.map((story) =>
          story.id === storyOptionId ? { ...story, color: newColor } : story,
        );
      },
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    const result = applier.apply(
      'acme',
      operation('StoryColor', {
        kind: 'StoryColor',
        storyOptionId: 'story-b',
        newColor: 'BLUE',
      }),
    );

    await flushMicrotasks();
    expect(readCount).toBe(1);
    expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
    releaseV1();

    await expect(result).resolves.toEqual({ kind: 'applied' });
    expect(readCount).toBeGreaterThanOrEqual(2);
    expect(issueRepository.updateStoryOptionColor).toHaveBeenCalledTimes(1);
    expect(issueRepository.updateStoryOptionColor.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        story: expect.objectContaining({
          stories: expect.arrayContaining([
            expect.objectContaining({ id: 'story-a', color: 'RED' }),
          ]),
        }),
      }),
    );
  });

  const changeColorByV1DuringReadBack = (
    dependencies: TestDependencies,
  ): void => {
    const turn = createConsoleV2StoryWriteTurn({
      v1AnswerLimitMilliseconds: 60_000,
      v2WaitLimitMilliseconds: 15_000,
      logError: jest.fn(),
    });
    dependencies.runStoryWriteExclusively = turn.runV2StoryWrite;
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    let liveStories = stories;
    let readCount = 0;
    projectRepository.getProject.mockImplementation(async () => {
      readCount += 1;
      if (readCount === 2)
        turn.runV1StoryRequest((release) => {
          liveStories = liveStories.map((story) =>
            story.id === 'story-c' ? { ...story, color: 'RED' } : story,
          );
          release();
        });
      return projectWithStories(liveStories);
    });
    projectRepository.updateStoryList.mockImplementation(
      async (_project, written) => {
        liveStories = written.map((story) => ({
          id: story.id ?? 'created-option',
          name: story.name,
          color: story.color,
          description: story.description,
        }));
        return liveStories;
      },
    );
  };

  it('does not repeat an answered write that a V1 request followed during the read back', async () => {
    const dependencies = makeDependencies();
    changeColorByV1DuringReadBack(dependencies);
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');

    await expect(
      createGithubConsoleProjectOperationApplier(dependencies).apply(
        'acme',
        operation('StoryReorder', {
          kind: 'StoryReorder',
          storyOptionId: 'story-a',
          direction: 'down',
          targetStoryOptionId: null,
        }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
    expect(dependencies.onProjectStoriesChanged).toHaveBeenCalledWith(
      'acme',
      projectWithStories([
        stories[1],
        stories[0],
        { ...stories[2], color: 'RED' },
      ]),
    );
  });

  it('still cleans up a deleted story when a V1 request followed the write', async () => {
    const dependencies = makeDependencies();
    changeColorByV1DuringReadBack(dependencies);
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [storyIssue(stories[0], 'https://github.com/org/repo/issues/1')],
      project: projectWithStories(stories),
      cacheUsed: false,
    });

    await expect(
      createGithubConsoleProjectOperationApplier(dependencies).apply(
        'acme',
        operation('DeleteStory', {
          kind: 'DeleteStory',
          storyOptionId: 'story-a',
        }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(issueRepository.closeIssueByUrl).toHaveBeenCalled();
  });

  it('returns retryable after 15 seconds while holding the send and blocks queued writes', async () => {
    jest.useFakeTimers();
    try {
      const turn = createConsoleV2StoryWriteTurn({
        v1AnswerLimitMilliseconds: 60_000,
        v1WaitForSendLimitMilliseconds: 10_000,
        v2WaitLimitMilliseconds: 15_000,
        logError: jest.fn(),
      });
      const dependencies = makeDependencies();
      dependencies.runStoryWriteExclusively = turn.runV2StoryWrite;
      const projectRepository =
        dependencies.resolveProjectRepository('project-url');
      let settleStoryWrite: (
        stories: NonNullable<Project['story']>['stories'],
      ) => void = () => undefined;
      const storyWrite = new Promise<NonNullable<Project['story']>['stories']>(
        (resolve) => {
          settleStoryWrite = resolve;
        },
      );
      projectRepository.updateStoryList.mockImplementationOnce(() => storyWrite);
      const applier = createGithubConsoleProjectOperationApplier(dependencies);
      const operationRequest = operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: 'Delta',
        color: 'BLUE',
      });
      const first = applier.apply('acme', operationRequest);
      await flushMicrotasks();
      await jest.advanceTimersByTimeAsync(10_000);
      const second = applier.apply('acme', operationRequest);
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(first).resolves.toEqual({
        kind: 'retryable',
        reason: 'githubRequestFailed',
      });
      expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
      settleStoryWrite(stories);
      await expect(second).resolves.toEqual({ kind: 'applied' });
      expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    operation('StoryAdd', {
      kind: 'StoryAdd',
      storyName: 'Delta',
      color: 'BLUE',
    }),
    operation('StoryRename', {
      kind: 'StoryRename',
      storyOptionId: 'story-a',
      newName: 'Renamed',
    }),
    operation('StoryColor', {
      kind: 'StoryColor',
      storyOptionId: 'story-a',
      newColor: 'RED',
    }),
    operation('StoryDescription', {
      kind: 'StoryDescription',
      storyOptionId: 'story-a',
      description: 'changed',
    }),
    operation('StoryReorder', {
      kind: 'StoryReorder',
      storyOptionId: 'story-b',
      direction: 'up',
      targetStoryOptionId: null,
    }),
    operation('StorySortByColor', { kind: 'StorySortByColor' }),
    operation('DeleteStory', { kind: 'DeleteStory', storyOptionId: 'story-b' }),
    operation('ProjectMaximumPreparingIssues', {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 8,
    }),
  ])('applies %s without a project item id', async (requested) => {
    expect(requested.projectItemId).toBeNull();
    await expect(
      createGithubConsoleProjectOperationApplier(makeDependencies()).apply(
        'acme',
        requested,
      ),
    ).resolves.toEqual({ kind: 'applied' });
  });

  it.each([
    {
      kind: 'StoryAdd' as const,
      requested: operation('StoryAdd', {
        kind: 'StoryAdd',
        storyName: 'Delta',
        color: 'BLUE',
      }),
      write: (dependencies: TestDependencies) =>
        dependencies.resolveProjectRepository('project-url').updateStoryList,
    },
    {
      kind: 'StoryRename' as const,
      requested: operation('StoryRename', {
        kind: 'StoryRename',
        storyOptionId: 'story-a',
        newName: 'Renamed',
      }),
      write: (dependencies: TestDependencies) =>
        dependencies.resolveProjectRepository('project-url').updateStoryList,
    },
    {
      kind: 'StoryColor' as const,
      requested: operation('StoryColor', {
        kind: 'StoryColor',
        storyOptionId: 'story-a',
        newColor: 'RED',
      }),
      write: (dependencies: TestDependencies) =>
        dependencies.resolveContentRepository('issue-url')
          .updateStoryOptionColor,
    },
    {
      kind: 'StoryDescription' as const,
      requested: operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'changed',
      }),
      write: (dependencies: TestDependencies) =>
        dependencies.resolveProjectRepository('project-url').updateStoryList,
    },
    {
      kind: 'StorySortByColor' as const,
      requested: operation('StorySortByColor', { kind: 'StorySortByColor' }),
      write: (dependencies: TestDependencies) =>
        dependencies.resolveProjectRepository('project-url').updateStoryList,
    },
    {
      kind: 'DeleteStory' as const,
      requested: operation('DeleteStory', {
        kind: 'DeleteStory',
        storyOptionId: 'story-b',
      }),
      write: (dependencies: TestDependencies) =>
        dependencies.resolveContentRepository('issue-url').closeIssueByUrl,
    },
    {
      kind: 'ProjectMaximumPreparingIssues' as const,
      requested: operation('ProjectMaximumPreparingIssues', {
        kind: 'ProjectMaximumPreparingIssues',
        maximumPreparingIssuesCount: 8,
      }),
      write: (dependencies: TestDependencies) =>
        dependencies.projectReadmeGateway.updateReadme,
    },
  ])(
    'writes project state for %s without an item id',
    async ({ requested, write }) => {
      const dependencies = makeDependencies();
      if (requested.kind === 'DeleteStory') {
        dependencies
          .resolveContentRepository('issue-url')
          .getStoryObjectMap.mockResolvedValue(
            new Map([
              [
                'story-b',
                {
                  story: stories[1],
                  storyIssue: storyIssue(
                    stories[1],
                    'https://github.com/org/repo/issues/1',
                  ),
                  issues: [],
                },
              ],
            ]),
          );
      }
      const applier = createGithubConsoleProjectOperationApplier(dependencies);

      await expect(applier.apply('acme', requested)).resolves.toEqual({
        kind: 'applied',
      });
      expect(write(dependencies)).toHaveBeenCalled();
    },
  );

  it.each([
    operation('StoryAdd', {
      kind: 'StoryAdd',
      storyName: 'Delta',
      color: 'BLUE',
    }),
    operation('StoryRename', {
      kind: 'StoryRename',
      storyOptionId: 'story-a',
      newName: 'Renamed',
    }),
    operation('StoryColor', {
      kind: 'StoryColor',
      storyOptionId: 'story-a',
      newColor: 'RED',
    }),
    operation('StoryDescription', {
      kind: 'StoryDescription',
      storyOptionId: 'story-a',
      description: 'changed',
    }),
    operation('StorySortByColor', { kind: 'StorySortByColor' }),
    operation('DeleteStory', { kind: 'DeleteStory', storyOptionId: 'story-b' }),
    operation('ProjectMaximumPreparingIssues', {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 8,
    }),
  ])(
    'rejects project-level %s without a project write when the project is unknown',
    async (requested) => {
      const dependencies = makeDependencies(null);
      const applier = createGithubConsoleProjectOperationApplier(dependencies);

      await expect(
        applier.apply('missing-project', requested),
      ).resolves.toEqual({
        kind: 'rejected',
        reason: 'projectNotConfigured',
      });
      expect(dependencies.resolveProjectRepository).not.toHaveBeenCalled();
      expect(dependencies.resolveContentRepository).not.toHaveBeenCalled();
      expect(
        dependencies.projectReadmeGateway.updateReadme,
      ).not.toHaveBeenCalled();
    },
  );

  it.each([
    operation('StoryAdd', {
      kind: 'StoryAdd',
      storyName: 'Delta',
      color: 'BLUE',
    }),
    operation('StoryRename', {
      kind: 'StoryRename',
      storyOptionId: 'story-a',
      newName: 'Renamed',
    }),
    operation('StoryColor', {
      kind: 'StoryColor',
      storyOptionId: 'story-a',
      newColor: 'RED',
    }),
    operation('StoryDescription', {
      kind: 'StoryDescription',
      storyOptionId: 'story-a',
      description: 'changed',
    }),
    operation('StoryReorder', {
      kind: 'StoryReorder',
      storyOptionId: 'story-b',
      direction: 'up',
      targetStoryOptionId: null,
    }),
    operation('StorySortByColor', { kind: 'StorySortByColor' }),
    operation('DeleteStory', { kind: 'DeleteStory', storyOptionId: 'story-b' }),
    operation('ProjectMaximumPreparingIssues', {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 8,
    }),
  ])(
    'rejects %s without applying when the project is unknown',
    async (requested) => {
      const dependencies = makeDependencies(null);
      await expect(
        createGithubConsoleProjectOperationApplier(dependencies).apply(
          'acme',
          requested,
        ),
      ).resolves.toEqual({ kind: 'rejected', reason: 'projectNotConfigured' });
    },
  );

  it('does not write an operation a second time after GitHub already has the change', async () => {
    let currentProject = projectWithStories(stories);
    const dependencies = makeDependencies(currentProject);
    const projectRepository =
      dependencies.resolveProjectRepository('project-url');
    projectRepository.getProject.mockImplementation(async () => currentProject);
    projectRepository.updateStoryList.mockImplementation(
      async (_project, updatedStories) => {
        currentProject = projectWithStories(
          updatedStories.map((story) => ({
            ...story,
            id: story.id ?? 'story-new',
          })),
        );
        return currentProject.story?.stories ?? [];
      },
    );
    const requested = operation('StoryAdd', {
      kind: 'StoryAdd',
      storyName: 'Delta',
      color: 'BLUE',
    });
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
    expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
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

  it('returns retryable and clears both affected tasks when clearing the first task fails', async () => {
    const dependencies = makeDependencies();
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    const affectedTasks = [
      storyIssue(stories[1], 'https://github.com/org/repo/issues/2'),
      storyIssue(stories[1], 'https://github.com/org/repo/issues/3'),
    ];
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
    issueRepository.clearProjectField.mockRejectedValueOnce(
      new Error('clear failed'),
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
    expect(issueRepository.clearProjectField).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      'story-field',
      affectedTasks[0],
    );
    expect(issueRepository.clearProjectField).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      'story-field',
      affectedTasks[1],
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

  it('updates the story title on retry after the field rename already succeeded', async () => {
    const project = projectWithStories(stories.map((story) => ({ ...story })));
    const dependencies = makeDependencies(project);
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
    issueRepository.updateIssue.mockRejectedValueOnce(
      new Error('title update failed'),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    const requested = operation('StoryRename', {
      kind: 'StoryRename',
      storyOptionId: 'story-a',
      newName: 'Renamed',
    });

    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'retryable',
      reason: 'githubRequestFailed',
    });
    if (project.story === null) throw new Error('story field is unavailable');
    project.story.stories[0] = { ...project.story.stories[0], name: 'Renamed' };

    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
    expect(issueRepository.updateIssue).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Renamed' }),
    );
  });

  it('returns retryable without a GitHub mutation when the V1 story request is still in progress', async () => {
    const dependencies = makeDependencies();
    const issueRepository = dependencies.resolveContentRepository('issue-url');
    const inProgress = new Error('V1 story request is still in progress');
    inProgress.name = 'V1StoryRequestInProgressError';
    dependencies.runStoryWriteExclusively = jest.fn(async () => {
      throw inProgress;
    });
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(
      applier.apply(
        'acme',
        operation('StoryAdd', {
          kind: 'StoryAdd',
          storyName: 'New story',
          color: 'BLUE',
        }),
      ),
    ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
    expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
    expect(issueRepository.updateIssue).not.toHaveBeenCalled();
    expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
    expect(
      dependencies.resolveProjectRepository('project-url').updateStoryList,
    ).not.toHaveBeenCalled();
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

  it('runs story writes through the story write queue passed in', async () => {
    const queuedTaskStarts: string[] = [];
    const dependencies = {
      ...makeDependencies(),
      runStoryWriteExclusively: <T>(task: ConsoleV2StoryWriteTask<T>) => {
        queuedTaskStarts.push('queued');
        return runConsoleV2StoryWriteExclusively(task);
      },
    };
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await applier.apply(
      'acme',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'one',
      }),
    );

    expect(queuedTaskStarts).toEqual(['queued']);
  });

  it('runs a story write queued behind another write one after the other', async () => {
    const dependencies = makeDependencies();
    const repository = dependencies.resolveProjectRepository('project-url');
    const completedWrites: string[] = [];
    let releaseV1Write: () => void = () => undefined;
    const v1WriteReleased = new Promise<void>((resolve) => {
      releaseV1Write = resolve;
    });
    const v1Write = dependencies.runStoryWriteExclusively(async () => {
      await v1WriteReleased;
      completedWrites.push('v1');
    });
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    const v2Write = applier.apply(
      'acme',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'v2',
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(repository.getProject).not.toHaveBeenCalled();
    releaseV1Write();
    await Promise.all([v1Write, v2Write]);
    expect(completedWrites).toEqual(['v1']);
    expect(repository.getProject).toHaveBeenCalledTimes(2);
  });

  it('settles a story write whose GitHub read never answers and releases the write queue', async () => {
    jest.useFakeTimers();
    try {
      const hangingRepository = {
        getProject: jest.fn(() => new Promise<never>(() => undefined)),
        updateStoryList: jest.fn(async () => []),
      };
      const dependencies = {
        ...makeDependencies(),
        resolveProjectRepository: jest.fn(() => hangingRepository),
      };
      const applier = createGithubConsoleProjectOperationApplier(dependencies);

      const outcome = applier.apply(
        'acme',
        operation('StoryDescription', {
          kind: 'StoryDescription',
          storyOptionId: 'story-a',
          description: 'one',
        }),
      );
      await jest.advanceTimersByTimeAsync(15_000);

      await expect(outcome).resolves.toEqual({
        kind: 'retryable',
        reason: 'githubRequestFailed',
      });
      await expect(
        runConsoleV2StoryWriteExclusively(async () => 'next write'),
      ).resolves.toBe('next write');
      expect(hangingRepository.updateStoryList).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not start a story write when V1 remains in flight through the wait limit', async () => {
    jest.useFakeTimers();
    try {
      const dependencies = makeDependencies();
      const repository = dependencies.resolveProjectRepository('project-url');
      const turn = createConsoleV2StoryWriteTurn({
        v1AnswerLimitMilliseconds: 60_000,
        v2WaitLimitMilliseconds: 15_000,
        logError: jest.fn(),
      });
      let v1RequestStarted = false;
      let releaseV1Request: jest.Mock<void, []> = jest.fn<void, []>();
      turn.runV1StoryRequest((release) => {
        v1RequestStarted = true;
        releaseV1Request = jest.fn(release);
      });
      const storyWriteTaskStarted = jest.fn();
      dependencies.runStoryWriteExclusively = (task) =>
        turn.runV2StoryWrite(async (sendStoryWrite, followed) => {
          storyWriteTaskStarted();
          return task(sendStoryWrite, followed);
        });
      const applier = createGithubConsoleProjectOperationApplier(dependencies);

      const outcome = applier.apply(
        'acme',
        operation('StoryDescription', {
          kind: 'StoryDescription',
          storyOptionId: 'story-a',
          description: 'blocked by V1',
        }),
      );

      await jest.advanceTimersByTimeAsync(14_999);
      expect(v1RequestStarted).toBe(true);
      expect(storyWriteTaskStarted).not.toHaveBeenCalled();
      expect(repository.updateStoryList).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);
      await expect(outcome).resolves.toEqual({
        kind: 'retryable',
        reason: 'githubRequestFailed',
      });
      expect(storyWriteTaskStarted).not.toHaveBeenCalled();
      expect(repository.updateStoryList).not.toHaveBeenCalled();
      expect(releaseV1Request).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('holds the story write turn until a late-settling mutation settles', async () => {
    jest.useFakeTimers();
    try {
      const dependencies = makeDependencies();
      const repository = dependencies.resolveProjectRepository('project-url');
      const writeGitHub = repository.updateStoryList.getMockImplementation();
      if (writeGitHub === undefined) throw new Error('no GitHub write fake');
      let releaseFirstWrite: () => void = () => undefined;
      const firstWriteSettled = new Promise<void>((resolve) => {
        releaseFirstWrite = resolve;
      });
      repository.updateStoryList.mockImplementationOnce(
        async (project, written) => {
          await firstWriteSettled;
          return writeGitHub(project, written);
        },
      );
      const applier = createGithubConsoleProjectOperationApplier(dependencies);
      const first = applier.apply(
        'acme',
        operation('StoryDescription', {
          kind: 'StoryDescription',
          storyOptionId: 'story-a',
          description: 'first',
        }),
      );
      await jest.advanceTimersByTimeAsync(10_000);
      const second = applier.apply(
        'acme',
        operation('StoryDescription', {
          kind: 'StoryDescription',
          storyOptionId: 'story-a',
          description: 'second',
        }),
      );

      await jest.advanceTimersByTimeAsync(5_000);
      expect(repository.updateStoryList).toHaveBeenCalledTimes(1);
      await expect(first).resolves.toEqual({
        kind: 'retryable',
        reason: 'githubRequestFailed',
      });
      expect(repository.updateStoryList).toHaveBeenCalledTimes(1);

      releaseFirstWrite();
      await expect(second).resolves.toEqual({ kind: 'applied' });
      expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    {
      name: 'present',
      storyOptions: [
        { ...stories[0], description: 'present' },
        stories[1],
        stories[2],
      ],
      expected: { kind: 'applied' },
    },
    {
      name: 'absent',
      storyOptions: stories,
      expected: {
        kind: 'retryable',
        reason: 'githubRequestFailed',
      },
    },
  ])(
    're-reads story options after updateStoryList rejects with the change $name',
    async ({ storyOptions, expected }) => {
      const dependencies = makeDependencies();
      const repository = dependencies.resolveProjectRepository('project-url');
      repository.updateStoryList.mockRejectedValue(new Error('write failed'));
      repository.getProject.mockResolvedValueOnce(projectWithStories(stories));
      repository.getProject.mockResolvedValue(projectWithStories(storyOptions));
      const applier = createGithubConsoleProjectOperationApplier(dependencies);

      await expect(
        applier.apply(
          'acme',
          operation('StoryDescription', {
            kind: 'StoryDescription',
            storyOptionId: 'story-a',
            description: 'present',
          }),
        ),
      ).resolves.toEqual(expected);
      expect(repository.updateStoryList).toHaveBeenCalledTimes(1);
      expect(repository.getProject).toHaveBeenCalledTimes(2);
    },
  );

  it('serializes concurrent story writes', async () => {
    const dependencies = makeDependencies();
    const repository = dependencies.resolveProjectRepository('project-url');
    let releaseFirstWrite: () => void = () => undefined;
    const firstWriteSettled = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const writeGitHub = repository.updateStoryList.getMockImplementation();
    if (writeGitHub === undefined) throw new Error('no GitHub write fake');
    repository.updateStoryList.mockImplementationOnce(
      async (project, written) => {
        await firstWriteSettled;
        return writeGitHub(project, written);
      },
    );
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
    expect(repository.getProject).toHaveBeenCalledTimes(4);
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

  it('writes the story list again when a concurrent writer removed the change', async () => {
    const dependencies = makeDependencies();
    const repository = dependencies.resolveProjectRepository('project-url');
    let liveStories: NonNullable<Project['story']>['stories'] = stories;
    let writeCount = 0;
    repository.getProject.mockImplementation(async () =>
      projectWithStories(liveStories),
    );
    repository.updateStoryList.mockImplementation(async (_project, written) => {
      writeCount += 1;
      liveStories =
        writeCount === 1
          ? [
              ...stories,
              {
                id: 'story-d',
                name: 'Delta',
                color: 'PURPLE',
                description: '',
              },
            ]
          : written.map((story, index) => ({
              id: story.id ?? `created-option-${index}`,
              name: story.name,
              color: story.color,
              description: story.description,
            }));
      return liveStories;
    });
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
    expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
    const secondWrite = repository.updateStoryList.mock.calls[1]?.[1] ?? [];
    expect(secondWrite.map((story) => story.name)).toEqual([
      'Alpha',
      'Beta',
      'Gamma',
      'Delta',
    ]);
    expect(secondWrite[0]?.description).toBe('new description');
    expect(liveStories[0]?.description).toBe('new description');
  });

  it('returns retryable when the change is still missing after the second write', async () => {
    const dependencies = makeDependencies();
    const repository = dependencies.resolveProjectRepository('project-url');
    repository.getProject.mockImplementation(async () =>
      projectWithStories(stories),
    );
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    const outcome = await applier.apply(
      'acme',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'lost',
      }),
    );

    expect(outcome).toEqual({
      kind: 'retryable',
      reason: 'githubRequestFailed',
    });
    expect(repository.updateStoryList).toHaveBeenCalledTimes(2);
    expect(dependencies.onProjectStoriesChanged).not.toHaveBeenCalled();
  });

  it('writes the story list once when the read back confirms the change', async () => {
    const dependencies = makeDependencies();
    const repository = dependencies.resolveProjectRepository('project-url');
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    const outcome = await applier.apply(
      'acme',
      operation('StoryDescription', {
        kind: 'StoryDescription',
        storyOptionId: 'story-a',
        description: 'confirmed',
      }),
    );

    expect(outcome).toEqual({ kind: 'applied' });
    expect(repository.updateStoryList).toHaveBeenCalledTimes(1);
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
