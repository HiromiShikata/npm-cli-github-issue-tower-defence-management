type MockJsonResponse = ReturnType<typeof mockJsonResponse>;

const mockGet = jest.fn<MockJsonResponse, [string, RequestInit | undefined]>();

jest.mock('ky', () => ({
  default: {
    get: mockGet,
  },
  __esModule: true,
}));

import { ApiV3IssueRepository } from './ApiV3IssueRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';

const mockJsonResponse = (data: unknown) => ({
  json: jest.fn().mockResolvedValue(data),
});

const ACTION_ID = 'action-current';
const OTHER_ACTION_ID = 'action-other';
const SINCE = '2026-01-10T11:50:00.000Z';

const markerLine = (actionId: string) =>
  `<!-- tdpm-create-action-id: ${actionId} -->`;

const listedItem = (overrides: Record<string, unknown> = {}) => ({
  html_url: 'https://github.com/some-owner/some-repo/issues/12',
  number: 12,
  title: 'Wanted title',
  state: 'open',
  created_at: '2026-01-10T12:00:05Z',
  body: `Issue body\n\n${markerLine(ACTION_ID)}`,
  ...overrides,
});

describe('ApiV3IssueRepository.listIssuesCreatedSince', () => {
  const repository = new ApiV3IssueRepository(
    new LocalStorageRepository(),
    'dummy-token',
  );

  const listingQuery = () => ({
    owner: 'some-owner',
    repositoryName: 'some-repo',
    creator: 'some-user',
    title: 'Wanted title',
    since: SINCE,
    actionId: ACTION_ID,
  });

  beforeEach(() => {
    mockGet.mockReset();
    mockGet.mockReturnValue(mockJsonResponse([]));
  });

  test('lists issues of the repository created by the user with no since bound', async () => {
    await repository.listIssuesCreatedSince(listingQuery());

    const requestUrl = mockGet.mock.calls[0][0];
    const url = new URL(requestUrl, 'https://api.github.com');
    expect(url.pathname).toMatch(/\/repos\/some-owner\/some-repo\/issues$/);
    expect(url.searchParams.has('since')).toBe(false);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      creator: 'some-user',
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: '100',
      page: '1',
    });
  });

  test('encodes the owner and repository name in the requested URL', async () => {
    await repository.listIssuesCreatedSince({
      ...listingQuery(),
      owner: 'owner/name',
      repositoryName: '../repo',
    });

    const requestUrl = mockGet.mock.calls[0][0];
    expect(new URL(requestUrl).pathname).toBe(
      '/repos/owner%2Fname/..%2Frepo/issues',
    );
  });

  test.each([
    [
      'adopts the marked issue regardless of created_at',
      listedItem({ created_at: '2026-01-10T11:00:00Z' }),
      ['https://github.com/some-owner/some-repo/issues/12'],
    ],
    [
      'returns the issue whose title and marker both match',
      listedItem(),
      ['https://github.com/some-owner/some-repo/issues/12'],
    ],
    [
      'excludes an item with the marker but a different title',
      listedItem({ title: 'Other title' }),
      [],
    ],
    [
      'excludes a same-title item without the marker (human-made)',
      listedItem({ body: 'Issue body written by a person' }),
      [],
    ],
    [
      'excludes a same-title item with a marker for a different actionId',
      listedItem({ body: `Issue body\n\n${markerLine(OTHER_ACTION_ID)}` }),
      [],
    ],
    [
      'excludes a pull request with the matching title and marker',
      listedItem({
        pull_request: {
          url: 'https://api.github.com/repos/some-owner/some-repo/pulls/12',
        },
      }),
      [],
    ],
  ])('%s', async (_name, item, expectedUrls) => {
    mockGet.mockReturnValue(mockJsonResponse([item]));

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result.map((issue) => issue.url)).toEqual(expectedUrls);
  });

  test.each([
    ['open', 'open'],
    ['closed', 'closed'],
  ])(
    'maps the GitHub state %s of a listed issue to %s',
    async (githubState, expectedState) => {
      mockGet.mockReturnValue(
        mockJsonResponse([listedItem({ state: githubState })]),
      );

      const result = await repository.listIssuesCreatedSince(listingQuery());

      expect(result.map((issue) => issue.state)).toEqual([expectedState]);
    },
  );

  test('continues through pages until a short page and accumulates matching issues', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      listedItem({
        number: index + 1,
        html_url: `https://github.com/some-owner/some-repo/issues/${index + 1}`,
      }),
    );
    const secondPage = [
      listedItem({
        number: 101,
        html_url: 'https://github.com/some-owner/some-repo/issues/101',
      }),
    ];
    mockGet
      .mockReturnValueOnce(mockJsonResponse(firstPage))
      .mockReturnValueOnce(mockJsonResponse(secondPage));

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result).toHaveLength(101);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(new URL(mockGet.mock.calls[1][0]).searchParams.get('page')).toBe(
      '2',
    );
  });

  test('continues past ten pages until a short page', async () => {
    mockGet.mockImplementation((url) =>
      mockJsonResponse(
        Number(new URL(url).searchParams.get('page')) === 11
          ? [listedItem({ number: 1101 })]
          : Array.from({ length: 100 }, (_, index) =>
              listedItem({ number: index + 1 }),
            ),
      ),
    );

    await repository.listIssuesCreatedSince(listingQuery());

    expect(mockGet).toHaveBeenCalledTimes(11);
    expect(new URL(mockGet.mock.calls[10][0]).searchParams.get('page')).toBe(
      '11',
    );
  });

  test('continues past ten full pages so a later marked issue is found', async () => {
    const pages = Array.from({ length: 12 }, (_, pageIndex) =>
      Array.from({ length: 100 }, (_, index) =>
        listedItem({
          number: pageIndex * 100 + index + 1,
          html_url: `https://github.com/some-owner/some-repo/issues/${pageIndex * 100 + index + 1}`,
          body:
            pageIndex === 10 && index === 99
              ? `Issue body\n\n${markerLine(ACTION_ID)}`
              : 'unrelated',
        }),
      ),
    );
    pages[11] = [listedItem({ number: 1201, body: 'unrelated' })];
    mockGet.mockImplementation((url) =>
      mockJsonResponse(
        pages[Number(new URL(url).searchParams.get('page')) - 1],
      ),
    );

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result.map((issue) => issue.number)).toEqual(['1100']);
    expect(mockGet).toHaveBeenCalledTimes(12);
  });

  test('bounds a creation-time lookup at the first page ending before the bound', async () => {
    const bound = Date.parse('2026-01-10T12:00:00.000Z');
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      listedItem({
        number: index + 1,
        created_at: '2026-01-10T12:01:00Z',
      }),
    );
    const secondPage = Array.from({ length: 100 }, (_, index) =>
      listedItem({
        number: 101 + index,
        created_at:
          index === 99 ? '2026-01-10T11:59:00Z' : '2026-01-10T12:00:30Z',
      }),
    );
    mockGet
      .mockReturnValueOnce(mockJsonResponse(firstPage))
      .mockReturnValueOnce(mockJsonResponse(secondPage));

    const result = await repository.listIssuesCreatedSince({
      ...listingQuery(),
      createdNotBeforeMs: bound,
    });

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(199);
    expect(result.every((issue) => issue.number !== '200')).toBe(true);
  });

  test('stops after the first bounded page whose last item is old', async () => {
    mockGet.mockReturnValue(
      mockJsonResponse(
        Array.from({ length: 100 }, (_, index) =>
          listedItem({
            number: index + 1,
            created_at:
              index === 99 ? '2026-01-10T11:59:00Z' : '2026-01-10T12:01:00Z',
          }),
        ),
      ),
    );

    await repository.listIssuesCreatedSince({
      ...listingQuery(),
      createdNotBeforeMs: Date.parse('2026-01-10T12:00:00.000Z'),
    });

    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  test('finds a bounded match on page two', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      listedItem({
        number: index + 1,
        body: 'unrelated',
        created_at: '2026-01-10T12:01:00Z',
      }),
    );
    const secondPage = Array.from({ length: 100 }, (_, index) =>
      listedItem({
        number: 101 + index,
        body:
          index === 4 ? `Issue body\n\n${markerLine(ACTION_ID)}` : 'unrelated',
        created_at: '2026-01-10T12:00:30Z',
      }),
    );
    const thirdPage = [
      listedItem({
        number: 201,
        body: 'unrelated',
        created_at: '2026-01-10T12:00:10Z',
      }),
    ];
    mockGet
      .mockReturnValueOnce(mockJsonResponse(firstPage))
      .mockReturnValueOnce(mockJsonResponse(secondPage))
      .mockReturnValueOnce(mockJsonResponse(thirdPage));

    const result = await repository.listIssuesCreatedSince({
      ...listingQuery(),
      createdNotBeforeMs: Date.parse('2026-01-10T12:00:00.000Z'),
    });

    expect(result.map((issue) => issue.number)).toEqual(['105']);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  test('returns matches on page one and page three when every page is within the bound', async () => {
    const matchingBody = `Issue body\n\n${markerLine(ACTION_ID)}`;
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      listedItem({
        number: index + 1,
        body: index === 0 ? matchingBody : 'unrelated',
        created_at: '2026-01-10T12:01:00Z',
      }),
    );
    const secondPage = Array.from({ length: 100 }, (_, index) =>
      listedItem({
        number: 101 + index,
        body: 'unrelated',
        created_at: '2026-01-10T12:00:30Z',
      }),
    );
    const thirdPage = [
      listedItem({
        number: 201,
        body: matchingBody,
        created_at: '2026-01-10T12:00:10Z',
      }),
    ];
    mockGet
      .mockReturnValueOnce(mockJsonResponse(firstPage))
      .mockReturnValueOnce(mockJsonResponse(secondPage))
      .mockReturnValueOnce(mockJsonResponse(thirdPage));

    const result = await repository.listIssuesCreatedSince({
      ...listingQuery(),
      createdNotBeforeMs: Date.parse('2026-01-10T12:00:00.000Z'),
    });

    expect(result.map((issue) => issue.number)).toEqual(['1', '201']);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });
});
