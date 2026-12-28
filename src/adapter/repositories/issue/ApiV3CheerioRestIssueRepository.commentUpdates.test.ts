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
    jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200, headers: { etag: 'etag-1' } }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const target = repository();
    const first = await target.listRecentlyUpdatedIssues('acme/widgets');
    await expect(target.listRecentlyUpdatedIssues('acme/widgets')).resolves.toEqual(first);
  });

  it('includes the status and repository name when REST rejects a request', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    await expect(repository().listRecentlyUpdatedIssues('acme/widgets')).rejects.toThrow(
      /503.*acme\/widgets/,
    );
  });
});
