import type { Issue } from '../../../../../../../domain/entities/Issue';
import {
  createTdpmCacheConsoleProjectItemLocator,
  type TdpmCacheConsoleProjectItemLocatorDependencies,
} from './tdpmCacheConsoleProjectItemLocator';

const issueOf = (itemId: string): Issue => ({
  nameWithOwner: 'example/repository',
  number: 7,
  title: 'Issue title',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/example/repository/issues/7',
  assignees: [],
  labels: ['bug'],
  org: 'example',
  repo: 'repository',
  body: 'Body',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-20T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const dependenciesOf = (
  overrides: Partial<TdpmCacheConsoleProjectItemLocatorDependencies> = {},
): TdpmCacheConsoleProjectItemLocatorDependencies => ({
  resolveProjectId: jest.fn().mockResolvedValue('project-1'),
  projectIssuesCacheReader: {
    read: jest.fn().mockResolvedValue({
      issues: [issueOf('item-7')],
      itemUpdatedAtByItemId: {
        'item-7': new Date('2026-12-24T01:02:03.000Z'),
      },
    }),
  },
  ...overrides,
});

describe('createTdpmCacheConsoleProjectItemLocator', () => {
  it('resolves the project and locates an item from the TDPM cache', async () => {
    const dependencies = dependenciesOf();
    const locator = createTdpmCacheConsoleProjectItemLocator(dependencies);

    await expect(locator.locate('example', 'item-7')).resolves.toEqual({
      kind: 'found',
      location: {
        url: 'https://github.com/example/repository/issues/7',
        title: 'Issue title',
        labels: ['bug'],
        isPullRequest: false,
        updatedAt: new Date('2026-12-24T01:02:03.000Z'),
      },
    });
    expect(dependencies.resolveProjectId).toHaveBeenCalledWith('example');
    expect(dependencies.projectIssuesCacheReader.read).toHaveBeenCalledWith(
      'project-1',
    );
  });

  it('returns unknown project when project resolution or cache reading fails', async () => {
    const cases = [
      dependenciesOf({ resolveProjectId: jest.fn().mockResolvedValue(null) }),
      dependenciesOf({
        projectIssuesCacheReader: { read: jest.fn().mockResolvedValue(null) },
      }),
    ];
    for (const dependencies of cases) {
      await expect(
        createTdpmCacheConsoleProjectItemLocator(dependencies).locate(
          'example',
          'item-7',
        ),
      ).resolves.toEqual({ kind: 'unknownProject' });
    }
  });

  it('returns unknown item when the cache has no matching item id', async () => {
    const locator = createTdpmCacheConsoleProjectItemLocator(
      dependenciesOf({
        projectIssuesCacheReader: {
          read: jest.fn().mockResolvedValue({
            issues: [issueOf('item-8')],
            itemUpdatedAtByItemId: {},
          }),
        },
      }),
    );

    await expect(locator.locate('example', 'item-7')).resolves.toEqual({
      kind: 'unknownItem',
    });
  });

  it('throws when a matching cache item has no updatedAt entry', async () => {
    const locator = createTdpmCacheConsoleProjectItemLocator(
      dependenciesOf({
        projectIssuesCacheReader: {
          read: jest.fn().mockResolvedValue({
            issues: [issueOf('item-7')],
            itemUpdatedAtByItemId: {},
          }),
        },
      }),
    );

    await expect(locator.locate('example', 'item-7')).rejects.toThrow(
      'Missing updatedAt for item item-7',
    );
  });
});
