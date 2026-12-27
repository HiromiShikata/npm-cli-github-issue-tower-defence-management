import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import {
  handleDeleteStory,
  handleReorderStory,
  handleStoryAdd,
  handleStoryRename,
  handleStoryUpdateDescription,
  handleStoryWriteStatus,
  type ConsoleOperationContext,
} from './consoleOperationApi';

type StoryWriteOperationKind = 'add' | 'rename' | 'delete' | 'description';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const operationKinds: StoryWriteOperationKind[] = [
  'add',
  'rename',
  'delete',
  'description',
];

const buildProject = (): Project => ({
  id: 'project-id',
  url: 'https://github.com/orgs/example/projects/1',
  databaseId: 1,
  name: 'Example',
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 1,
    stories: [
      { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
      { id: 'opt_b', name: 'Beta', color: 'GREEN', description: '' },
      { id: 'opt_c', name: 'Gamma', color: 'RED', description: '' },
    ],
    workflowManagementStory: { id: 'wms', name: 'workflow' },
  },
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  nextActionHour: null,
  nextActionDate: null,
});

const assertStoryWriteAnswer = (body: unknown): string => {
  if (
    !isRecord(body) ||
    body.ok !== true ||
    typeof body.storyWriteId !== 'string'
  ) {
    throw new Error('Expected a story write answer');
  }
  expect(body.ok).toBe(true);
  expect(body.storyWriteId.length).toBeGreaterThan(0);
  return body.storyWriteId;
};

const invokeOperation = (
  kind: StoryWriteOperationKind,
  context: ConsoleOperationContext,
) => {
  if (kind === 'add') {
    return handleStoryAdd(context, {
      pjcode: 'example',
      storyName: 'Delta',
      color: 'PINK',
    });
  }
  if (kind === 'rename') {
    return handleStoryRename(context, {
      pjcode: 'example',
      storyOptionId: 'opt_a',
      newName: 'Alpha renamed',
    });
  }
  if (kind === 'delete') {
    return handleDeleteStory(context, {
      pjcode: 'example',
      storyOptionId: 'opt_a',
    });
  }
  return handleStoryUpdateDescription(context, {
    pjcode: 'example',
    storyOptionId: 'opt_a',
    description: 'Updated description',
  });
};

const createContext = (
  project: Project,
  projectRepository: Pick<ProjectRepository, 'updateStoryList' | 'getProject'>,
  issueRepository: IssueRepository,
): ConsoleOperationContext => ({
  resolveIssueRepository: () => issueRepository,
  resolveProject: async (pjcode) =>
    pjcode === 'example' ? { pjcode, project } : null,
  isPjcodeConfigured: (pjcode) => pjcode === 'example',
  isRepositoryConfigured: () => true,
  consoleDataOutputDir: null,
  issueAttachmentRepository: null,
  resolveProjectRepository: () => projectRepository,
  invalidateProject: null,
  updateProjectCacheEntry: null,
  patchItemIntoQueuedTab: null,
  resolveWorkflowProjectBinding: null,
  workflowRepositoryNameWithOwner: null,
});

const waitForFirstWrite = async (updateStoryList: jest.Mock): Promise<void> => {
  for (
    let attempt = 0;
    attempt < 20 && updateStoryList.mock.calls.length === 0;
    attempt += 1
  ) {
    await Promise.resolve();
  }
  expect(updateStoryList).toHaveBeenCalledTimes(1);
};

const responseWithin50Ms = async <T>(
  operation: Promise<T>,
): Promise<{ kind: 'responded'; value: T } | { kind: 'timedOut' }> =>
  Promise.race([
    operation.then((value) => ({ kind: 'responded' as const, value })),
    new Promise<{ kind: 'timedOut' }>((resolve) =>
      setTimeout(() => resolve({ kind: 'timedOut' }), 50),
    ),
  ]);

describe('story write queue non-blocking contract', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it.each(operationKinds)(
    '%s answers before a pending reorder write settles',
    async (kind) => {
      const project = buildProject();
      const issueRepository = mock<IssueRepository>();
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project,
        cacheUsed: false,
      });
      let releaseReorder: (stories: FieldOption[]) => void = () => {};
      const reorderGate = new Promise<FieldOption[]>((resolve) => {
        releaseReorder = resolve;
      });
      const updateStoryList = jest
        .fn<
          ReturnType<ProjectRepository['updateStoryList']>,
          Parameters<ProjectRepository['updateStoryList']>
        >()
        .mockReturnValueOnce(reorderGate)
        .mockResolvedValue([]);
      const context = createContext(
        project,
        { updateStoryList, getProject: jest.fn().mockResolvedValue(project) },
        issueRepository,
      );
      const reorder = handleReorderStory(context, {
        pjcode: 'example',
        storyOptionId: 'opt_b',
        direction: 'up',
      });
      await waitForFirstWrite(updateStoryList);
      const operation = invokeOperation(kind, context);
      const outcome = await responseWithin50Ms(operation);
      releaseReorder(project.story?.stories ?? []);
      await reorder;
      expect(outcome.kind).toBe('responded');
      if (outcome.kind === 'responded') {
        expect(outcome.value.statusCode).toBe(200);
        assertStoryWriteAnswer(outcome.value.body);
        await outcome.value.backgroundTask;
      } else {
        await operation;
      }
    },
  );

  it.each(operationKinds)(
    '%s answers before an earlier early-answered write finishes',
    async (kind) => {
      const project = buildProject();
      const issueRepository = mock<IssueRepository>();
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project,
        cacheUsed: false,
      });
      let releaseReorder: (stories: FieldOption[]) => void = () => {};
      let releaseFirstWrite: (stories: FieldOption[]) => void = () => {};
      const reorderGate = new Promise<FieldOption[]>((resolve) => {
        releaseReorder = resolve;
      });
      const firstWriteGate = new Promise<FieldOption[]>((resolve) => {
        releaseFirstWrite = resolve;
      });
      const updateStoryList = jest
        .fn<
          ReturnType<ProjectRepository['updateStoryList']>,
          Parameters<ProjectRepository['updateStoryList']>
        >()
        .mockReturnValueOnce(reorderGate)
        .mockReturnValueOnce(firstWriteGate)
        .mockResolvedValue([]);
      const context = createContext(
        project,
        { updateStoryList, getProject: jest.fn().mockResolvedValue(project) },
        issueRepository,
      );
      const reorder = handleReorderStory(context, {
        pjcode: 'example',
        storyOptionId: 'opt_b',
        direction: 'up',
      });
      await waitForFirstWrite(updateStoryList);
      const firstOperation = invokeOperation(kind, context);
      releaseReorder(project.story?.stories ?? []);
      await reorder;
      const firstOutcome = await responseWithin50Ms(firstOperation);
      expect(firstOutcome.kind).toBe('responded');
      if (firstOutcome.kind !== 'responded') {
        releaseFirstWrite(project.story?.stories ?? []);
        await firstOperation;
        return;
      }
      const firstStoryWriteId = assertStoryWriteAnswer(firstOutcome.value.body);
      const secondOperation = invokeOperation(kind, context);
      const secondOutcome = await responseWithin50Ms(secondOperation);
      releaseFirstWrite(project.story?.stories ?? []);
      await handleStoryWriteStatus(context, {
        storyWriteId: firstStoryWriteId,
      });
      await firstOutcome.value.backgroundTask;
      expect(secondOutcome.kind).toBe('responded');
      if (secondOutcome.kind === 'responded') {
        assertStoryWriteAnswer(secondOutcome.value.body);
        await secondOutcome.value.backgroundTask;
      } else {
        await secondOperation;
      }
    },
  );

  it.each(operationKinds)(
    '%s returns its write error from storywritestatus',
    async (kind) => {
      const project = buildProject();
      const issueRepository = mock<IssueRepository>();
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project,
        cacheUsed: false,
      });
      let releaseReorder: (stories: FieldOption[]) => void = () => {};
      const reorderGate = new Promise<FieldOption[]>((resolve) => {
        releaseReorder = resolve;
      });
      const updateStoryList = jest
        .fn<
          ReturnType<ProjectRepository['updateStoryList']>,
          Parameters<ProjectRepository['updateStoryList']>
        >()
        .mockReturnValueOnce(reorderGate)
        .mockRejectedValueOnce(new Error('GitHub write failed'));
      const context = createContext(
        project,
        { updateStoryList, getProject: jest.fn().mockResolvedValue(project) },
        issueRepository,
      );
      const reorder = handleReorderStory(context, {
        pjcode: 'example',
        storyOptionId: 'opt_b',
        direction: 'up',
      });
      await waitForFirstWrite(updateStoryList);
      const operation = invokeOperation(kind, context);
      const outcome = await responseWithin50Ms(operation);
      releaseReorder(project.story?.stories ?? []);
      await reorder;
      expect(outcome.kind).toBe('responded');
      if (outcome.kind !== 'responded') {
        await operation;
        return;
      }
      const storyWriteId = assertStoryWriteAnswer(outcome.value.body);
      await expect(
        handleStoryWriteStatus(context, { storyWriteId }),
      ).resolves.toEqual({
        statusCode: 502,
        body: { error: 'GitHub write failed' },
      });
      await outcome.value.backgroundTask;
    },
  );

  it.each(operationKinds)(
    '%s keeps its direct response when no reorder is pending',
    async (kind) => {
      const project = buildProject();
      const issueRepository = mock<IssueRepository>();
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project,
        cacheUsed: false,
      });
      const updateStoryList = jest
        .fn<
          ReturnType<ProjectRepository['updateStoryList']>,
          Parameters<ProjectRepository['updateStoryList']>
        >()
        .mockResolvedValue([]);
      const context = createContext(
        project,
        { updateStoryList, getProject: jest.fn().mockResolvedValue(project) },
        issueRepository,
      );
      const response = await invokeOperation(kind, context);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toHaveProperty('storyWriteId');
      await response.backgroundTask;
    },
  );
});
