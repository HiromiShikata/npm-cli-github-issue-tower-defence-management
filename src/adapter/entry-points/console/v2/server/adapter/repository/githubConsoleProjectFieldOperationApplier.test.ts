import { mock } from 'jest-mock-extended';
import { HTTPError, TimeoutError } from 'ky';
import type { Issue } from '../../../../../../../domain/entities/Issue';
import type { Project } from '../../../../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { StaleProjectItemError } from '../../../../../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import { GitHubRateLimitError } from '../../../../../../../adapter/repositories/issue/githubRateLimitRetry';
import {
  createGitHubConsoleProjectFieldOperationApplier,
  type GitHubConsoleProjectFieldOperationApplierDependencies,
} from './githubConsoleProjectFieldOperationApplier';
import type { ConsoleOperation } from '../../domain/consoleOperation';
import type { ConsoleProjectItemLocator } from '../../usecase/adapter-interface/consoleProjectItemLocator';

const projectCode = 'demo';
const projectId = 'project-1';
const itemId = 'item-1';
const itemUrl = 'https://github.com/example/repository/issues/1';

const makeHttpError = (
  status: number,
  headers: Record<string, string> = {},
): HTTPError => {
  const response = new Response('request failed', { status, headers });
  const request = new Request(itemUrl);
  const normalizedOptions: ConstructorParameters<typeof HTTPError>[2] = {
    method: 'get',
    headers: new Headers(),
    retry: {
      limit: 0,
      methods: [],
      statusCodes: [],
      afterStatusCodes: [],
      maxRetryAfter: Number.POSITIVE_INFINITY,
      backoffLimit: Number.POSITIVE_INFINITY,
      delay: () => 0,
      jitter: false,
      retryOnTimeout: false,
    },
    prefix: '',
    onDownloadProgress: undefined,
    onUploadProgress: undefined,
    context: {},
  };
  return new HTTPError(response, request, normalizedOptions);
};
const storyField: NonNullable<Project['story']> = {
  name: 'Story',
  fieldId: 'story-field',
  databaseId: 2,
  stories: [
    { id: 'story-1', name: 'Story One', color: 'BLUE', description: '' },
  ],
  workflowManagementStory: { id: 'workflow', name: 'Workflow' },
};
const nextActionHourField: NonNullable<Project['nextActionHour']> = {
  name: 'Next Action Hour',
  fieldId: 'hour-field',
  options: [{ id: 'hour-9', name: '9', color: 'GRAY', description: '' }],
};
const agentField: NonNullable<Project['agent']> = {
  name: 'Agent',
  fieldId: 'agent-field',
  options: [
    { id: 'agent-1', name: 'Agent One', color: 'PURPLE', description: '' },
  ],
};

const project = (changes: Partial<Project> = {}): Project => ({
  id: projectId,
  url: 'https://github.com/orgs/example/projects/1',
  databaseId: 1,
  name: 'Example',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'todo', name: 'Todo', color: 'GRAY', description: '' },
      { id: 'ok', name: 'OK', color: 'GREEN', description: '' },
      {
        id: 'awaiting',
        name: 'Awaiting Workspace',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'tmux',
        name: 'In Tmux by human',
        color: 'BLUE',
        description: '',
      },
    ],
  },
  nextActionDate: { name: 'Next Action Date', fieldId: 'date-field' },
  nextActionHour: nextActionHourField,
  story: storyField,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: {
    name: 'Depended Issues',
    fieldId: 'depended-field',
  },
  completionDate50PercentConfidence: null,
  agent: agentField,
  ...changes,
});

const issue = (changes: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'example/repository',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: 'Todo',
  story: null,
  storyOptionId: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: itemUrl,
  assignees: [],
  labels: [],
  org: 'example',
  repo: 'repository',
  body: '',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  agentOptionId: null,
  stateReason: null,
  ...changes,
});

const operation = (
  value: NonNullable<ConsoleOperation['value']>,
  changes: Partial<ConsoleOperation> = {},
): ConsoleOperation => ({
  operationId: 'operation-1',
  kind: value.kind,
  projectItemId: itemId,
  value,
  ...changes,
});

const dependenciesFor = (
  changes: Partial<GitHubConsoleProjectFieldOperationApplierDependencies> = {},
) => {
  const locator = mock<ConsoleProjectItemLocator>();
  locator.locate.mockResolvedValue({
    kind: 'found',
    location: {
      url: itemUrl,
      title: 'Issue',
      labels: [],
      isPullRequest: false,
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  });
  const repository = mock<IssueRepository>();
  repository.getProjectItemById.mockResolvedValue({
    itemId,
    projectId,
    url: itemUrl,
    isPr: false,
  });
  repository.get.mockResolvedValue(issue());
  repository.getIssueOrPullRequestComments.mockResolvedValue([]);
  const projectRepository = mock<ProjectRepository>();
  projectRepository.getProject.mockResolvedValue(project());
  const resolveProject = jest
    .fn<Promise<Project | null>, [projectCode: string]>()
    .mockResolvedValue(project());
  return {
    dependencies: {
      projectItemLocator: locator,
      resolveProject,
      projectRepository,
      resolveIssueRepository: jest.fn().mockReturnValue(repository),
      ...changes,
    },
    locator,
    repository,
    projectRepository,
    resolveProject,
  };
};

describe('createGitHubConsoleProjectFieldOperationApplier', () => {
  const supportedOperations = [
    ['Status', { kind: 'Status', statusName: 'OK', commentBody: null }],
    ['Story', { kind: 'Story', storyOptionId: 'story-1' }],
    ['Agent', { kind: 'Agent', agentOptionId: 'agent-1' }],
    [
      'NextActionDate',
      { kind: 'NextActionDate', nextActionDate: '2026-12-25' },
    ],
    ['NextActionHour', { kind: 'NextActionHour', nextActionHour: 9 }],
    [
      'DependedIssue',
      {
        kind: 'DependedIssue',
        dependedIssueUrls: ['https://github.com/example/repository/issues/2'],
      },
    ],
    ['InTmuxByHuman', { kind: 'InTmuxByHuman' }],
  ] satisfies ReadonlyArray<[string, NonNullable<ConsoleOperation['value']>]>;

  it.each(supportedOperations)(
    'supports and applies %s with the V1 core method shape',
    async (_, value) => {
      const setup = dependenciesFor();
      const applier = createGitHubConsoleProjectFieldOperationApplier(
        setup.dependencies,
      );
      const outcome = await applier.apply(projectCode, operation(value));
      expect(outcome).toEqual({ kind: 'applied' });
      expect(setup.repository.get).toHaveBeenCalledWith(itemUrl, project());
    },
  );

  it('writes status by option id and posts an idempotent marked comment first', async () => {
    const setup = dependenciesFor();
    setup.repository.getIssueOrPullRequestComments.mockResolvedValue([
      { id: 1, author: 'author', body: 'old', createdAt: new Date() },
    ]);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await applier.apply(
      projectCode,
      operation({ kind: 'Status', statusName: 'ok', commentBody: 'Approved' }),
    );
    expect(setup.repository.createCommentByUrl).toHaveBeenCalledWith(
      itemUrl,
      'Approved\n\n<!-- console-operation:operation-1 -->',
    );
    expect(setup.repository.updateStatus).toHaveBeenCalledWith(
      project(),
      expect.objectContaining({ itemId, url: itemUrl }),
      'ok',
      false,
    );
  });

  it('does not post a status comment when the status write is skipped', async () => {
    const setup = dependenciesFor();
    setup.repository.updateStatus.mockResolvedValue('skipped');
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );

    await expect(
      applier.apply(
        projectCode,
        operation({
          kind: 'Status',
          statusName: 'OK',
          commentBody: 'Approved',
        }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(setup.repository.createCommentByUrl).not.toHaveBeenCalled();
  });

  it('refuses a skipped status write without caching the refused target status', async () => {
    const setup = dependenciesFor();
    setup.repository.updateStatus.mockResolvedValue('skipped');
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );

    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'operationNotApplicable' });
    expect(setup.repository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'ok',
      false,
    );
  });

  it('posts an applied status comment once', async () => {
    const setup = dependenciesFor();
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );

    await applier.apply(
      projectCode,
      operation({ kind: 'Status', statusName: 'OK', commentBody: 'Approved' }),
    );

    expect(setup.repository.createCommentByUrl).toHaveBeenCalledTimes(1);
  });

  it('does not duplicate a status comment when the marker already exists', async () => {
    const setup = dependenciesFor();
    setup.repository.getIssueOrPullRequestComments.mockResolvedValue([
      {
        id: 1,
        author: 'author',
        body: '<!-- console-operation:operation-1 -->',
        createdAt: new Date(),
      },
    ]);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await applier.apply(
      projectCode,
      operation({ kind: 'Status', statusName: 'OK', commentBody: 'Approved' }),
    );
    expect(setup.repository.createCommentByUrl).not.toHaveBeenCalled();
  });

  it('clears nullable fields and converts the date at UTC midnight', async () => {
    const setup = dependenciesFor();
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await applier.apply(
      projectCode,
      operation({ kind: 'Story', storyOptionId: null }),
    );
    await applier.apply(
      projectCode,
      operation({ kind: 'NextActionDate', nextActionDate: '2026-12-25' }),
    );
    await applier.apply(
      projectCode,
      operation({ kind: 'NextActionHour', nextActionHour: null }),
    );
    expect(setup.repository.clearProjectField).toHaveBeenCalledWith(
      project(),
      'story-field',
      expect.objectContaining({ itemId, url: itemUrl }),
      false,
    );
    expect(setup.repository.updateNextActionDate).toHaveBeenCalledWith(
      itemUrl,
      project(),
      new Date('2026-12-25T00:00:00.000Z'),
      itemId,
      false,
    );
    expect(setup.repository.clearProjectField).toHaveBeenCalledWith(
      project(),
      'hour-field',
      expect.objectContaining({ itemId, url: itemUrl }),
      false,
    );
  });

  it('replaces or appends depended issue URLs as a unique comma-separated value', async () => {
    const setup = dependenciesFor();
    setup.repository.get.mockResolvedValue(
      issue({
        dependedIssueUrls: ['https://github.com/example/repository/issues/2'],
      }),
    );
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await applier.apply(
      projectCode,
      operation({
        kind: 'DependedIssue',
        dependedIssueUrls: ['https://github.com/example/repository/issues/3'],
        replaceExisting: false,
      }),
    );
    expect(setup.repository.replaceDependedIssueUrlField).toHaveBeenCalledWith(
      project(),
      expect.objectContaining({ itemId, url: itemUrl }),
      'https://github.com/example/repository/issues/2,https://github.com/example/repository/issues/3',
      false,
    );
  });

  const skippedClearAndDependencyWriteCases = [
    [
      'Story clear',
      { kind: 'Story', storyOptionId: null },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'clearProjectField')
          .mockResolvedValue('skipped');
      },
    ],
    [
      'NextActionDate clear',
      { kind: 'NextActionDate', nextActionDate: null },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'clearProjectField')
          .mockResolvedValue('skipped');
      },
    ],
    [
      'NextActionHour clear',
      { kind: 'NextActionHour', nextActionHour: null },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'clearProjectField')
          .mockResolvedValue('skipped');
      },
    ],
    [
      'DependedIssue write',
      {
        kind: 'DependedIssue',
        dependedIssueUrls: ['https://github.com/example/repository/issues/2'],
      },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'replaceDependedIssueUrlField')
          .mockResolvedValue('skipped');
      },
    ],
  ] satisfies ReadonlyArray<
    [
      string,
      NonNullable<ConsoleOperation['value']>,
      (repository: IssueRepository) => void,
    ]
  >;

  it.each(skippedClearAndDependencyWriteCases)(
    'rejects skipped %s as operationNotApplicable',
    async (_, fieldOperation, arrangeSkippedWrite) => {
      const setup = dependenciesFor();
      arrangeSkippedWrite(setup.repository);
      const applier = createGitHubConsoleProjectFieldOperationApplier(
        setup.dependencies,
      );

      await expect(
        applier.apply(projectCode, operation(fieldOperation)),
      ).resolves.toEqual({
        kind: 'rejected',
        reason: 'operationNotApplicable',
      });
    },
  );

  const skippedV2WriteCallCases = [
    [
      'Story set',
      { kind: 'Story', storyOptionId: 'story-1' },
      (repository: IssueRepository) => {
        jest.spyOn(repository, 'updateStory').mockResolvedValue('skipped');
      },
      (repository: IssueRepository) =>
        expect(repository.updateStory).toHaveBeenCalledWith(
          expect.objectContaining({ story: project().story }),
          expect.objectContaining({ itemId, url: itemUrl }),
          'story-1',
          false,
        ),
    ],
    [
      'Story clear',
      { kind: 'Story', storyOptionId: null },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'clearProjectField')
          .mockResolvedValue('skipped');
      },
      (repository: IssueRepository) =>
        expect(repository.clearProjectField).toHaveBeenCalledWith(
          project(),
          'story-field',
          expect.objectContaining({ itemId, url: itemUrl }),
          false,
        ),
    ],
    [
      'NextActionDate set',
      { kind: 'NextActionDate', nextActionDate: '2026-12-25' },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'updateNextActionDate')
          .mockResolvedValue('skipped');
      },
      (repository: IssueRepository) =>
        expect(repository.updateNextActionDate).toHaveBeenCalledWith(
          itemUrl,
          project(),
          new Date('2026-12-25T00:00:00.000Z'),
          itemId,
          false,
        ),
    ],
    [
      'NextActionDate clear',
      { kind: 'NextActionDate', nextActionDate: null },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'clearProjectField')
          .mockResolvedValue('skipped');
      },
      (repository: IssueRepository) =>
        expect(repository.clearProjectField).toHaveBeenCalledWith(
          project(),
          'date-field',
          expect.objectContaining({ itemId, url: itemUrl }),
          false,
        ),
    ],
    [
      'NextActionHour set',
      { kind: 'NextActionHour', nextActionHour: 9 },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'updateNextActionHour')
          .mockResolvedValue('skipped');
      },
      (repository: IssueRepository) =>
        expect(repository.updateNextActionHour).toHaveBeenCalledWith(
          project(),
          expect.objectContaining({ itemId, url: itemUrl }),
          9,
          false,
        ),
    ],
    [
      'NextActionHour clear',
      { kind: 'NextActionHour', nextActionHour: null },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'clearProjectField')
          .mockResolvedValue('skipped');
      },
      (repository: IssueRepository) =>
        expect(repository.clearProjectField).toHaveBeenCalledWith(
          project(),
          'hour-field',
          expect.objectContaining({ itemId, url: itemUrl }),
          false,
        ),
    ],
    [
      'DependedIssue set',
      {
        kind: 'DependedIssue',
        dependedIssueUrls: ['https://github.com/example/repository/issues/2'],
      },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'replaceDependedIssueUrlField')
          .mockResolvedValue('skipped');
      },
      (repository: IssueRepository) =>
        expect(repository.replaceDependedIssueUrlField).toHaveBeenCalledWith(
          project(),
          expect.objectContaining({ itemId, url: itemUrl }),
          'https://github.com/example/repository/issues/2',
          false,
        ),
    ],
  ] satisfies ReadonlyArray<
    [
      string,
      NonNullable<ConsoleOperation['value']>,
      (repository: IssueRepository) => void,
      (repository: IssueRepository) => void,
    ]
  >;

  it.each(skippedV2WriteCallCases)(
    'rejects skipped %s writes and disables refused-write caching',
    async (_, fieldOperation, arrangeSkippedWrite, assertWrite) => {
      const setup = dependenciesFor();
      arrangeSkippedWrite(setup.repository);
      const applier = createGitHubConsoleProjectFieldOperationApplier(
        setup.dependencies,
      );

      await expect(
        applier.apply(projectCode, operation(fieldOperation)),
      ).resolves.toEqual({
        kind: 'rejected',
        reason: 'operationNotApplicable',
      });
      assertWrite(setup.repository);
    },
  );

  it('rejects a status write for an already closed issue without writing', async () => {
    const setup = dependenciesFor();
    setup.repository.get.mockResolvedValue(issue({ isClosed: true }));
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );

    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      reason: 'projectItemClosedElsewhere',
    });
    expect(setup.repository.updateStatus).not.toHaveBeenCalled();
  });

  it.each([
    [
      'unknown locator item',
      async (setup: ReturnType<typeof dependenciesFor>) =>
        setup.locator.locate.mockResolvedValue({ kind: 'unknownItem' }),
    ],
    [
      'cross-project direct item',
      async (setup: ReturnType<typeof dependenciesFor>) =>
        setup.repository.getProjectItemById.mockResolvedValue({
          itemId,
          projectId: 'other',
          url: itemUrl,
          isPr: false,
        }),
    ],
    [
      'cross-item live read',
      async (setup: ReturnType<typeof dependenciesFor>) =>
        setup.repository.get.mockResolvedValue(issue({ itemId: 'other' })),
    ],
    [
      'stale write',
      async (setup: ReturnType<typeof dependenciesFor>) =>
        setup.repository.updateStatus.mockRejectedValue(
          new StaleProjectItemError(itemId),
        ),
    ],
  ])('rejects %s as projectItemNotFound', async (_, arrange) => {
    const setup = dependenciesFor();
    await arrange(setup);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'projectItemNotFound' });
  });

  it('rejects skipped agent writes as projectItemNotFound', async () => {
    const setup = dependenciesFor();
    setup.repository.setIssueAgentField.mockResolvedValue('skipped');
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Agent', agentOptionId: 'agent-1' }),
      ),
    ).resolves.toEqual({ kind: 'rejected', reason: 'projectItemNotFound' });
  });

  const skippedWriteCases = [
    [
      'Status',
      { kind: 'Status', statusName: 'OK', commentBody: null },
      (repository: IssueRepository) => {
        jest.spyOn(repository, 'updateStatus').mockResolvedValue('skipped');
      },
    ],
    [
      'Story',
      { kind: 'Story', storyOptionId: 'story-1' },
      (repository: IssueRepository) => {
        jest.spyOn(repository, 'updateStory').mockResolvedValue('skipped');
      },
    ],
    [
      'NextActionDate',
      { kind: 'NextActionDate', nextActionDate: '2026-12-25' },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'updateNextActionDate')
          .mockResolvedValue('skipped');
      },
    ],
    [
      'NextActionHour',
      { kind: 'NextActionHour', nextActionHour: 9 },
      (repository: IssueRepository) => {
        jest
          .spyOn(repository, 'updateNextActionHour')
          .mockResolvedValue('skipped');
      },
    ],
  ] satisfies ReadonlyArray<
    [
      string,
      NonNullable<ConsoleOperation['value']>,
      (repository: IssueRepository) => void,
    ]
  >;

  it.each(skippedWriteCases)(
    'rejects skipped %s writes as operationNotApplicable',
    async (_, fieldOperation, arrangeSkippedWrite) => {
      const setup = dependenciesFor();
      arrangeSkippedWrite(setup.repository);
      const applier = createGitHubConsoleProjectFieldOperationApplier(
        setup.dependencies,
      );
      await expect(
        applier.apply(projectCode, operation(fieldOperation)),
      ).resolves.toEqual({
        kind: 'rejected',
        reason: 'operationNotApplicable',
      });
    },
  );

  const missingFieldCases = [
    [
      'story',
      { ...project(), story: null },
      { kind: 'Story', storyOptionId: 'story-1' },
      (repository: IssueRepository) =>
        expect(repository.updateStory).not.toHaveBeenCalled(),
    ],
    [
      'agent',
      { ...project(), agent: null },
      { kind: 'Agent', agentOptionId: 'agent-1' },
      (repository: IssueRepository) =>
        expect(repository.setIssueAgentField).not.toHaveBeenCalled(),
    ],
    [
      'next action date',
      { ...project(), nextActionDate: null },
      { kind: 'NextActionDate', nextActionDate: '2026-12-25' },
      (repository: IssueRepository) =>
        expect(repository.updateNextActionDate).not.toHaveBeenCalled(),
    ],
    [
      'next action hour',
      { ...project(), nextActionHour: null },
      { kind: 'NextActionHour', nextActionHour: 9 },
      (repository: IssueRepository) =>
        expect(repository.updateNextActionHour).not.toHaveBeenCalled(),
    ],
    [
      'depended issue',
      { ...project(), dependedIssueUrlSeparatedByComma: null },
      {
        kind: 'DependedIssue',
        dependedIssueUrls: ['https://github.com/example/repository/issues/2'],
      },
      (repository: IssueRepository) =>
        expect(repository.replaceDependedIssueUrlField).not.toHaveBeenCalled(),
    ],
  ] satisfies ReadonlyArray<
    [
      string,
      Project,
      NonNullable<ConsoleOperation['value']>,
      (repository: IssueRepository) => void,
    ]
  >;

  it.each(missingFieldCases)(
    'rejects a missing %s field before writing that field',
    async (_, missingProject, missingFieldOperation, assertNoWrite) => {
      const setup = dependenciesFor();
      setup.resolveProject.mockResolvedValue(missingProject);
      const applier = createGitHubConsoleProjectFieldOperationApplier(
        setup.dependencies,
      );
      await expect(
        applier.apply(projectCode, operation(missingFieldOperation)),
      ).resolves.toEqual({ kind: 'rejected', reason: 'projectFieldNotFound' });
      assertNoWrite(setup.repository);
    },
  );

  it('rejects missing options, including an option removed after one project reread', async () => {
    const setup = dependenciesFor();
    setup.projectRepository.getProject.mockResolvedValue({
      ...project(),
      status: { ...project().status, statuses: [] },
    });
    setup.repository.updateStatus.mockRejectedValue(new Error('stale option'));
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'Missing', commentBody: null }),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      reason: 'projectFieldOptionNotFound',
    });
    expect(setup.projectRepository.getProject).toHaveBeenCalledWith(projectId);
  });

  it.each([
    [
      'status name',
      {
        ...project(),
        status: {
          ...project().status,
          statuses: [
            { id: 'todo', name: 'Todo', color: 'GRAY', description: '' },
          ],
        },
      },
      project(),
      { kind: 'Status', statusName: 'ok', commentBody: null },
      (repository: IssueRepository) =>
        expect(repository.updateStatus).toHaveBeenCalledWith(
          project(),
          expect.objectContaining({ itemId, url: itemUrl }),
          'ok',
          false,
        ),
    ],
    [
      'story option id',
      {
        ...project(),
        story: { ...storyField, stories: [] },
      },
      project(),
      { kind: 'Story', storyOptionId: 'story-1' },
      (repository: IssueRepository) =>
        expect(repository.updateStory).toHaveBeenCalledWith(
          expect.objectContaining({ story: project().story }),
          expect.objectContaining({ itemId, url: itemUrl }),
          'story-1',
          false,
        ),
    ],
    [
      'agent option id',
      { ...project(), agent: { ...agentField, options: [] } },
      project(),
      { kind: 'Agent', agentOptionId: 'agent-1' },
      (repository: IssueRepository) =>
        expect(repository.setIssueAgentField).toHaveBeenCalledWith(
          itemUrl,
          project(),
          'agent-1',
        ),
    ],
  ] satisfies ReadonlyArray<
    [
      string,
      Project,
      Project,
      NonNullable<ConsoleOperation['value']>,
      (repository: IssueRepository) => void,
    ]
  >)(
    'applies a %s option found by the project reread',
    async (_, initialProject, rereadProject, fieldOperation, assertWrite) => {
      const setup = dependenciesFor();
      setup.resolveProject.mockResolvedValue(initialProject);
      setup.projectRepository.getProject.mockResolvedValue(rereadProject);
      const applier = createGitHubConsoleProjectFieldOperationApplier(
        setup.dependencies,
      );
      await expect(
        applier.apply(projectCode, operation(fieldOperation)),
      ).resolves.toEqual({ kind: 'applied' });
      assertWrite(setup.repository);
      expect(setup.projectRepository.getProject).toHaveBeenCalledWith(
        projectId,
      );
    },
  );

  it('rejects a failed write when the reread project no longer has the option', async () => {
    const setup = dependenciesFor();
    setup.resolveProject.mockResolvedValue({
      ...project(),
      status: { ...project().status, statuses: [] },
    });
    setup.projectRepository.getProject.mockResolvedValue({
      ...project(),
      status: { ...project().status, statuses: [] },
    });
    setup.repository.updateStatus.mockRejectedValue(new Error('write failed'));
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'Missing', commentBody: null }),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      reason: 'projectFieldOptionNotFound',
    });
  });

  it('throws a failed write when the reread project still has the option', async () => {
    const setup = dependenciesFor();
    const writeError = new Error('write failed');
    setup.repository.updateStatus.mockRejectedValue(writeError);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).rejects.toBe(writeError);
  });

  it('applies an integer next action hour when no matching option exists', async () => {
    const setup = dependenciesFor();
    setup.resolveProject.mockResolvedValue({
      ...project(),
      nextActionHour: { ...nextActionHourField, options: [] },
    });
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'NextActionHour', nextActionHour: 17 }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    expect(setup.repository.updateNextActionHour).toHaveBeenCalledWith(
      expect.objectContaining({
        nextActionHour: { ...nextActionHourField, options: [] },
      }),
      expect.objectContaining({ itemId, url: itemUrl }),
      17,
      false,
    );
    expect(setup.projectRepository.getProject).not.toHaveBeenCalled();
  });

  it.each([
    new GitHubRateLimitError('rate limit'),
    makeHttpError(503),
    makeHttpError(429),
    makeHttpError(403, { 'x-ratelimit-remaining': '0' }),
    makeHttpError(403, { 'retry-after': '1' }),
    new TimeoutError(new Request(itemUrl)),
    new TypeError('fetch failed'),
  ])('maps transient GitHub failures to retryable', async (error) => {
    const setup = dependenciesFor();
    setup.repository.get.mockRejectedValue(error);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
  });

  it.each([
    makeHttpError(403),
    new TypeError('Cannot read properties of undefined'),
  ])('throws non-retryable errors unchanged', async (error) => {
    const setup = dependenciesFor();
    setup.repository.get.mockRejectedValue(error);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).rejects.toBe(error);
  });

  it('throws non-retryable errors and resolves missing projects or values as errors', async () => {
    const setup = dependenciesFor();
    setup.resolveProject.mockResolvedValue(null);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).rejects.toThrow(/demo.*operation-1/);
    setup.resolveProject.mockResolvedValue(project());
    setup.locator.locate.mockResolvedValue({ kind: 'unknownProject' });
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).rejects.toThrow(/demo.*operation-1/);
    setup.locator.locate.mockResolvedValue({
      kind: 'found',
      location: {
        url: itemUrl,
        title: 'Issue',
        labels: [],
        isPullRequest: false,
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    setup.repository.get.mockRejectedValue(new Error('programming error'));
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).rejects.toThrow('programming error');
  });

  it('returns unsupportedKind without writing and reads live state without writing', async () => {
    const setup = dependenciesFor();
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({
          kind: 'Triage',
          triageAction: 'unnecessary',
          commentBody: null,
        }),
      ),
    ).resolves.toEqual({ kind: 'unsupportedKind', operationKind: 'Triage' });
    await expect(
      applier.readApplicationState(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).resolves.toEqual({ kind: 'notApplied' });
    expect(setup.repository.updateStatus).not.toHaveBeenCalled();
  });

  it('recognizes a live status target absent from the cached project options', async () => {
    const setup = dependenciesFor();
    setup.resolveProject.mockResolvedValue({
      ...project(),
      status: { ...project().status, statuses: [] },
    });
    setup.repository.get.mockResolvedValue(issue({ status: 'OK' }));
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.readApplicationState(
        projectCode,
        operation({ kind: 'Status', statusName: 'ok', commentBody: null }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
  });

  it('recognizes applied status comments and append targets, and reports unreadable transient reads', async () => {
    const setup = dependenciesFor();
    setup.repository.get.mockResolvedValue(
      issue({ status: 'OK', dependedIssueUrls: ['a', 'b'] }),
    );
    setup.repository.getIssueOrPullRequestComments.mockResolvedValue([
      {
        id: 1,
        author: 'author',
        body: '<!-- console-operation:operation-1 -->',
        createdAt: new Date(),
      },
    ]);
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.readApplicationState(
        projectCode,
        operation({ kind: 'Status', statusName: 'ok', commentBody: 'body' }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    await expect(
      applier.readApplicationState(
        projectCode,
        operation({
          kind: 'DependedIssue',
          dependedIssueUrls: ['a'],
          replaceExisting: false,
        }),
      ),
    ).resolves.toEqual({ kind: 'applied' });
    setup.repository.get.mockRejectedValue(new TypeError('fetch failed'));
    await expect(
      applier.readApplicationState(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).resolves.toEqual({ kind: 'unreadable' });
    expect(setup.repository.updateStatus).not.toHaveBeenCalled();
  });
});
