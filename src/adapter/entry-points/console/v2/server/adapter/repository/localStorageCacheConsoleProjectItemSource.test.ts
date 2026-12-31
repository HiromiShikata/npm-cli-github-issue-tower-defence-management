import type { CachedProjectIssues } from '../../../../../../repositories/ProjectIssuesCacheRepository';
import type { Project } from '../../../../../../../domain/entities/Project';
import type { Issue } from '../../../../../../../domain/entities/Issue';
import {
  ProjectIssuesCacheRepository,
  ProjectIssuesCacheDependencies,
} from '../../../../../../repositories/ProjectIssuesCacheRepository';
import { withInMemoryPendingPatches } from '../../../../../../repositories/projectIssuesCacheTestHelper';
import { createLocalStorageCacheConsoleProjectItemSource } from './localStorageCacheConsoleProjectItemSource';

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'owner/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/owner/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'owner',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-23T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const project: Project = {
  id: 'project-id',
  url: 'https://github.com/users/owner/projects/1',
  databaseId: 1,
  name: 'Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: [
      { id: 'status-todo', name: 'Todo', color: 'GRAY', description: '' },
      { id: 'status-done', name: 'Done', color: 'GREEN', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story-field-id',
    databaseId: 2,
    stories: [
      {
        id: 'story-1',
        name: 'First',
        color: 'RED',
        description: 'First story',
      },
      {
        id: 'story-2',
        name: 'Second',
        color: 'BLUE',
        description: 'Second story',
      },
    ],
    workflowManagementStory: { id: 'workflow', name: 'Workflow' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const cached = (
  issues: Issue[],
  itemUpdatedAtByItemId: Record<string, string>,
  cachedProject: Project = project,
): CachedProjectIssues => ({
  lastFetchedAt: '2026-12-24T00:00:00.000Z',
  lastFullFetchAt: '2026-12-24T00:00:00.000Z',
  project: cachedProject,
  issues,
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId,
});

describe('createLocalStorageCacheConsoleProjectItemSource', () => {
  const settingsReader = {
    readSettings: async () => ({}),
    readMaximumPreparingIssuesCount: async () => null,
  };

  it('formats a next action date read from JSON cache data', async () => {
    const storedValues = new Map<string, string>();
    const cache: ProjectIssuesCacheDependencies = withInMemoryPendingPatches({
      getSingle: async (key) => {
        const storedValue = storedValues.get(key);
        if (storedValue === undefined) return null;
        const parsed: unknown = JSON.parse(storedValue);
        return parsed;
      },
      setSingle: async (key, value) => {
        storedValues.set(key, JSON.stringify(value));
      },
      withLock: async (_key, fn) => fn(),
    });
    await cache.setSingle('allIssues-project-1', {
      lastFetchedAt: '2026-12-24T00:00:00.000Z',
      lastFullFetchAt: '2026-12-24T00:00:00.000Z',
      project,
      issues: [
        {
          ...createIssue(),
          nextActionDate: '2027-01-22T00:00:00.000Z',
        },
      ],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: { 'item-1': '2026-12-24T00:00:00.000Z' },
    });
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: (projectId) =>
          new ProjectIssuesCacheRepository(cache).read(projectId),
      },
      settingsReader,
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toMatchObject({
      kind: 'found',
      projectItems: [{ nextActionDate: '2027-01-22' }],
    });
  });

  it('returns unknownProject without reading when project resolution returns null', async () => {
    const read = jest.fn(async () => cached([], {}));
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => null,
      projectIssuesCacheReader: { read },
      settingsReader,
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toEqual({
      kind: 'unknownProject',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('returns unknownProject when the cache is absent', async () => {
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: { read: async () => null },
      settingsReader,
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toEqual({
      kind: 'unknownProject',
    });
  });

  it('maps cached issues in order to project items', async () => {
    const issues = [
      createIssue({
        itemId: 'pr-1',
        isPr: true,
        number: 10,
        title: 'Pull request',
        status: null,
        storyOptionId: undefined,
        agent: undefined,
        nextActionDate: new Date('2026-12-24T23:30:00Z'),
        nextActionHour: 23,
      }),
      createIssue({
        itemId: 'issue-2',
        isPr: false,
        number: 2,
        title: 'Issue two',
        status: 'Done',
        storyOptionId: null,
        nextActionDate: null,
      }),
    ];
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: async () =>
          cached(issues, {
            'pr-1': '2026-12-24T12:00:00.000Z',
            'issue-2': '2026-12-24T13:00:00.000Z',
          }),
      },
      settingsReader,
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toEqual({
      kind: 'found',
      generatedAt: '2026-12-24T00:00:00.000Z',
      project: {
        pjcode: 'UMINO-1',
        name: 'Project',
        githubProjectUrl: 'https://github.com/users/owner/projects/1',
        statusOptions: [
          { name: 'Todo', color: 'GRAY' },
          { name: 'Done', color: 'GREEN' },
        ],
        nameWithOwner: 'owner/repo',
        maximumPreparingIssuesCount: null,
      },
      stories: [
        {
          storyOptionId: 'story-1',
          name: 'First',
          color: 'RED',
          description: 'First story',
          order: 0,
        },
        {
          storyOptionId: 'story-2',
          name: 'Second',
          color: 'BLUE',
          description: 'Second story',
          order: 1,
        },
      ],
      projectItems: [
        {
          projectItemId: 'pr-1',
          kind: 'PullRequest',
          number: 10,
          title: 'Pull request',
          status: '',
          storyOptionId: null,
          agent: null,
          nextActionDate: '2026-12-24',
          nextActionHour: 23,
          updatedAt: '2026-12-24T12:00:00.000Z',
          isClosed: false,
          assigneeLogins: [],
          dependedIssueUrls: [],
          statusLabelTargetStatus: null,
          hasStatusLabelMismatch: false,
        },
        {
          projectItemId: 'issue-2',
          kind: 'Issue',
          number: 2,
          title: 'Issue two',
          status: 'Done',
          storyOptionId: null,
          agent: null,
          nextActionDate: null,
          nextActionHour: null,
          updatedAt: '2026-12-24T13:00:00.000Z',
          isClosed: false,
          assigneeLogins: [],
          dependedIssueUrls: [],
          statusLabelTargetStatus: null,
          hasStatusLabelMismatch: false,
        },
      ],
    });
  });

  it('maps project options, settings, and generated time from the cache', async () => {
    const readSettings = jest.fn().mockResolvedValue({
      assigneeLogin: 'alice',
      visibleAssigneeLogins: ['alice', 'bob'],
      workflowBlockerStoryName: 'Blocked',
    });
    const readMaximumPreparingIssuesCount = jest.fn().mockResolvedValue(12);
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: async () =>
          cached(
            [],
            {},
            {
              ...project,
              agent: {
                name: 'Agent',
                fieldId: 'agent-field-id',
                options: [
                  {
                    id: 'agent-1',
                    name: 'Alice',
                    color: 'BLUE',
                    description: '',
                  },
                ],
              },
            },
          ),
      },
      settingsReader: { readSettings, readMaximumPreparingIssuesCount },
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toMatchObject({
      kind: 'found',
      project: {
        statusOptions: [
          { name: 'Todo', color: 'GRAY' },
          { name: 'Done', color: 'GREEN' },
        ],
        agentOptions: [
          { agentOptionId: 'agent-1', name: 'Alice', color: 'BLUE' },
        ],
        assigneeLogin: 'alice',
        visibleAssigneeLogins: ['alice', 'bob'],
        workflowBlockerStoryName: 'Blocked',
        maximumPreparingIssuesCount: 12,
      },
      generatedAt: '2026-12-24T00:00:00.000Z',
    });
    expect(readSettings).toHaveBeenCalledWith('UMINO-1');
    expect(readMaximumPreparingIssuesCount).toHaveBeenCalledWith(
      'UMINO-1',
      'https://github.com/users/owner/projects/1',
    );
  });

  it.each([
    {
      name: 'sets nameWithOwner to the configured defaultTaskNameWithOwner',
      settings: { defaultTaskNameWithOwner: 'example/acme' },
      expectedNameWithOwner: 'example/acme',
    },
    {
      name: 'leaves nameWithOwner absent when no defaultTaskNameWithOwner is configured',
      settings: {},
      expectedNameWithOwner: undefined,
    },
  ])('$name', async ({ settings, expectedNameWithOwner }) => {
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: { read: async () => cached([], {}) },
      settingsReader: {
        readSettings: jest.fn().mockResolvedValue(settings),
        readMaximumPreparingIssuesCount: async () => null,
      },
    });

    const result = await source.readCurrent('UMINO-1');
    expect(result).toMatchObject({ kind: 'found' });
    if (expectedNameWithOwner === undefined) {
      expect(result).not.toHaveProperty('project.nameWithOwner');
    } else {
      expect(result).toMatchObject({
        project: { nameWithOwner: expectedNameWithOwner },
      });
    }
  });

  it.each([
    {
      name: 'uses the configured defaultTaskNameWithOwner over the cached issues',
      settings: { defaultTaskNameWithOwner: 'example/acme' },
      issueNameWithOwners: ['cached/first', 'cached/second'],
      expectedNameWithOwner: 'example/acme',
    },
    {
      name: 'falls back to the first cached issue with a non-empty nameWithOwner',
      settings: {},
      issueNameWithOwners: ['', 'cached/first', 'cached/second'],
      expectedNameWithOwner: 'cached/first',
    },
    {
      name: 'leaves nameWithOwner absent when no cached issue has a non-empty nameWithOwner',
      settings: {},
      issueNameWithOwners: ['', ''],
      expectedNameWithOwner: undefined,
    },
  ])(
    '$name',
    async ({ settings, issueNameWithOwners, expectedNameWithOwner }) => {
      const issues = issueNameWithOwners.map((nameWithOwner, index) =>
        createIssue({
          itemId: `item-${index + 1}`,
          number: index + 1,
          nameWithOwner,
        }),
      );
      const itemUpdatedAtByItemId = Object.fromEntries(
        issues.map((issue) => [issue.itemId, '2026-12-24T12:00:00.000Z']),
      );
      const source = createLocalStorageCacheConsoleProjectItemSource({
        resolveProjectId: async () => 'project-1',
        projectIssuesCacheReader: {
          read: async () => cached(issues, itemUpdatedAtByItemId),
        },
        settingsReader: {
          readSettings: jest.fn().mockResolvedValue(settings),
          readMaximumPreparingIssuesCount: async () => null,
        },
      });

      const result = await source.readCurrent('UMINO-1');
      expect(result).toMatchObject({ kind: 'found' });
      if (expectedNameWithOwner === undefined) {
        expect(result).not.toHaveProperty('project.nameWithOwner');
      } else {
        expect(result).toMatchObject({
          project: { nameWithOwner: expectedNameWithOwner },
        });
      }
    },
  );

  it('omits agent options when the cached project has no agent', async () => {
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: { read: async () => cached([], {}) },
      settingsReader,
    });

    const result = await source.readCurrent('UMINO-1');
    expect(result).toMatchObject({ kind: 'found' });
    expect(result).not.toHaveProperty('project.agentOptions');
  });

  it('propagates settings reader failures', async () => {
    const settingsError = new Error('settings failed');
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: { read: async () => cached([], {}) },
      settingsReader: {
        readSettings: jest.fn().mockRejectedValue(settingsError),
        readMaximumPreparingIssuesCount: jest.fn(),
      },
    });

    await expect(source.readCurrent('UMINO-1')).rejects.toBe(settingsError);
  });

  it('returns project items and warns when the preparation limit read fails', async () => {
    const readMaximumPreparingIssuesCount = jest
      .fn()
      .mockRejectedValue(new Error('README fetch failed'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const source = createLocalStorageCacheConsoleProjectItemSource({
        resolveProjectId: async () => 'project-1',
        projectIssuesCacheReader: {
          read: async () => cached([createIssue()], { 'item-1': 'updated-at' }),
        },
        settingsReader: {
          readSettings: async () => ({}),
          readMaximumPreparingIssuesCount,
        },
      });

      await expect(source.readCurrent('UMINO-1')).resolves.toMatchObject({
        kind: 'found',
        project: { maximumPreparingIssuesCount: null },
        projectItems: [expect.objectContaining({ projectItemId: 'item-1' })],
      });
      expect(warnSpy).toHaveBeenCalledWith(
        'failed to read maximum preparing issues count for UMINO-1: README fetch failed',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('returns no stories for a story-less project', async () => {
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: async () => cached([], {}, { ...project, story: null }),
      },
      settingsReader,
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toMatchObject({
      kind: 'found',
      stories: [],
    });
  });

  it('maps status mismatch values and matching status values', async () => {
    const mismatchedIssue = createIssue({
      itemId: 'mismatched',
      status: 'Done',
      labels: ['status:Todo'],
      assignees: ['alice'],
      dependedIssueUrls: ['https://github.com/owner/repo/issues/2'],
      isClosed: true,
    });
    const matchingIssue = createIssue({
      itemId: 'matching',
      status: 'Done',
      labels: [],
    });
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: async () =>
          cached([mismatchedIssue, matchingIssue], {
            mismatched: '2026-12-24T00:00:00.000Z',
            matching: '2026-12-24T00:00:00.000Z',
          }),
      },
      settingsReader,
    });

    const result = await source.readCurrent('UMINO-1');
    if (result.kind !== 'found') throw new Error('expected found project');
    expect(result.projectItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectItemId: 'mismatched',
          isClosed: true,
          assigneeLogins: ['alice'],
          dependedIssueUrls: ['https://github.com/owner/repo/issues/2'],
          statusLabelTargetStatus: 'Todo',
          hasStatusLabelMismatch: true,
        }),
        expect.objectContaining({
          projectItemId: 'matching',
          statusLabelTargetStatus: null,
          hasStatusLabelMismatch: false,
        }),
      ]),
    );
  });

  it('rejects when an issue has no updatedAt cache entry', async () => {
    const itemId = 'missing-updated-at';
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: async () => cached([createIssue({ itemId })], {}),
      },
      settingsReader,
    });

    await expect(source.readCurrent('UMINO-1')).rejects.toThrow(itemId);
  });
});
