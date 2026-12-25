import { orderIndicesByRemainingQuota } from './githubReadQuotaOrdering';

describe('orderIndicesByRemainingQuota', () => {
  it.each([
    {
      name: 'orders core by remaining core quota, highest first',
      quotas: [
        { core: 100, graphql: 0 },
        { core: 5000, graphql: 0 },
        { core: 300, graphql: 0 },
      ],
      bucket: 'core' as const,
      expected: [1, 2, 0],
    },
    {
      name: 'orders graphql by remaining graphql quota, not core',
      quotas: [
        { core: 9000, graphql: 1 },
        { core: 1, graphql: 9 },
      ],
      bucket: 'graphql' as const,
      expected: [1, 0],
    },
    {
      name: 'places unknown quota last',
      quotas: [null, { core: 10, graphql: 10 }],
      bucket: 'core' as const,
      expected: [1, 0],
    },
    {
      name: 'keeps input order when every quota is unknown',
      quotas: [null, null],
      bucket: 'core' as const,
      expected: [0, 1],
    },
    {
      name: 'keeps input order for equal remaining quota',
      quotas: [
        { core: 50, graphql: 0 },
        { core: 50, graphql: 0 },
      ],
      bucket: 'core' as const,
      expected: [0, 1],
    },
    {
      name: 'returns an empty order for no tokens',
      quotas: [],
      bucket: 'core' as const,
      expected: [],
    },
  ])('$name', ({ quotas, bucket, expected }) => {
    expect(orderIndicesByRemainingQuota(quotas, bucket)).toEqual(expected);
  });
});
