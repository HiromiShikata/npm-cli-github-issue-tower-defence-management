import { fetchInTmuxByHumanLiveIssueStates } from './GraphqlIssueLiveStateRepository';

const issueUrl = (number: number): string =>
  `https://github.com/example-org/example-repo/issues/${number}`;

describe('fetchInTmuxByHumanLiveIssueStates', () => {
  it('batches at 25 and builds aliased issue queries', async () => {
    const issueUrls = Array.from({ length: 26 }, (_, index) =>
      issueUrl(index + 1),
    );
    const queries: string[] = [];
    const states = await fetchInTmuxByHumanLiveIssueStates({
      ghToken: 'test-token',
      issueUrls,
      projectId: 'project-1',
      postGraphql: async ({ query }) => {
        queries.push(query);
        const aliases = [...query.matchAll(/(i\d+): repository/g)].map(
          ([, alias]) => alias,
        );
        return {
          data: Object.fromEntries(
            aliases.map((alias) => [
              alias,
              {
                issue: {
                  url: issueUrl(Number(alias.slice(1)) + 1),
                  state: 'OPEN',
                  projectItems: { nodes: [] },
                },
              },
            ]),
          ),
        };
      },
    });

    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain(
      'i0: repository(owner: "example-org", name: "example-repo")',
    );
    expect(queries[0]).toContain('issue(number: 1)');
    expect(queries[0]).toContain('fieldValueByName(name: "Status")');
    expect(queries[0]).toContain('projectItems(first: 100)');
    expect(states.size).toBe(26);
  });

  it('uses the Status belonging to the requested project and maps closed issues', async () => {
    const target = issueUrl(1);
    const states = await fetchInTmuxByHumanLiveIssueStates({
      ghToken: 'test-token',
      issueUrls: [target],
      projectId: 'target-project',
      postGraphql: async () => ({
        data: {
          i0: {
            issue: {
              url: target,
              state: 'CLOSED',
              projectItems: {
                nodes: [
                  {
                    project: { id: 'other-project' },
                    fieldValueByName: { name: 'In Tmux by human' },
                  },
                  {
                    project: { id: 'target-project' },
                    fieldValueByName: { name: 'Done' },
                  },
                ],
              },
            },
          },
        },
      }),
    });

    expect(states.get(target)).toEqual({
      url: target,
      isClosed: true,
      statusName: 'Done',
    });
  });

  it.each([
    ['a missing repository', { data: {} }],
    ['a null issue', { data: { i0: { issue: null } } }],
  ])('maps %s to an unknown state', async (_caseName, response) => {
    const target = issueUrl(1);
    const states = await fetchInTmuxByHumanLiveIssueStates({
      ghToken: 'test-token',
      issueUrls: [target],
      projectId: 'target-project',
      postGraphql: async () => response,
    });

    expect(states.get(target)).toBeNull();
  });

  it('rejects a URL that is not a GitHub issue URL', async () => {
    await expect(
      fetchInTmuxByHumanLiveIssueStates({
        ghToken: 'test-token',
        issueUrls: ['https://github.com/example-org/example-repo/pulls/1'],
        projectId: 'target-project',
        postGraphql: async () => ({ data: {} }),
      }),
    ).rejects.toThrow();
  });

  it('throws GraphQL errors other than not-found errors', async () => {
    await expect(
      fetchInTmuxByHumanLiveIssueStates({
        ghToken: 'test-token',
        issueUrls: [issueUrl(1)],
        projectId: 'target-project',
        postGraphql: async () => ({
          errors: [{ message: 'permission denied' }],
        }),
      }),
    ).rejects.toThrow('permission denied');
  });

  it.each([null, 'invalid response', 42, false])(
    'rejects a non-object GraphQL response with the invalid response error',
    async (response) => {
      await expect(
        fetchInTmuxByHumanLiveIssueStates({
          ghToken: 'test-token',
          issueUrls: [issueUrl(1)],
          projectId: 'target-project',
          postGraphql: async () => response,
        }),
      ).rejects.toThrow('Invalid GitHub GraphQL response');
    },
  );
});
