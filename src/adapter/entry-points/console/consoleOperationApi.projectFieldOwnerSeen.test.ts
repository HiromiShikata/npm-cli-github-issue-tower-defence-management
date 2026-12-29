import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  handleSetDependedIssueUrl,
  handleTriage,
  type ConsoleOperationContext,
} from './consoleOperationApi';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { createLiveIssueReplayGuard } from './consoleRateLimitWriteRouting';
import {
  resendQueuedRateLimitWrites,
  wrapWithRateLimitWriteQueue,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';

const issueUrl = 'https://github.com/acme/portal/issues/1';
const resetAt = '2026-10-25T00:01:00.000Z';

const issueWith = (fields: Partial<Issue>): Issue => ({
  ...mock<Issue>(),
  url: issueUrl,
  itemId: 'PVTI_item',
  nextActionDate: null,
  nextActionHour: null,
  agentOptionId: null,
  dependedIssueUrls: [],
  ...fields,
});

const project = {
  ...mock<Project>(),
  id: 'PVT_project',
  url: 'https://github.com/orgs/acme/projects/1',
  nextActionDate: { name: 'Next Action Date', fieldId: 'date-field' },
  agent: { name: 'Agent', fieldId: 'agent-field', options: [] },
  dependedIssueUrlSeparatedByComma: {
    name: 'Depended Issue URL',
    fieldId: 'depended-field',
  },
} satisfies Project;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isProjectArgument = (
  value: unknown,
): value is Parameters<IssueRepository['setIssueAgentField']>[1] =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.url === 'string';

const setIssueAgentFieldFromUnknownArgs = (
  repository: IssueRepository,
  args: unknown[],
): ReturnType<IssueRepository['setIssueAgentField']> => {
  const [issueUrl, projectArgument, agentOptionId] = args;
  if (
    typeof issueUrl !== 'string' ||
    !isProjectArgument(projectArgument) ||
    typeof agentOptionId !== 'string'
  ) {
    throw new Error('unexpected setIssueAgentField arguments');
  }
  return repository.setIssueAgentField(
    issueUrl,
    projectArgument,
    agentOptionId,
  );
};

const queueFor = (): {
  queue: RateLimitWriteQueue;
  items: RateLimitQueuedWrite[];
} => {
  const items: RateLimitQueuedWrite[] = [];
  return {
    items,
    queue: {
      append: (item) => items.push(item),
      list: () => [...items],
      update: (item) => {
        const index = items.findIndex((stored) => stored.id === item.id);
        if (index >= 0) items[index] = item;
      },
      remove: (id) => {
        const index = items.findIndex((stored) => stored.id === id);
        if (index >= 0) items.splice(index, 1);
      },
      deadLetter: (id) => {
        const index = items.findIndex((stored) => stored.id === id);
        if (index >= 0) items.splice(index, 1);
      },
    },
  };
};

const contextFor = (repository: IssueRepository): ConsoleOperationContext => ({
  resolveIssueRepository: () => repository,
  resolveProject: async () => ({ pjcode: 'acme', project }),
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: () => true,
  consoleDataOutputDir: null,
  issueAttachmentRepository: null,
  resolveProjectRepository: null,
  invalidateProject: null,
  updateProjectCacheEntry: null,
  patchItemIntoQueuedTab: null,
  resolveWorkflowProjectBinding: null,
  workflowRepositoryNameWithOwner: null,
});

describe('console project-field owner-seen values', () => {
  it.each([
    {
      name: 'next-action date',
      field: 'nextActionDate' as const,
      method: 'updateNextActionDate' as const,
      cachedIssue: issueWith({
        nextActionDate: new Date('2026-10-25T00:00:00.000Z'),
      }),
      invoke: (context: ConsoleOperationContext) =>
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_next_action_date',
          issueUrl,
          projectItemId: 'PVTI_item',
          nextActionDate: '2026-10-26',
        }),
      expected: '2026-10-25',
    },
    {
      name: 'agent',
      field: 'agentOptionId' as const,
      method: 'setIssueAgentField' as const,
      cachedIssue: issueWith({ agentOptionId: 'agent-before' }),
      invoke: (context: ConsoleOperationContext) =>
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_agent',
          issueUrl,
          projectItemId: 'PVTI_item',
          agentOptionId: 'agent-after',
        }),
      expected: 'agent-before',
    },
    {
      name: 'depended issue URL',
      field: 'dependedIssueUrls' as const,
      method: 'setDependedIssueUrl' as const,
      cachedIssue: issueWith({
        dependedIssueUrls: ['https://github.com/acme/portal/issues/2'],
      }),
      invoke: (context: ConsoleOperationContext) =>
        handleSetDependedIssueUrl(context, {
          pjcode: 'acme',
          issueUrl,
          dependedIssueUrl: 'https://github.com/acme/portal/issues/3',
        }),
      expected: ['https://github.com/acme/portal/issues/2'],
    },
  ])(
    'stores the cached $name as owner-seen when rate limited',
    async (testCase) => {
      const repository = mock<IssueRepository>();
      repository.getIssueByUrl.mockResolvedValue(testCase.cachedIssue);
      repository.getIssueByUrlForWritePreRead.mockResolvedValue(
        testCase.cachedIssue,
      );
      repository.getProjectItemById.mockResolvedValue({
        itemId: 'PVTI_item',
        projectId: project.id,
        url: issueUrl,
        isPr: false,
      });
      repository[testCase.method].mockRejectedValue(
        new GitHubRateLimitError('owner token is rate limited', resetAt),
      );
      const { queue, items } = queueFor();
      const queuedRepository = wrapWithRateLimitWriteQueue({
        target: repository,
        methodNames: [testCase.method],
        tokenKey: issueUrl,
        queue,
        now: () => new Date('2026-10-25T00:00:00.000Z'),
        log: () => undefined,
      });

      await testCase.invoke(contextFor(queuedRepository));

      expect(items).toHaveLength(1);
      expect(items[0]?.ownerSeen).toEqual(
        expect.objectContaining({ [testCase.field]: testCase.expected }),
      );
    },
  );

  it.each([
    {
      name: 'next-action date',
      field: 'nextActionDate' as const,
      method: 'updateNextActionDate' as const,
      cachedIssue: issueWith({ nextActionDate: null }),
      invoke: (context: ConsoleOperationContext) =>
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_next_action_date',
          issueUrl,
          projectItemId: 'PVTI_item',
          nextActionDate: '2026-10-26',
        }),
    },
    {
      name: 'agent',
      field: 'agentOptionId' as const,
      method: 'setIssueAgentField' as const,
      cachedIssue: issueWith({ agentOptionId: null }),
      invoke: (context: ConsoleOperationContext) =>
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_agent',
          issueUrl,
          projectItemId: 'PVTI_item',
          agentOptionId: 'agent-after',
        }),
    },
  ])('stores null for an empty cached $name field', async (testCase) => {
    const repository = mock<IssueRepository>();
    repository.getIssueByUrl.mockResolvedValue(testCase.cachedIssue);
    repository.getProjectItemById.mockResolvedValue({
      itemId: 'PVTI_item',
      projectId: project.id,
      url: issueUrl,
      isPr: false,
    });
    repository[testCase.method].mockRejectedValue(
      new GitHubRateLimitError('owner token is rate limited', resetAt),
    );
    const { queue, items } = queueFor();
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: [testCase.method],
      tokenKey: issueUrl,
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });

    await testCase.invoke(contextFor(queuedRepository));

    expect(items[0]?.ownerSeen).toEqual(
      expect.objectContaining({ [testCase.field]: null }),
    );
  });

  it('replays an unchanged queued project write and skips a changed one with a comment', async () => {
    const repository = mock<IssueRepository>();
    repository.getIssueByUrl.mockResolvedValue(
      issueWith({ agentOptionId: 'agent-before' }),
    );
    repository.getIssueByUrlForWritePreRead.mockResolvedValue(
      issueWith({ agentOptionId: 'agent-before' }),
    );
    repository.getProjectItemById.mockResolvedValue({
      itemId: 'PVTI_item',
      projectId: project.id,
      url: issueUrl,
      isPr: false,
    });
    repository.setIssueAgentField.mockRejectedValue(
      new GitHubRateLimitError('owner token is rate limited', resetAt),
    );
    const { queue, items } = queueFor();
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['setIssueAgentField'],
      tokenKey: issueUrl,
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });
    await handleTriage(contextFor(queuedRepository), {
      pjcode: 'acme',
      action: 'set_agent',
      issueUrl,
      projectItemId: 'PVTI_item',
      agentOptionId: 'agent-after',
    });
    const [item] = items;
    const createCommentByUrl = jest.fn().mockResolvedValue(undefined);
    const guard = createLiveIssueReplayGuard({
      readLiveIssue: async () => ({ agentOptionId: 'agent-before' }),
      log: () => undefined,
    });
    repository.setIssueAgentField.mockResolvedValue('applied');

    const unchanged = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        setIssueAgentField: (...args: unknown[]) =>
          setIssueAgentFieldFromUnknownArgs(repository, args),
      }),
      shouldSend: guard,
      now: () => new Date('2026-10-25T00:02:00.000Z'),
      log: () => undefined,
    });
    expect(unchanged.sent).toBe(1);
    expect(repository.setIssueAgentField).toHaveBeenCalledTimes(2);

    const secondQueue = queueFor();
    secondQueue.items.push({ ...item, id: 'second-write' });
    const changedGuard = createLiveIssueReplayGuard({
      readLiveIssue: async () => ({ agentOptionId: 'agent-changed' }),
      log: () => undefined,
    });
    const changed = await resendQueuedRateLimitWrites({
      queue: secondQueue.queue,
      resolveTarget: () => ({
        setIssueAgentField: (...args: unknown[]) =>
          setIssueAgentFieldFromUnknownArgs(repository, args),
      }),
      shouldSend: changedGuard,
      postSkippedWriteRecord: async (record) => {
        await createCommentByUrl(record.issueUrl, record.text);
      },
      now: () => new Date('2026-10-25T00:02:00.000Z'),
      log: () => undefined,
    });
    expect(changed.sent).toBe(0);
    expect(repository.setIssueAgentField).toHaveBeenCalledTimes(2);
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
  });
});
