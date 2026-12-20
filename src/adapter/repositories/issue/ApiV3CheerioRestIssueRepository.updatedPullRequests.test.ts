import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { RestIssueRepository } from './RestIssueRepository';

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });
const createRepository = (): ApiV3CheerioRestIssueRepository => {
  const apiV3IssueRepository = mock<ApiV3IssueRepository>();
  const restIssueRepository = mock<RestIssueRepository>();
  const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
  const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
  localStorageCacheRepository.withLock.mockImplementation((_key, fn) => fn());
  const projectRepository = mock<ProjectRepository>();
  const dateRepository = mock<DateRepository>();
  const localStorageRepository = mock<LocalStorageRepository>();
  return new ApiV3CheerioRestIssueRepository(
    apiV3IssueRepository,
    restIssueRepository,
    graphqlProjectItemRepository,
    localStorageCacheRepository,
    projectRepository,
    dateRepository,
    localStorageRepository,
    'dummy',
    jest.fn().mockResolvedValue(undefined),
  );
};

const requestUrlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;

describe('ApiV3CheerioRestIssueRepository.findPullRequestsUpdatedSince', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns no results without requesting GitHub for an empty owner list', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      createRepository().findPullRequestsUpdatedSince(
        [],
        new Date('2026-12-20T12:34:56.789Z'),
      ),
    ).resolves.toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('builds the search query and maps a short page of pull requests', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({
        total_count: 2,
        incomplete_results: false,
        items: [
          {
            html_url: 'https://github.com/o/r/pull/2',
            state: 'open',
            updated_at: '2026-12-20T12:00:00Z',
            body: 'body',
            pull_request: {},
          },
          {
            html_url: 'https://github.com/o/r/pull/3',
            state: 'closed',
            updated_at: '2026-12-20T11:00:00Z',
            body: null,
            pull_request: {},
          },
        ],
      }),
    );

    await expect(
      createRepository().findPullRequestsUpdatedSince(
        ['owner', 'other'],
        new Date('2026-12-20T12:34:56.789Z'),
      ),
    ).resolves.toEqual([
      {
        url: 'https://github.com/o/r/pull/2',
        isOpen: true,
        updatedAt: new Date('2026-12-20T12:00:00Z'),
        body: 'body',
      },
      {
        url: 'https://github.com/o/r/pull/3',
        isOpen: false,
        updatedAt: new Date('2026-12-20T11:00:00Z'),
        body: null,
      },
    ]);
    const requestUrl = requestUrlOf(fetchSpy.mock.calls[0][0]);
    expect(requestUrl).toContain('is%3Apr');
    expect(requestUrl).toContain('updated%3A%3E%3D2026-12-20T12%3A34%3A56Z');
    expect(requestUrl).toContain('user%3Aowner');
    expect(requestUrl).toContain('user%3Aother');
    expect(requestUrl).toContain('per_page=100');
    expect(requestUrl).toContain('page=1');
  });

  it('requests pages until the page is short', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input) => {
        const requestUrl = requestUrlOf(input);
        const page = new URL(requestUrl).searchParams.get('page');
        const items = Array.from(
          { length: page === '1' ? 100 : 1 },
          (_, index) => ({
            html_url: `https://github.com/o/r/pull/${page}-${index}`,
            state: 'open',
            updated_at: '2026-12-20T12:00:00Z',
            body: null,
            pull_request: {},
          }),
        );
        return jsonResponse({
          total_count: 101,
          incomplete_results: false,
          items,
        });
      });

    const result = await createRepository().findPullRequestsUpdatedSince(
      ['owner'],
      new Date('2026-12-20T00:00:00Z'),
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(101);
  });

  it.each([
    [
      'too many results',
      { total_count: 1001, incomplete_results: false, items: [] },
    ],
    [
      'incomplete results',
      { total_count: 1, incomplete_results: true, items: [] },
    ],
    [
      'unexpected shape',
      { total_count: 1, incomplete_results: false, items: [{}] },
    ],
  ])('throws for %s', async (_name, responseBody) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse(responseBody));

    await expect(
      createRepository().findPullRequestsUpdatedSince(
        ['owner'],
        new Date('2026-12-20T00:00:00Z'),
      ),
    ).rejects.toThrow();
  });

  it('throws for a non-ok response', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({}, 503));

    await expect(
      createRepository().findPullRequestsUpdatedSince(
        ['owner'],
        new Date('2026-12-20T00:00:00Z'),
      ),
    ).rejects.toThrow();
  });
});
