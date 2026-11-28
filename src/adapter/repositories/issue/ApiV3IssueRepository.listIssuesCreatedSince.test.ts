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

const CREATED_FROM = '2026-01-10T12:00:00.000Z';

const listedItem = (overrides: Record<string, unknown> = {}) => ({
  html_url: 'https://github.com/some-owner/some-repo/issues/12',
  number: 12,
  title: 'Wanted title',
  created_at: '2026-01-10T12:00:05Z',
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
    since: CREATED_FROM,
  });

  beforeEach(() => {
    mockGet.mockReset();
    mockGet.mockReturnValue(mockJsonResponse([]));
  });

  test('lists issues of the repository created by the user since the given time', async () => {
    await repository.listIssuesCreatedSince(listingQuery());

    const requestUrl = mockGet.mock.calls[0][0];
    const url = new URL(requestUrl, 'https://api.github.com');
    expect(url.pathname).toMatch(/\/repos\/some-owner\/some-repo\/issues$/);
    expect(Object.fromEntries(url.searchParams)).toEqual(
      expect.objectContaining({
        creator: 'some-user',
        since: CREATED_FROM,
        state: 'all',
        sort: 'created',
        direction: 'desc',
        per_page: '100',
      }),
    );
  });

  test('returns the issue that matches the title and is created at or after the given time', async () => {
    mockGet.mockReturnValue(
      mockJsonResponse([
        listedItem({
          created_at: CREATED_FROM,
        }),
      ]),
    );

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result).toEqual([
      expect.objectContaining({
        url: 'https://github.com/some-owner/some-repo/issues/12',
        title: 'Wanted title',
      }),
    ]);
  });

  test.each([
    [
      'a pull request',
      listedItem({
        pull_request: {
          url: 'https://api.github.com/repos/some-owner/some-repo/pulls/12',
        },
      }),
    ],
    ['an item with a different title', listedItem({ title: 'Other title' })],
    [
      'an item created before the given time',
      listedItem({ created_at: '2026-01-10T11:59:59Z' }),
    ],
  ])('excludes %s from the listing result', async (_label, item) => {
    mockGet.mockReturnValue(mockJsonResponse([item]));

    const result = await repository.listIssuesCreatedSince(listingQuery());

    expect(result).toEqual([]);
  });

  // GitHub's created_at has whole-second precision and is the floor of the true
  // creation instant, so the comparison against a millisecond intent time must
  // be made at whole-second precision.
  test.each([
    [
      'an issue created in the same wall-clock second as a millisecond intent time',
      '2026-01-10T12:00:05.700Z',
      '2026-01-10T12:00:05Z',
      ['https://github.com/some-owner/some-repo/issues/12'],
    ],
    [
      'an issue created in the second before a millisecond intent time',
      '2026-01-10T12:00:05.700Z',
      '2026-01-10T12:00:04Z',
      [],
    ],
    [
      'an issue created in the same second as a whole-second intent time',
      '2026-01-10T12:00:05.000Z',
      '2026-01-10T12:00:05Z',
      ['https://github.com/some-owner/some-repo/issues/12'],
    ],
  ])('handles %s', async (_label, since, createdAt, expectedUrls) => {
    mockGet.mockReturnValue(
      mockJsonResponse([listedItem({ created_at: createdAt })]),
    );

    const result = await repository.listIssuesCreatedSince({
      ...listingQuery(),
      since,
    });

    expect(result.map((issue) => issue.url)).toEqual(expectedUrls);
  });
});
