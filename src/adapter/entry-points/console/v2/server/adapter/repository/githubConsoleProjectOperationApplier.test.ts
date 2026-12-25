import type { Project } from '../../../../../../../domain/entities/Project';
import type { ConsoleTimeTrackingSettings } from '../../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';
import type { ConsoleOperation } from '../../domain/consoleOperation';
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

const operation = (
  kind: ConsoleOperation['kind'],
  value?: ConsoleOperation['value'],
): ConsoleOperation => ({
  operationId: `operation-${kind}`,
  kind,
  projectItemId: null,
  ...(value === undefined ? {} : { value }),
});

const makeDependencies = (
  project: Project | null = projectWithStories(stories),
): ConsoleProjectOperationApplierDependencies => {
  const projectRepository = {
    getProject: jest.fn(async () => project),
    updateStoryList: jest.fn(async () => project?.story?.stories ?? []),
  };
  const issueRepository = {
    updateStoryOptionColor: jest.fn(async () => undefined),
    getStoryObjectMap: jest.fn(async () => new Map()),
    getAllIssues: jest.fn(async () => ({
      issues: [],
      project: project ?? projectWithStories([]),
      cacheUsed: false,
    })),
    updateIssue: jest.fn(async () => undefined),
    closeIssueByUrl: jest.fn(async () => undefined),
    clearProjectField: jest.fn(async () => undefined),
  };
  const timerSettings: ConsoleTimeTrackingSettings = {
    timerMode: true,
    projectMinutes: { acme: 15 },
  };
  return {
    resolveProject: jest.fn(async (projectCode) =>
      projectCode === 'acme' ? project : null,
    ),
    isProjectCodeConfigured: jest.fn((projectCode) => projectCode === 'acme'),
    resolveProjectRepository: jest.fn(() => projectRepository),
    resolveIssueRepository: jest.fn(() => issueRepository),
    projectReadmeGateway: {
      fetchReadme: jest.fn(
        async () =>
          '<details><summary>config</summary>maximumPreparingIssuesCount: 3</details>',
      ),
      updateReadme: jest.fn(async () => undefined),
    },
    timerSettingsStore: {
      read: jest.fn(() => timerSettings),
      write: jest.fn(),
    },
    onProjectStoriesChanged: jest.fn(async () => undefined),
  };
};

describe('createGithubConsoleProjectOperationApplier apply', () => {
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
    expect(dependencies.onProjectStoriesChanged).toHaveBeenCalledWith(
      'acme',
      expect.objectContaining({
        story: expect.objectContaining({ stories: expect.any(Array) }),
      }),
    );
  });

  it.each([
    ['StoryAdd', { kind: 'StoryAdd', storyName: 'Alpha', color: 'BLUE' }],
    [
      'StoryRename',
      { kind: 'StoryRename', storyOptionId: 'story-a', newName: 'Alpha' },
    ],
    [
      'StoryColor',
      { kind: 'StoryColor', storyOptionId: 'story-a', newColor: 'BLUE' },
    ],
    [
      'StoryDescription',
      { kind: 'StoryDescription', storyOptionId: 'story-a', description: '' },
    ],
    ['StorySortByColor', { kind: 'StorySortByColor' }],
    [
      'ProjectMaximumPreparingIssues',
      { kind: 'ProjectMaximumPreparingIssues', maximumPreparingIssuesCount: 3 },
    ],
    [
      'TimerSettings',
      { kind: 'TimerSettings', timerMode: true, projectMinutes: { acme: 15 } },
    ],
  ])('judges %s as applied when current state matches', async (kind, value) => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    const outcome = await applier.judgeApplied('acme', operation(kind, value));
    expect(outcome).toEqual({ kind: 'applied' });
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
    operation('StorySortByColor'),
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
    await expect(applier.judgeApplied('acme', requested)).resolves.toEqual({
      kind: 'notApplied',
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
  ])('judges an adjacent reorder as applied', async (requested) => {
    const applier =
      createGithubConsoleProjectOperationApplier(makeDependencies());
    await expect(applier.judgeApplied('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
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
    'returns indeterminate when the judgement has no usable current-state evidence',
    async (requested) => {
      const applier =
        createGithubConsoleProjectOperationApplier(makeDependencies());
      await expect(applier.judgeApplied('acme', requested)).resolves.toEqual({
        kind: 'indeterminate',
      });
    },
  );

  it('returns retryable when a current-state read fails', async () => {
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
        applier.judgeApplied(
          'acme',
          operation('StoryAdd', {
            kind: 'StoryAdd',
            storyName: 'Alpha',
            color: 'BLUE',
          }),
        ),
      ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
