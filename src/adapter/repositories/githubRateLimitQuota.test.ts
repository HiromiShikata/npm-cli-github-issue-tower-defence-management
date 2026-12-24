type FetchRateLimitJson = (token: string) => Promise<unknown>;
type GithubRateLimitQuota = { core: number; graphql: number };
type ReadGithubRateLimitQuota = (
  token: string,
  fetchRateLimitJson: FetchRateLimitJson,
) => Promise<GithubRateLimitQuota | null>;

const githubRateLimitQuotaModule = jest.requireActual<{
  readGithubRateLimitQuota: ReadGithubRateLimitQuota;
}>('./githubRateLimitQuota');
const { readGithubRateLimitQuota } = githubRateLimitQuotaModule;

describe('readGithubRateLimitQuota', () => {
  it.each([
    { coreRemaining: 0, graphqlRemaining: 0 },
    { coreRemaining: 17, graphqlRemaining: 29 },
    { coreRemaining: 5000, graphqlRemaining: 10000 },
  ])(
    'returns the remaining core and GraphQL quota for $coreRemaining and $graphqlRemaining',
    async ({ coreRemaining, graphqlRemaining }) => {
      const fetchRateLimitJson: jest.MockedFunction<FetchRateLimitJson> = jest
        .fn<Promise<unknown>, [string]>()
        .mockResolvedValue({
          resources: {
            core: { remaining: coreRemaining },
            graphql: { remaining: graphqlRemaining },
          },
        });

      await expect(
        readGithubRateLimitQuota('token-value', fetchRateLimitJson),
      ).resolves.toEqual({
        core: coreRemaining,
        graphql: graphqlRemaining,
      });
    },
  );

  it('passes the supplied token to fetchRateLimitJson', async () => {
    const fetchRateLimitJson: jest.MockedFunction<FetchRateLimitJson> = jest
      .fn<Promise<unknown>, [string]>()
      .mockResolvedValue({
        resources: {
          core: { remaining: 1 },
          graphql: { remaining: 2 },
        },
      });

    await readGithubRateLimitQuota('supplied-token', fetchRateLimitJson);

    expect(fetchRateLimitJson).toHaveBeenCalledWith('supplied-token');
  });

  it('returns null when fetchRateLimitJson rejects with an Error', async () => {
    const fetchRateLimitJson: jest.MockedFunction<FetchRateLimitJson> = jest
      .fn<Promise<unknown>, [string]>()
      .mockRejectedValue(new Error('rate limit endpoint unavailable'));

    await expect(
      readGithubRateLimitQuota('token-value', fetchRateLimitJson),
    ).resolves.toBeNull();
  });

  it.each([
    { name: 'null', body: null },
    { name: 'a string', body: 'not a rate limit response' },
    { name: 'an object without resources', body: {} },
    { name: 'resources without core', body: { resources: { graphql: {} } } },
    { name: 'resources without graphql', body: { resources: { core: {} } } },
    {
      name: 'a string core remaining value',
      body: {
        resources: {
          core: { remaining: '1' },
          graphql: { remaining: 2 },
        },
      },
    },
    {
      name: 'a NaN GraphQL remaining value',
      body: {
        resources: {
          core: { remaining: 1 },
          graphql: { remaining: Number.NaN },
        },
      },
    },
  ])('returns null for $name', async ({ body }) => {
    const fetchRateLimitJson: jest.MockedFunction<FetchRateLimitJson> = jest
      .fn<Promise<unknown>, [string]>()
      .mockResolvedValue(body);

    await expect(
      readGithubRateLimitQuota('token-value', fetchRateLimitJson),
    ).resolves.toBeNull();
  });

  it('calls fetchRateLimitJson exactly once per invocation', async () => {
    const fetchRateLimitJson: jest.MockedFunction<FetchRateLimitJson> = jest
      .fn<Promise<unknown>, [string]>()
      .mockResolvedValue({
        resources: {
          core: { remaining: 1 },
          graphql: { remaining: 2 },
        },
      });

    await readGithubRateLimitQuota('token-value', fetchRateLimitJson);

    expect(fetchRateLimitJson).toHaveBeenCalledTimes(1);
  });
});
