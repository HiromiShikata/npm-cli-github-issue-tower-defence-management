import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';

const repository = (): ApiV3CheerioRestIssueRepository =>
  new ApiV3CheerioRestIssueRepository(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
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
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/acme/widgets/issues?state=all&sort=updated&direction=desc&per_page=100',
      expect.objectContaining({ headers: expect.anything() }),
    );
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
    expect(fetchMock.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({ 'If-None-Match': 'etag-1' }),
      }),
    );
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
    const requestedUrls = fetchMock.mock.calls.map(
      ([url]) => new URL(String(url)),
    );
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
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      'token-one',
    );
    const secondToken = new ApiV3CheerioRestIssueRepository(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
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
    expect(fetchMock.mock.calls[2][1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({ 'If-None-Match': 'token-one-etag' }),
      }),
    );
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
