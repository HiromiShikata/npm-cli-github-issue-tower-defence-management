import { mock } from 'jest-mock-extended';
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
  nextActionHour: {
    name: 'Next Action Hour',
    fieldId: 'hour-field',
    options: [{ id: 'hour-9', name: '9', color: 'GRAY', description: '' }],
  },
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 2,
    stories: [
      { id: 'story-1', name: 'Story One', color: 'BLUE', description: '' },
    ],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: {
    name: 'Depended Issues',
    fieldId: 'depended-field',
  },
  completionDate50PercentConfidence: null,
  agent: {
    name: 'Agent',
    fieldId: 'agent-field',
    options: [
      { id: 'agent-1', name: 'Agent One', color: 'PURPLE', description: '' },
    ],
  },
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
  return {
    dependencies: {
      projectItemLocator: locator,
      resolveProject: jest.fn().mockResolvedValue(project()),
      projectRepository,
      resolveIssueRepository: jest.fn().mockReturnValue(repository),
      ...changes,
    },
    locator,
    repository,
    projectRepository,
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
    );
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
    );
    expect(setup.repository.updateNextActionDate).toHaveBeenCalledWith(
      itemUrl,
      project(),
      new Date('2026-12-25T00:00:00.000Z'),
      itemId,
    );
    expect(setup.repository.clearProjectField).toHaveBeenCalledWith(
      project(),
      'hour-field',
      expect.objectContaining({ itemId, url: itemUrl }),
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
    );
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
      const setup = dependenciesFor({
        resolveProject: jest.fn().mockResolvedValue(missingProject),
      });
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
    new GitHubRateLimitError('rate limit'),
    Object.assign(new Error('server'), { status: 503 }),
    Object.assign(new Error('too many'), { status: 429 }),
    Object.assign(new Error('limited'), {
      status: 403,
      headers: new Headers({ 'x-ratelimit-remaining': '0' }),
    }),
    Object.assign(new Error('retry'), {
      status: 403,
      headers: new Headers({ 'retry-after': '1' }),
    }),
    Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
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

  it('throws non-retryable errors and resolves missing projects or values as errors', async () => {
    const setup = dependenciesFor({
      resolveProject: jest.fn().mockResolvedValue(null),
    });
    const applier = createGitHubConsoleProjectFieldOperationApplier(
      setup.dependencies,
    );
    await expect(
      applier.apply(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).rejects.toThrow(/demo.*operation-1/);
    setup.dependencies.resolveProject.mockResolvedValue(project());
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
    setup.repository.get.mockRejectedValue(new TypeError('offline'));
    await expect(
      applier.readApplicationState(
        projectCode,
        operation({ kind: 'Status', statusName: 'OK', commentBody: null }),
      ),
    ).resolves.toEqual({ kind: 'unreadable' });
    expect(setup.repository.updateStatus).not.toHaveBeenCalled();
  });
});
