import { GitHubRecentCommentListingRepository } from './GitHubRecentCommentListingRepository';

const REPOSITORY = 'example-org/example-repo';
const ISSUE_HTML_URL = `https://github.com/${REPOSITORY}/issues/1#issuecomment-7`;

const commentListBody = JSON.stringify([
  { html_url: ISSUE_HTML_URL, updated_at: '2026-12-29T01:59:30Z' },
]);

type Sent = { url: string; ifNoneMatch: string | null };

const fakeFetchOf = (responses: (() => Response)[]) => {
  const sent: Sent[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    sent.push({ url, ifNoneMatch: headers.get('If-None-Match') });
    const next = responses.shift();
    if (next === undefined) throw new Error('no fake response left');
    return next();
  };
  return { fetchFn, sent };
};

const listing =
  (etag: string): (() => Response) =>
  () =>
    new Response(commentListBody, {
      status: 200,
      headers: { etag, 'content-type': 'application/json' },
    });

const notModified = (): Response => new Response(null, { status: 304 });

describe('GitHubRecentCommentListingRepository', () => {
  test('includes comments from every linked listing page', async () => {
    const pageOne = Array.from({ length: 100 }, (_, index) => ({
      html_url: `https://github.com/${REPOSITORY}/issues/${index + 1}#issuecomment-${index + 1}`,
      updated_at: '2026-12-29T01:00:00Z',
    }));
    const pageTwoComment = {
      html_url: `https://github.com/${REPOSITORY}/issues/101#issuecomment-101`,
      updated_at: '2026-12-29T02:00:00Z',
    };
    const { fetchFn, sent } = fakeFetchOf([
      () =>
        new Response(JSON.stringify(pageOne), {
          status: 200,
          headers: {
            etag: 'W/"page-1"',
            link: `<https://api.github.com/repos/${REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100&page=2>; rel="next"`,
          },
        }),
      () =>
        new Response(JSON.stringify([pageTwoComment]), {
          status: 200,
          headers: { etag: 'W/"page-2"' },
        }),
    ]);
    const repository = new GitHubRecentCommentListingRepository(
      'token',
      fetchFn,
    );

    const comments = await repository.listRecentComments(REPOSITORY, 0);

    expect(comments).toContainEqual({
      issueUrl: `https://github.com/${REPOSITORY}/issues/101`,
      updatedAt: new Date('2026-12-29T02:00:00Z'),
    });
    expect(sent.map((request) => request.url)).toEqual([
      `https://api.github.com/repos/${REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100`,
      `https://api.github.com/repos/${REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100&page=2`,
    ]);
  });

  test('lists comments by a stable URL and sends the previous ETag, treating 304 as no change', async () => {
    const { fetchFn, sent } = fakeFetchOf([
      listing('W/"a"'),
      notModified,
      notModified,
    ]);
    const repository = new GitHubRecentCommentListingRepository(
      'token',
      fetchFn,
    );

    const first = await repository.listRecentComments(REPOSITORY, 0);
    const second = await repository.listRecentComments(REPOSITORY, 0);
    const third = await repository.listRecentComments(REPOSITORY, 0);

    expect(first).toEqual([
      {
        issueUrl: `https://github.com/${REPOSITORY}/issues/1`,
        updatedAt: new Date('2026-12-29T01:59:30Z'),
      },
    ]);
    expect(second).toBeNull();
    expect(third).toBeNull();
    expect(sent.map((request) => request.url)).toEqual([
      `https://api.github.com/repos/${REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100`,
      `https://api.github.com/repos/${REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100`,
      `https://api.github.com/repos/${REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100`,
    ]);
    expect(sent.map((request) => request.ifNoneMatch)).toEqual([
      null,
      'W/"a"',
      'W/"a"',
    ]);
  });

  test('a new ETag from a 200 replaces the stored one', async () => {
    const { fetchFn, sent } = fakeFetchOf([
      listing('W/"a"'),
      listing('W/"b"'),
      notModified,
    ]);
    const repository = new GitHubRecentCommentListingRepository(
      'token',
      fetchFn,
    );

    await repository.listRecentComments(REPOSITORY, 0);
    await repository.listRecentComments(REPOSITORY, 0);
    await repository.listRecentComments(REPOSITORY, 0);

    expect(sent.map((request) => request.ifNoneMatch)).toEqual([
      null,
      'W/"a"',
      'W/"b"',
    ]);
  });

  test('a failed listing throws and keeps the previous ETag', async () => {
    const { fetchFn, sent } = fakeFetchOf([
      listing('W/"a"'),
      () => new Response('{}', { status: 502 }),
      notModified,
    ]);
    const repository = new GitHubRecentCommentListingRepository(
      'token',
      fetchFn,
    );

    await repository.listRecentComments(REPOSITORY, 0);
    await expect(repository.listRecentComments(REPOSITORY, 0)).rejects.toThrow(
      `listing comments of ${REPOSITORY} failed (HTTP 502)`,
    );
    await repository.listRecentComments(REPOSITORY, 0);

    expect(sent.map((request) => request.ifNoneMatch)).toEqual([
      null,
      'W/"a"',
      'W/"a"',
    ]);
  });

  test('a body that is not a comment array throws and stores no ETag', async () => {
    const { fetchFn, sent } = fakeFetchOf([
      () =>
        new Response('{"message":"not an array"}', {
          status: 200,
          headers: { etag: 'W/"x"' },
        }),
      listing('W/"a"'),
    ]);
    const repository = new GitHubRecentCommentListingRepository(
      'token',
      fetchFn,
    );

    await expect(repository.listRecentComments(REPOSITORY, 0)).rejects.toThrow(
      `listing comments of ${REPOSITORY} returned no array`,
    );
    await repository.listRecentComments(REPOSITORY, 0);

    expect(sent.map((request) => request.ifNoneMatch)).toEqual([null, null]);
  });

  test.each([
    {
      entry: { updated_at: '2026-12-29T01:59:30Z' },
      message: 'returned an entry without html_url or updated_at',
    },
    {
      entry: { html_url: ISSUE_HTML_URL },
      message: 'returned an entry without html_url or updated_at',
    },
    {
      entry: { html_url: ISSUE_HTML_URL, updated_at: 'not a date' },
      message: 'returned an invalid updated_at',
    },
  ])('a comment entry $entry throws', async ({ entry, message }) => {
    const { fetchFn } = fakeFetchOf([
      () => new Response(JSON.stringify([entry]), { status: 200 }),
    ]);
    const repository = new GitHubRecentCommentListingRepository(
      'token',
      fetchFn,
    );

    await expect(repository.listRecentComments(REPOSITORY, 0)).rejects.toThrow(
      `listing comments of ${REPOSITORY} ${message}`,
    );
  });
  test('stops paging once a page holds only comments older than the cutoff', async () => {
    const olderPage = Array.from({ length: 100 }, (_, index) => ({
      html_url: `https://github.com/${REPOSITORY}/issues/${index + 1}#issuecomment-${index + 1}`,
      updated_at: '2026-12-29T00:30:00Z',
    }));
    const { fetchFn, sent } = fakeFetchOf([
      () =>
        new Response(JSON.stringify(olderPage), {
          status: 200,
          headers: {
            etag: 'W/"page-1"',
            link: `<https://api.github.com/repos/${REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100&page=2>; rel="next"`,
          },
        }),
    ]);
    const repository = new GitHubRecentCommentListingRepository(
      'token',
      fetchFn,
    );

    const comments = await repository.listRecentComments(
      REPOSITORY,
      Date.parse('2026-12-29T01:00:00Z'),
    );

    expect(sent).toHaveLength(1);
    expect(comments).toHaveLength(100);
  });
});
