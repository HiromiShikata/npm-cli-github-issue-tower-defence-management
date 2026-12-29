import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import type { RestIssueRepository } from './RestIssueRepository';

describe('ApiV3CheerioRestIssueRepository deferred cache reads', () => {
  const issueUrl = 'https://github.com/example-org/repo/issues/1';
  let cacheHome: string;
  let previousCacheHome: string | undefined;

  beforeEach(() => {
    cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-cache-read-'));
    previousCacheHome = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = cacheHome;
  });

  afterEach(() => {
    if (previousCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previousCacheHome;
    fs.rmSync(cacheHome, { recursive: true, force: true });
  });

  const buildRepository = () => {
    const localStorageRepository = new LocalStorageRepository();
    const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
    const dateRepository = mock<DateRepository>();
    dateRepository.now.mockResolvedValue(new Date('2026-06-26T12:10:00.000Z'));
    const cache = new LocalStorageCacheRepository(
      localStorageRepository,
      path.join(cacheHome, 'tdpm', 'cache', 'owner'),
    );
    const repository = new ApiV3CheerioRestIssueRepository(
      mock<ApiV3IssueRepository>(),
      mock<RestIssueRepository>(),
      graphqlProjectItemRepository,
      cache,
      mock<ProjectRepository>(),
      dateRepository,
      localStorageRepository,
      'dummy',
    );
    return {
      cache,
      repository,
      localStorageRepository,
      graphqlProjectItemRepository,
    };
  };

  it('returns a deferred issue change from the pending directory through getIssueByUrl', async () => {
    const { cache, repository } = buildRepository();
    const cachedIssue = {
      nameWithOwner: 'example-org/repo',
      itemId: 'ITEM_1',
      url: issueUrl,
      number: 1,
      title: 'Issue 1',
      labels: [],
      assignees: [],
      status: 'Todo',
      story: null,
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
      completionDate50PercentConfidence: null,
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-26T12:00:00.000Z',
      author: '',
      body: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
    };
    await cache.setSingle('allIssues-proj1', {
      lastFetchedAt: '2026-06-26T12:05:00.000Z',
      issues: [cachedIssue],
    });
    await cache.appendPendingPatch('allIssues-proj1', {
      kind: 'issueFields',
      itemId: 'ITEM_1',
      patch: { status: 'Changed' },
    });

    const result = await repository.getIssueByUrl(issueUrl);

    expect(result?.status).toBe('Changed');
  });

  it('falls back when latest.json is missing', async () => {
    const { repository, localStorageRepository, graphqlProjectItemRepository } =
      buildRepository();
    const graphqlIssue = {
      id: 'ITEM_1',
      nameWithOwner: 'example-org/repo',
      number: 1,
      title: 'Fetched issue',
      state: 'OPEN' as const,
      url: issueUrl,
      body: null,
      labels: [],
      assignees: [],
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-26T12:00:00.000Z',
      author: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      isRepoArchived: false,
      stateReason: null,
      customFields: [],
    };
    graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
      graphqlIssue,
    );
    fs.mkdirSync(path.join(cacheHome, 'tdpm', 'cache', 'owner'), {
      recursive: true,
    });

    const result = await repository.getIssueByUrl(issueUrl);

    expect(result?.title).toBe('Fetched issue');
    expect(
      graphqlProjectItemRepository.fetchProjectItemByUrl,
    ).toHaveBeenCalledWith(issueUrl);
  });

  it.each(['throws while reading', 'contains invalid JSON'])(
    'skips a cache whose latest.json %s and finds another project cache',
    async (failureMode) => {
      const {
        cache,
        repository,
        localStorageRepository,
        graphqlProjectItemRepository,
      } = buildRepository();
      const cachedIssue = {
        nameWithOwner: 'example-org/repo',
        itemId: 'ITEM_1',
        url: issueUrl,
        number: 1,
        title: 'Cached issue',
        labels: [],
        assignees: [],
        status: 'Todo',
        story: null,
        dependedIssueUrls: [],
        nextActionDate: null,
        nextActionHour: null,
        completionDate50PercentConfidence: null,
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-06-26T12:00:00.000Z',
        author: '',
        body: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
      };
      await cache.setSingle('allIssues-broken', {
        lastFetchedAt: '2026-06-26T12:05:00.000Z',
        issues: [],
      });
      await cache.setSingle('allIssues-valid', {
        lastFetchedAt: '2026-06-26T12:05:00.000Z',
        issues: [cachedIssue],
      });
      const brokenLatestPath = path.join(
        cacheHome,
        'tdpm',
        'cache',
        'owner',
        'allIssues-broken',
        'latest.json',
      );
      if (failureMode === 'contains invalid JSON') {
        fs.writeFileSync(brokenLatestPath, '{invalid', 'utf8');
      } else {
        const read = localStorageRepository.read.bind(localStorageRepository);
        jest
          .spyOn(localStorageRepository, 'read')
          .mockImplementation((filePath: string) => {
            if (filePath === brokenLatestPath) {
              throw new Error('cache read failed');
            }
            return read(filePath);
          });
      }

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result?.title).toBe('Cached issue');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
    },
  );
});
