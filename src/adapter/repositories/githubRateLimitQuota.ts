import ky from 'ky';

export type GithubRateLimitQuota = { core: number; graphql: number };

export const fetchGithubRateLimitJson = async (
  token: string,
): Promise<unknown> =>
  ky
    .get('https://api.github.com/rate_limit', {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    })
    .json<unknown>();

export const readGithubRateLimitQuota = async (
  token: string,
  fetchRateLimitJson: (token: string) => Promise<unknown>,
): Promise<GithubRateLimitQuota | null> => {
  try {
    const body = await fetchRateLimitJson(token);
    if (typeof body !== 'object' || body === null || !('resources' in body)) {
      return null;
    }
    const resources: unknown = body.resources;
    if (
      typeof resources !== 'object' ||
      resources === null ||
      !('core' in resources) ||
      !('graphql' in resources)
    ) {
      return null;
    }
    const core: unknown = resources.core;
    const graphql: unknown = resources.graphql;
    if (
      typeof core !== 'object' ||
      core === null ||
      !('remaining' in core) ||
      typeof graphql !== 'object' ||
      graphql === null ||
      !('remaining' in graphql)
    ) {
      return null;
    }
    const coreRemaining: unknown = core.remaining;
    const graphqlRemaining: unknown = graphql.remaining;
    if (
      typeof coreRemaining !== 'number' ||
      Number.isNaN(coreRemaining) ||
      typeof graphqlRemaining !== 'number' ||
      Number.isNaN(graphqlRemaining)
    ) {
      return null;
    }
    return { core: coreRemaining, graphql: graphqlRemaining };
  } catch {
    return null;
  }
};
