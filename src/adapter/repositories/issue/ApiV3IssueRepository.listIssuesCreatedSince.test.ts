type MockResponse = ReturnType<typeof mockResponse>;

const mockGet = jest.fn<MockResponse, [string, RequestInit | undefined]>();

jest.mock('ky', () => ({
  default: {
    get: mockGet,
  },
  __esModule: true,
}));

import { ApiV3IssueRepository } from './ApiV3IssueRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';

const mockResponse = (data: unknown, link: string | null = null) => {
  const response = {
    headers: new Headers(link === null ? {} : { Link: link }),
    json: jest.fn().mockResolvedValue(data),
  };
  return Object.assign(Promise.resolve(response), response);
};

const ACTION_ID = 'action-current';
const OTHER_ACTION_ID = 'action-other';
const BOUND_ISO = '2026-01-10T11:50:00.000Z';
const BOUND_MS = Date.parse(BOUND_ISO);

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

const cursorUrl = (cursor: string) =>
  `https://api.github.com/repositories/1/issues?creator=some-user&state=all&sort=created&direction=desc&per_page=100&after=${cursor}`;

const nextLink = (url: string) =>
  `<${url}>; rel="next", <https://api.github.com/repositories/1/issues?per_page=100&before=first>; rel="prev"`;

const pageNumberOf = (url: string): number | null => {
  const page = new URL(url).searchParams.get('page');
  return page === null ? null : Number(page);
};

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
    actionId: ACTION_ID,
    createdNotBeforeMs: BOUND_MS,
  });

  beforeEach(() => {
    mockGet.mockReset();
    mockGet.mockImplementation(() => mockResponse([]));
  });

  test('requests the first page with the creation bound as since and no page parameter', async () => {
    await repository.listIssuesCreatedSince(listingQuery());

    const requestUrl = mockGet.mock.calls[0][0];
    const url = new URL(requestUrl, 'https://api.github.com');
    expect(url.origin).toBe('https://api.github.com');
    expect(url.pathname).toBe('/repos/some-owner/some-repo/issues');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      creator: 'some-user',
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: '100',
      since: new Date(BOUND_MS).toISOString(),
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
      'excludes an issue created before the bound',
      listedItem({ created_at: '2026-01-10T11:00:00Z' }),
      [],
    ],
    [
      'returns the issue whose title and marker both match',
      listedItem(),
      ['https://github.com/some-owner/some-repo/issues/12'],
    ],
    [
      'returns an issue created exactly at the bound',
      listedItem({ created_at: BOUND_ISO }),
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
    mockGet.mockImplementation(() => mockResponse([item]));

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result.map((issue) => issue.url)).toEqual(expectedUrls);
  });

  test.each([
    ['open', 'open'],
    ['closed', 'closed'],
  ])(
    'maps the GitHub state %s of a listed issue to %s',
    async (githubState, expectedState) => {
      mockGet.mockImplementation(() =>
        mockResponse([listedItem({ state: githubState })]),
      );

      const result = await repository.listIssuesCreatedSince(listingQuery());

      expect(result.map((issue) => issue.state)).toEqual([expectedState]);
    },
  );

  test('maps a matching issue to its url, title, number, body and state', async () => {
    mockGet.mockImplementation(() => mockResponse([listedItem()]));

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result).toEqual([
      {
        url: 'https://github.com/some-owner/some-repo/issues/12',
        title: 'Wanted title',
        number: '12',
        body: `Issue body\n\n${markerLine(ACTION_ID)}`,
        state: 'open',
      },
    ]);
  });

  test('requests the rel="next" Link URL verbatim for the next page and accumulates matching issues', async () => {
    const secondPageUrl = cursorUrl('Y3Vyc29yOjI=');
    mockGet
      .mockImplementationOnce(() =>
        mockResponse(
          [
            listedItem({
              number: 1,
              html_url: 'https://github.com/some-owner/some-repo/issues/1',
            }),
          ],
          nextLink(secondPageUrl),
        ),
      )
      .mockImplementationOnce(() =>
        mockResponse([
          listedItem({
            number: 2,
            html_url: 'https://github.com/some-owner/some-repo/issues/2',
          }),
        ]),
      );

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect({
      requestedUrls: mockGet.mock.calls.map(([url]) => url).slice(1),
      requestCount: mockGet.mock.calls.length,
      numbers: result.map((issue) => issue.number),
    }).toEqual({
      requestedUrls: [secondPageUrl],
      requestCount: 2,
      numbers: ['1', '2'],
    });
  });

  test('stops after a full page that carries no rel="next" link', async () => {
    mockGet.mockImplementationOnce(() =>
      mockResponse(
        Array.from({ length: 100 }, (_, index) =>
          listedItem({ number: index + 1 }),
        ),
      ),
    );

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(100);
  });

  test('stops at an empty page even when it carries a rel="next" link', async () => {
    mockGet.mockImplementation(() =>
      mockResponse([], nextLink(cursorUrl('ZW1wdHk='))),
    );

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(result).toEqual([]);
  });

  test('stops when the last item of a page is older than the bound even though a rel="next" link exists', async () => {
    mockGet.mockImplementation(() =>
      mockResponse(
        [
          listedItem({ number: 2, created_at: '2026-01-10T12:01:00Z' }),
          listedItem({ number: 1, created_at: '2026-01-10T11:40:00Z' }),
        ],
        nextLink(cursorUrl('b2xkZXI=')),
      ),
    );

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(result.map((issue) => issue.number)).toEqual(['2']);
  });

  test('finds a later marked issue several cursor pages deep', async () => {
    const pageCount = 12;
    const pages = Array.from({ length: pageCount }, (_, pageIndex) =>
      Array.from({ length: 100 }, (_, index) =>
        listedItem({
          number: (pageCount - pageIndex) * 100 - index,
          html_url: `https://github.com/some-owner/some-repo/issues/${(pageCount - pageIndex) * 100 - index}`,
          body:
            pageIndex === 10 && index === 99
              ? `Issue body\n\n${markerLine(ACTION_ID)}`
              : 'unrelated',
        }),
      ),
    );
    const urlOfPage = (pageIndex: number) => cursorUrl(`page-${pageIndex}`);
    mockGet.mockImplementation((url) => {
      const pageIndex =
        mockGet.mock.calls.length === 1
          ? 0
          : Array.from({ length: pageCount }, (_, index) => index).find(
              (index) => urlOfPage(index) === url,
            );
      if (pageIndex === undefined) {
        throw new Error(`unexpected request ${url}`);
      }
      return mockResponse(
        pages[pageIndex],
        pageIndex === pageCount - 1 ? null : nextLink(urlOfPage(pageIndex + 1)),
      );
    });

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result.map((issue) => issue.number)).toEqual(['101']);
    expect(mockGet).toHaveBeenCalledTimes(pageCount);
  });

  test('lists a creator with more than 10,000 issues in at most two requests and never requests page 100 or later', async () => {
    const newestCreatedAtMs = Date.parse('2026-01-10T12:00:00.000Z');
    const intervalMs = 10 * 60 * 1000;
    const totalIssues = 12_000;
    const perPage = 100;
    const pageItems = (pageIndex: number) =>
      Array.from({ length: perPage }, (_, index) => pageIndex * perPage + index)
        .filter((position) => position < totalIssues)
        .map((position) =>
          listedItem({
            number: totalIssues - position,
            html_url: `https://github.com/some-owner/some-repo/issues/${totalIssues - position}`,
            created_at: new Date(
              newestCreatedAtMs - position * intervalMs,
            ).toISOString(),
            body: position === 120 ? listedItem().body : 'unrelated',
          }),
        );
    const pageIndexOf = (url: string): number => {
      const parsed = new URL(url);
      const after = parsed.searchParams.get('after');
      if (after !== null) {
        return Number(after.replace('cursor-', ''));
      }
      const page = parsed.searchParams.get('page');
      return page === null ? 0 : Number(page) - 1;
    };
    mockGet.mockImplementation((url) => {
      const pageNumber = pageNumberOf(url);
      if (pageNumber !== null && pageNumber >= 100) {
        throw Object.assign(
          new Error(
            'Pagination with the page parameter is not supported for large datasets, please use cursor based pagination (after/before)',
          ),
          { status: 422 },
        );
      }
      const pageIndex = pageIndexOf(url);
      const lastPageIndex = Math.ceil(totalIssues / perPage) - 1;
      return mockResponse(
        pageItems(pageIndex),
        pageIndex >= lastPageIndex
          ? null
          : nextLink(cursorUrl(`cursor-${pageIndex + 1}`)),
      );
    });

    const result = await repository.listIssuesCreatedSince({
      ...listingQuery(),
      createdNotBeforeMs: newestCreatedAtMs - 24 * 60 * 60 * 1000,
    });

    const requestedUrls = mockGet.mock.calls.map(([url]) => url);
    expect({
      withinTwoRequests: requestedUrls.length <= 2,
      pageParameters: requestedUrls.map(pageNumberOf),
      followedCursor:
        requestedUrls.length < 2 || requestedUrls[1] === cursorUrl('cursor-1'),
      numbers: result.map((issue) => issue.number),
    }).toEqual({
      withinTwoRequests: true,
      pageParameters: requestedUrls.map(() => null),
      followedCursor: true,
      numbers: [String(totalIssues - 120)],
    });
  });

  test('throws an error naming the repository instead of requesting a rel="next" URL at page 100', async () => {
    const pageHundredUrl =
      'https://api.github.com/repos/some-owner/some-repo/issues?creator=some-user&state=all&sort=created&direction=desc&per_page=100&page=100';
    mockGet.mockImplementationOnce(() =>
      mockResponse(
        Array.from({ length: 100 }, (_, index) =>
          listedItem({ number: index + 1 }),
        ),
        nextLink(pageHundredUrl),
      ),
    );

    const outcome = await repository
      .listIssuesCreatedSince(listingQuery())
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(outcome).toBeInstanceOf(Error);
    const message = outcome instanceof Error ? outcome.message : '';
    expect({
      namesRepository:
        message.includes('some-owner') && message.includes('some-repo'),
      mentionsPageLimit: /page limit/i.test(message),
      pageHundredRequested: mockGet.mock.calls.some(
        ([url]) => (pageNumberOf(url) ?? 0) >= 100,
      ),
    }).toEqual({
      namesRepository: true,
      mentionsPageLimit: true,
      pageHundredRequested: false,
    });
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
      .mockImplementationOnce(() =>
        mockResponse(firstPage, nextLink(cursorUrl('c2Vjb25k'))),
      )
      .mockImplementationOnce(() =>
        mockResponse(secondPage, nextLink(cursorUrl('dGhpcmQ='))),
      );

    const result = await repository.listIssuesCreatedSince({
      ...listingQuery(),
      createdNotBeforeMs: bound,
    });

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(199);
    expect(result.every((issue) => issue.number !== '200')).toBe(true);
  });

  test('stops after the first bounded page whose last item is old', async () => {
    mockGet.mockImplementationOnce(() =>
      mockResponse(
        Array.from({ length: 100 }, (_, index) =>
          listedItem({
            number: index + 1,
            created_at:
              index === 99 ? '2026-01-10T11:59:00Z' : '2026-01-10T12:01:00Z',
          }),
        ),
        nextLink(cursorUrl('bmV4dA==')),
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
      .mockImplementationOnce(() =>
        mockResponse(firstPage, nextLink(cursorUrl('c2Vjb25k'))),
      )
      .mockImplementationOnce(() =>
        mockResponse(secondPage, nextLink(cursorUrl('dGhpcmQ='))),
      )
      .mockImplementationOnce(() => mockResponse(thirdPage));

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
      .mockImplementationOnce(() =>
        mockResponse(firstPage, nextLink(cursorUrl('c2Vjb25k'))),
      )
      .mockImplementationOnce(() =>
        mockResponse(secondPage, nextLink(cursorUrl('dGhpcmQ='))),
      )
      .mockImplementationOnce(() => mockResponse(thirdPage));

    const result = await repository.listIssuesCreatedSince({
      ...listingQuery(),
      createdNotBeforeMs: Date.parse('2026-01-10T12:00:00.000Z'),
    });

    expect(result.map((issue) => issue.number)).toEqual(['1', '201']);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });
});
