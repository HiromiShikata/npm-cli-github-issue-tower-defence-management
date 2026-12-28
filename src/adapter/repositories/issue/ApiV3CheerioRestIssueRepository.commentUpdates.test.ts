import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import { mock } from 'jest-mock-extended';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { RestIssueRepository } from './RestIssueRepository';

const isRequestInit = (value: unknown): value is RequestInit =>
  typeof value === 'object' && value !== null && 'headers' in value;

const repository = (): ApiV3CheerioRestIssueRepository =>
  new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    mock<GraphqlProjectItemRepository>(),
    mock<LocalStorageCacheRepository>(),
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    mock<LocalStorageRepository>(),
  );

describe('ApiV3CheerioRestIssueRepository.listRecentlyUpdatedIssues', () => {
  afterEach(() => jest.restoreAllMocks());

  it('requests the repository issues and maps update metadata', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            html_url: 'https://github.com/acme/widgets/issues/7',
            updated_at: '2026-12-28T00:00:00Z',
            comments: 4,
          },
        ]),
        { status: 200 },
      ),
    );

    await expect(
      repository().listRecentlyUpdatedIssues('acme/widgets'),
    ).resolves.toEqual([
      {
        url: 'https://github.com/acme/widgets/issues/7',
        updatedAt: new Date('2026-12-28T00:00:00Z'),
        commentCount: 4,
      },
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.github.com/repos/acme/widgets/issues?state=all&sort=updated&direction=desc&per_page=100',
    );
    const requestInit: unknown = fetchMock.mock.calls[0]?.[1];
    expect(isRequestInit(requestInit)).toBe(true);
    if (isRequestInit(requestInit)) {
      expect(requestInit.headers).toBeDefined();
    }
  });

  it('reuses the previous updates on a conditional 304 response', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              html_url: 'https://github.com/acme/widgets/issues/8',
              updated_at: '2026-12-28T00:00:00Z',
              comments: 2,
            },
          ]),
          { status: 200, headers: { etag: 'etag-1' } },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const target = repository();
    const first = await target.listRecentlyUpdatedIssues('acme/widgets');
    await expect(
      target.listRecentlyUpdatedIssues('acme/widgets'),
    ).resolves.toEqual(first);
    expect(first).toHaveLength(1);
    const requestInit: unknown = fetchMock.mock.calls[1]?.[1];
    expect(isRequestInit(requestInit)).toBe(true);
    if (isRequestInit(requestInit)) {
      expect(new Headers(requestInit.headers).get('If-None-Match')).toBe(
        'etag-1',
      );
    }
  });

  it('adds since and requests later pages while each page is full', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            Array.from({ length: 100 }, (_, index) => ({
              html_url: `https://github.com/acme/widgets/issues/${index}`,
              updated_at: '2026-12-28T00:00:00Z',
              comments: index,
            })),
          ),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              html_url: 'https://github.com/acme/widgets/issues/100',
              updated_at: '2026-12-28T00:01:00Z',
              comments: 100,
            },
          ]),
          { status: 200 },
        ),
      );
    const since = new Date('2026-12-27T00:00:00Z');
    await expect(
      repository().listRecentlyUpdatedIssues('acme/widgets', since),
    ).resolves.toHaveLength(101);
    const requestedUrls = fetchMock.mock.calls.map(([url]) => {
      if (typeof url !== 'string' && !(url instanceof URL)) {
        throw new Error('Expected fetch URL to be a string or URL');
      }
      return new URL(url);
    });
    expect(requestedUrls[0].searchParams.get('since')).toBe(
      since.toISOString(),
    );
    expect(requestedUrls[0].searchParams.get('page')).toBeNull();
    expect(requestedUrls[1].searchParams.get('page')).toBe('2');
  });

  it('rejects a non-OK response with its HTTP status and repository', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 404 }));
    await expect(
      repository().listRecentlyUpdatedIssues('acme/widgets', null),
    ).rejects.toThrow(/(?=.*HTTP 404)(?=.*acme\/widgets)/);
  });

  it('rejects a rate-limited response as a rate-limit failure', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '0' },
      }),
    );
    await expect(
      repository().listRecentlyUpdatedIssues('acme/widgets', null),
    ).rejects.toThrow(/rate limit/i);
  });

  it('keeps separate cached results for the same repository after the read token changes', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              html_url: 'https://github.com/acme/widgets/issues/10',
              updated_at: '2026-12-28T00:00:00Z',
              comments: 1,
            },
          ]),
          { status: 200, headers: { etag: 'token-one-etag' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              html_url: 'https://github.com/acme/widgets/issues/11',
              updated_at: '2026-12-28T00:01:00Z',
              comments: 2,
            },
          ]),
          { status: 200, headers: { etag: 'token-two-etag' } },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const firstToken = new ApiV3CheerioRestIssueRepository(
      mock<ApiV3IssueRepository>(),
      mock<RestIssueRepository>(),
      mock<GraphqlProjectItemRepository>(),
      mock<LocalStorageCacheRepository>(),
      mock<ProjectRepository>(),
      mock<DateRepository>(),
      mock<LocalStorageRepository>(),
      'token-one',
    );
    const secondToken = new ApiV3CheerioRestIssueRepository(
      mock<ApiV3IssueRepository>(),
      mock<RestIssueRepository>(),
      mock<GraphqlProjectItemRepository>(),
      mock<LocalStorageCacheRepository>(),
      mock<ProjectRepository>(),
      mock<DateRepository>(),
      mock<LocalStorageRepository>(),
      'token-two',
    );
    await firstToken.listRecentlyUpdatedIssues('acme/widgets');
    await secondToken.listRecentlyUpdatedIssues('acme/widgets');
    await expect(
      firstToken.listRecentlyUpdatedIssues('acme/widgets'),
    ).resolves.toEqual([
      {
        url: 'https://github.com/acme/widgets/issues/10',
        updatedAt: new Date('2026-12-28T00:00:00Z'),
        commentCount: 1,
      },
    ]);
    const requestInit: unknown = fetchMock.mock.calls[2]?.[1];
    expect(isRequestInit(requestInit)).toBe(true);
    if (isRequestInit(requestInit)) {
      expect(new Headers(requestInit.headers).get('If-None-Match')).toBe(
        'token-one-etag',
      );
    }
  });

  it('includes the status and repository name when REST rejects a request', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 503 }));
    await expect(
      repository().listRecentlyUpdatedIssues('acme/widgets'),
    ).rejects.toThrow(/(?=.*503)(?=.*acme\/widgets)/);
  });
});
