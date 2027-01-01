import fs from 'fs';
import os from 'os';
import path from 'path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { FieldOption } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type {
  ConsoleOperationContext,
  ConsoleOperationResponse,
} from './consoleOperationApi';
import {
  createConsoleListsRebuilder,
  handleReorderStory,
  handleSortStoriesByColor,
  handleStoryColor,
  handleStoryRename,
  handleDeleteStory,
  warmConsoleIssueCaches,
} from './consoleOperationApi';

const optionsFixture = (
  options: { id: string; name: string; color: FieldOption['color'] }[],
): FieldOption[] => options.map((option) => ({ ...option, description: '' }));

const projectWithStories = (stories: FieldOption[]): Project => ({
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
    stories,
    workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
  },
});

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

type StoriesListFile = {
  stories: { storyName: string; color: string; storyOptionId: string }[];
};

const isStoriesListFile = (value: unknown): value is StoriesListFile => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('stories' in value) ||
    !Array.isArray(value.stories)
  ) {
    return false;
  }

  return value.stories.every(
    (story: unknown) =>
      typeof story === 'object' &&
      story !== null &&
      'storyName' in story &&
      typeof story.storyName === 'string' &&
      'color' in story &&
      typeof story.color === 'string' &&
      'storyOptionId' in story &&
      typeof story.storyOptionId === 'string',
  );
};

describe('story writes during issue cache warm-up', () => {
  let dataDir: string;
  let configDir: string;
  let projectRepository: MockProxy<ProjectRepository>;
  let issueRepository: MockProxy<IssueRepository>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-warmup-data-'));
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-warmup-config-'));
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'manager: alice\n',
    );
    projectRepository = mock<ProjectRepository>();
    issueRepository = mock<IssueRepository>();
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-11-30T00:00:00.000Z',
    );
    issueRepository.readCachedIssues.mockResolvedValue({
      issues: [],
      lastFetchedAt: '2026-11-30T00:00:00.000Z',
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  const contextWith = (stories: FieldOption[]): ConsoleOperationContext => ({
    resolveIssueRepository: () => issueRepository,
    resolveProject: async () => ({
      pjcode: 'acme',
      project: projectWithStories(stories),
    }),
    isPjcodeConfigured: () => true,
    isRepositoryConfigured: null,
    consoleDataOutputDir: dataDir,
    rebuildConsoleLists: createConsoleListsRebuilder({
      consoleDataOutputDir: dataDir,
      consoleProjectConfigDirectory: configDir,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry: null,
    }),
    issueAttachmentRepository: null,
    resolveProjectRepository: () => projectRepository,
    invalidateProject: null,
    updateProjectCacheEntry: null,
    patchItemIntoQueuedTab: null,
    resolveWorkflowProjectBinding: null,
    workflowRepositoryNameWithOwner: null,
  });

  const startWarmUp = (
    initialStories: FieldOption[],
    getCurrentStories: () => FieldOption[],
  ): {
    warmUp: Promise<void>;
    releaseWarmUp: () => void;
    warmUpStarted: Promise<void>;
  } => {
    let releaseWarmUp: (() => void) | null = null;
    const warmUpRead = new Promise<void>((resolve) => {
      releaseWarmUp = resolve;
    });
    let warmUpStartedResolve: (() => void) | null = null;
    const warmUpStarted = new Promise<void>((resolve) => {
      warmUpStartedResolve = resolve;
    });
    issueRepository.getAllIssues.mockImplementation(async () => {
      if (warmUpStartedResolve !== null) {
        warmUpStartedResolve?.();
        warmUpStartedResolve = null;
      }
      await warmUpRead;
      return {
        issues: [],
        project: projectWithStories(getCurrentStories()),
        cacheUsed: true,
      };
    });
    projectRepository.getProject.mockImplementation(async () =>
      projectWithStories(getCurrentStories()),
    );
    return {
      warmUp: warmConsoleIssueCaches(['acme'], {
        resolveProject: async () => ({
          pjcode: 'acme',
          project: projectWithStories(initialStories),
        }),
        resolveIssueRepository: () => issueRepository,
      }),
      releaseWarmUp: () => releaseWarmUp?.(),
      warmUpStarted,
    };
  };

  const expectStoriesInResponseAndList = async (
    responsePromise: Promise<ConsoleOperationResponse>,
    expectedStories: FieldOption[],
    warmUp: Promise<void>,
    releaseWarmUp: () => void,
  ): Promise<void> => {
    try {
      const result = await Promise.race([
        responsePromise.then((response) => ({ kind: 'response', response })),
        delay(25).then(() => ({ kind: 'pending' as const })),
      ]);
      expect(result.kind).toBe('pending');
    } finally {
      releaseWarmUp();
    }

    await warmUp;
    const response = await responsePromise;
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({ ok: true, stories: expectedStories }),
    );
    if (response.backgroundTask !== undefined) {
      await response.backgroundTask;
    }

    const parsed: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dataDir, 'acme', 'stories', 'list.json'),
        'utf8',
      ),
    );
    if (!isStoriesListFile(parsed)) {
      throw new Error('unexpected stories list file shape');
    }
    const written = parsed;
    expect(
      written.stories.map(({ storyName, color }) => ({ storyName, color })),
    ).toEqual(
      expectedStories.map(({ name, color }) => ({ storyName: name, color })),
    );
    expect(written.stories.map((story) => story.storyOptionId)).toEqual(
      expectedStories.map((story) => story.id),
    );
  };

  it('responds to a color write while warm-up is still pending', async () => {
    let currentStories = optionsFixture([
      { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
      { id: 'opt-b', name: 'Beta', color: 'GRAY' },
    ]);
    const expectedStories = currentStories.map((story) =>
      story.id === 'opt-a' ? { ...story, color: 'PINK' as const } : story,
    );
    const warmUpState = startWarmUp(currentStories, () => currentStories);
    await warmUpState.warmUpStarted;
    issueRepository.updateStoryOptionColor.mockImplementation(async () => {
      currentStories = expectedStories;
    });

    await expectStoriesInResponseAndList(
      handleStoryColor(contextWith(currentStories), {
        pjcode: 'acme',
        storyOptionId: 'opt-a',
        newColor: 'PINK',
        nameWithOwner: 'acme/portal',
      }),
      expectedStories,
      warmUpState.warmUp,
      warmUpState.releaseWarmUp,
    );
  });

  it('responds to sorting by color while warm-up is still pending', async () => {
    let currentStories = optionsFixture([
      { id: 'opt-a', name: 'Alpha', color: 'GRAY' },
      { id: 'opt-b', name: 'Beta', color: 'BLUE' },
      { id: 'opt-c', name: 'Gamma', color: 'RED' },
    ]);
    const expectedStories = [
      currentStories[2],
      currentStories[1],
      currentStories[0],
    ];
    const warmUpState = startWarmUp(currentStories, () => currentStories);
    await warmUpState.warmUpStarted;
    projectRepository.updateStoryList.mockImplementation(
      async (_project, stories) => {
        const normalizedStories = stories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
        currentStories = normalizedStories;
        return normalizedStories;
      },
    );

    await expectStoriesInResponseAndList(
      handleSortStoriesByColor(contextWith(currentStories), { pjcode: 'acme' }),
      expectedStories,
      warmUpState.warmUp,
      warmUpState.releaseWarmUp,
    );
  });

  it('responds to moving a story while warm-up is still pending', async () => {
    let currentStories = optionsFixture([
      { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
      { id: 'opt-b', name: 'Beta', color: 'GRAY' },
      { id: 'opt-c', name: 'Gamma', color: 'GREEN' },
    ]);
    const expectedStories = [
      currentStories[1],
      currentStories[0],
      currentStories[2],
    ];
    const warmUpState = startWarmUp(currentStories, () => currentStories);
    await warmUpState.warmUpStarted;
    projectRepository.updateStoryList.mockImplementation(
      async (_project, stories) => {
        const normalizedStories = stories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
        currentStories = normalizedStories;
        return normalizedStories;
      },
    );

    await expectStoriesInResponseAndList(
      handleReorderStory(contextWith(currentStories), {
        pjcode: 'acme',
        storyOptionId: 'opt-b',
        direction: 'up',
      }),
      expectedStories,
      warmUpState.warmUp,
      warmUpState.releaseWarmUp,
    );
  });

  it('lets a second story write finish while the same project warm-up is pending', async () => {
    let currentStories = optionsFixture([
      { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
      { id: 'opt-b', name: 'Beta', color: 'GRAY' },
    ]);
    const warmUpState = startWarmUp(currentStories, () => currentStories);
    await warmUpState.warmUpStarted;
    const firstExpectedStories = [
      { ...currentStories[0], color: 'PINK' as const },
      currentStories[1],
    ];
    const expectedStories = [
      { ...currentStories[0], color: 'PINK' as const },
      { ...currentStories[1], name: 'Beta renamed' },
    ];
    issueRepository.updateStoryOptionColor.mockImplementation(async () => {
      currentStories = currentStories.map((story) =>
        story.id === 'opt-a' ? { ...story, color: 'PINK' as const } : story,
      );
    });
    issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
    const firstWrite = handleStoryColor(contextWith(currentStories), {
      pjcode: 'acme',
      storyOptionId: 'opt-a',
      newColor: 'PINK',
      nameWithOwner: 'acme/portal',
    });
    projectRepository.updateStoryList.mockImplementation(
      async (_project, stories) => {
        currentStories = stories.map((story) => ({
          ...story,
          id: story.id ?? 'new-option',
        }));
        return currentStories;
      },
    );
    const secondWrite = handleStoryRename(contextWith(currentStories), {
      pjcode: 'acme',
      storyOptionId: 'opt-b',
      newName: 'Beta renamed',
      nameWithOwner: 'acme/portal',
    });

    try {
      const firstResult = await Promise.race([
        firstWrite.then((response) => ({ kind: 'response', response })),
        delay(25).then(() => ({ kind: 'pending' as const })),
      ]);
      expect(firstResult.kind).toBe('pending');
      const secondResult = await Promise.race([
        secondWrite.then((response) => ({ kind: 'response', response })),
        delay(25).then(() => ({ kind: 'pending' as const })),
      ]);
      expect(secondResult.kind).toBe('pending');
    } finally {
      warmUpState.releaseWarmUp();
      await warmUpState.warmUp;
    }

    const [firstResponse, secondResponse] = await Promise.all([
      firstWrite,
      secondWrite,
    ]);
    expect(firstResponse.statusCode).toBe(200);
    expect(firstResponse.body).toEqual(
      expect.objectContaining({ ok: true, stories: firstExpectedStories }),
    );
    expect(secondResponse.statusCode).toBe(200);
    expect(secondResponse.body).toEqual(
      expect.objectContaining({ ok: true, stories: expectedStories }),
    );
    for (const response of [firstResponse, secondResponse]) {
      if (response.backgroundTask !== undefined) {
        await response.backgroundTask;
      }
    }
    const parsed: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dataDir, 'acme', 'stories', 'list.json'),
        'utf8',
      ),
    );
    if (!isStoriesListFile(parsed)) {
      throw new Error('unexpected stories list file shape');
    }
    expect(
      parsed.stories.map(({ storyName, color }) => ({ storyName, color })),
    ).toEqual(
      expectedStories.map(({ name, color }) => ({ storyName: name, color })),
    );
    expect(parsed.stories.map((story) => story.storyOptionId)).toEqual(
      expectedStories.map((story) => story.id),
    );
  });

  it('returns the successful story response and logs a cold rebuild failure', async () => {
    const stories = optionsFixture([
      { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
    ]);
    const rebuildError = new Error('rebuild unavailable');
    projectRepository.getProject
      .mockResolvedValueOnce(projectWithStories(stories))
      .mockRejectedValue(rebuildError);
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const response = await handleStoryColor(contextWith(stories), {
        pjcode: 'acme',
        storyOptionId: 'opt-a',
        newColor: 'PINK',
        nameWithOwner: 'acme/portal',
      });

      expect(response.statusCode).toBe(200);
      if (
        typeof response.body !== 'object' ||
        response.body === null ||
        !('stories' in response.body)
      ) {
        throw new Error('unexpected story write response shape');
      }
      expect(response.body).toEqual(expect.objectContaining({ ok: true }));
      expect(Array.isArray(response.body.stories)).toBe(true);
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to rebuild the console lists after a story write for pjcode:',
        'acme',
        rebuildError,
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each([
    ['rename', handleStoryRename],
    ['delete', handleDeleteStory],
  ] as const)(
    'does not refresh the warm issue cache before %s responds',
    async (_operation, handler) => {
      const stories = optionsFixture([
        { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
        { id: 'opt-b', name: 'Beta', color: 'GRAY' },
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project: projectWithStories(stories),
        cacheUsed: true,
      });
      projectRepository.getProject.mockResolvedValue(
        projectWithStories(stories),
      );
      projectRepository.updateStoryList.mockResolvedValue(stories);

      const response = await handler(
        contextWith(stories),
        handler === handleStoryRename
          ? {
              pjcode: 'acme',
              storyOptionId: 'opt-a',
              newName: 'Alpha renamed',
              nameWithOwner: 'acme/portal',
            }
          : {
              pjcode: 'acme',
              storyOptionId: 'opt-a',
              nameWithOwner: 'acme/portal',
            },
      );

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual(
        expect.objectContaining({
          ok: true,
          stories:
            _operation === 'rename'
              ? [{ ...stories[0], name: 'Alpha renamed' }, stories[1]]
              : [stories[1]],
        }),
      );
    },
  );

  it('answers a story write while the full refetch after a rename is still pending', async () => {
    let currentStories = optionsFixture([
      { id: 'opt-a', name: 'Alpha', color: 'BLUE' },
      { id: 'opt-b', name: 'Beta', color: 'GRAY' },
    ]);
    let releaseRefetch: () => void = () => undefined;
    const refetchRead = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    let refetchStartedResolve: () => void = () => undefined;
    const refetchStarted = new Promise<void>((resolve) => {
      refetchStartedResolve = resolve;
    });
    issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
    issueRepository.getAllIssues.mockImplementation(
      async (_projectId, options) => {
        if (options?.refresh === true) {
          refetchStartedResolve();
          await refetchRead;
        }
        return {
          issues: [],
          project: projectWithStories(currentStories),
          cacheUsed: true,
        };
      },
    );
    projectRepository.getProject.mockImplementation(async () =>
      projectWithStories(currentStories),
    );
    projectRepository.updateStoryList.mockImplementation(
      async (_project, next) => {
        currentStories = next.filter(
          (story): story is FieldOption => story.id !== null,
        );
        return currentStories;
      },
    );
    issueRepository.updateStoryOptionColor.mockImplementation(
      async (_project, storyOptionId, newColor) => {
        currentStories = currentStories.map((story) =>
          story.id === storyOptionId ? { ...story, color: newColor } : story,
        );
      },
    );

    const renameResponse = await handleStoryRename(
      contextWith(currentStories),
      {
        pjcode: 'acme',
        storyOptionId: 'opt-a',
        newName: 'Alpha renamed',
        nameWithOwner: 'acme/portal',
      },
    );
    await refetchStarted;

    const colorResponse = await Promise.race([
      handleStoryColor(contextWith(currentStories), {
        pjcode: 'acme',
        storyOptionId: 'opt-b',
        newColor: 'PINK',
        nameWithOwner: 'acme/portal',
      }).then((response) => ({ kind: 'response' as const, response })),
      delay(25).then(() => ({ kind: 'pending' as const })),
    ]);
    expect(colorResponse.kind).toBe('response');

    releaseRefetch();
    if (renameResponse.backgroundTask !== undefined) {
      await renameResponse.backgroundTask;
    }

    const parsed: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dataDir, 'acme', 'stories', 'list.json'),
        'utf8',
      ),
    );
    if (!isStoriesListFile(parsed)) {
      throw new Error('unexpected stories list file shape');
    }
    expect(
      parsed.stories.map(({ storyName, color }) => ({ storyName, color })),
    ).toEqual([
      { storyName: 'Alpha renamed', color: 'BLUE' },
      { storyName: 'Beta', color: 'PINK' },
    ]);
  });
});
