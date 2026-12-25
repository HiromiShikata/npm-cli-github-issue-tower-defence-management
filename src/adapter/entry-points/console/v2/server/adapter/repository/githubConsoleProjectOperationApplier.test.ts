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
      'StoryColor',
      operation('StoryColor', {
        kind: 'StoryColor',
        storyOptionId: 'story-a',
        newColor: 'RED',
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
    const issueRepository = dependencies.resolveIssueRepository('issue-url');
    const applier = createGithubConsoleProjectOperationApplier(dependencies);

    await expect(applier.apply('acme', requested)).resolves.toEqual({
      kind: 'applied',
    });
    expect(projectRepository.updateStoryList).toHaveBeenCalled();
    if (requested.value?.kind === 'StoryColor') {
      expect(issueRepository.updateStoryOptionColor).toHaveBeenCalledWith(
        expect.anything(),
        'story-a',
        'RED',
      );
    }
  });

  it.each([
    ['up', null, ['story-b', 'story-a', 'story-c']],
    ['down', null, ['story-a', 'story-c', 'story-b']],
    ['up', 'story-c', ['story-a', 'story-b', 'story-c']],
    ['down', 'story-a', ['story-a', 'story-b', 'story-c']],
  ])(
    'writes the exact order for StoryReorder %s',
    async (direction, target, ids) => {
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
    await applier.apply('acme', operation('StorySortByColor'));
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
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
    const value = {
      kind: 'TimerSettings',
      timerMode: false,
      projectMinutes: { acme: 30 },
    };
    const applier = createGithubConsoleProjectOperationApplier(dependencies);
    await applier.apply('acme', operation('TimerSettings', value));
    expect(dependencies.timerSettingsStore.write).toHaveBeenCalledWith(value);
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
        (story) => story.id,
      ),
    ).toEqual(['live', expect.any(String)]);
  });

  it.each([
    [
      'getProject returns null',
      async (dependencies: ConsoleProjectOperationApplierDependencies) => {
        dependencies
          .resolveProjectRepository('project-url')
          .getProject.mockResolvedValue(null);
      },
    ],
    [
      'updateStoryList throws',
      async (dependencies: ConsoleProjectOperationApplierDependencies) => {
        dependencies
          .resolveProjectRepository('project-url')
          .updateStoryList.mockRejectedValue(new Error('write failed'));
      },
    ],
    [
      'README update throws',
      async (dependencies: ConsoleProjectOperationApplierDependencies) => {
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
    dependencies.onProjectStoriesChanged = jest.fn(async () => {
      throw new Error('callback failed');
    });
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
    let releaseFirstWrite: (() => void) | null = null;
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
    await Promise.resolve();
    expect(repository.getProject).toHaveBeenCalledTimes(1);
    releaseFirstWrite?.();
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
    expect(fetchReadme).toHaveBeenCalledWith(project.url, 'token-org');
    expect(updateReadme).toHaveBeenCalledWith(
      project.id,
      'new readme',
      'token-org',
    );
  });
});
