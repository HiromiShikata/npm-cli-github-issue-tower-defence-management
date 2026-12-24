import {
  GraphqlProjectInboundIssueStatusRepository,
  type GraphqlProjectIssueSource,
  type GraphqlProjectRepositories,
  type GraphqlProjectSource,
} from './GraphqlProjectInboundIssueStatusRepository';

const projectUrl = 'https://github.com/orgs/example/projects/1';
const issueUrl = 'https://github.com/o/r/issues/12';
const project: GraphqlProjectSource = {
  status: {
    statuses: [
      { id: 'S-AWAITING', name: 'Awaiting Workspace' },
      { id: 'S-OWNER', name: 'Awaiting Owner' },
    ],
  },
};
type TestIssue = GraphqlProjectIssueSource & { projectId: string };
const issues: TestIssue[] = [
  {
    projectId: 'P1',
    url: issueUrl,
    status: 'Awaiting Owner',
    isClosed: false,
  },
  {
    projectId: 'P1',
    url: 'https://github.com/o/r/issues/13',
    status: 'Done',
    isClosed: true,
  },
];

const fakeRepositories = (overrides: {
  projectId?: string | null;
  project?: GraphqlProjectSource | null;
  issuesError?: Error;
  issue?: TestIssue | null;
}) => {
  const updateStatus = jest.fn(async () => undefined);
  const getAllIssues = jest.fn<
    Promise<{ issues: GraphqlProjectIssueSource[] }>,
    [string]
  >(async () => {
    if (overrides.issuesError) throw overrides.issuesError;
    return { issues };
  });
  const getIssueByUrl = jest.fn<
    Promise<GraphqlProjectIssueSource | null>,
    [string, { bypassCache?: boolean; projectId?: string }?]
  >(
    async (
      url: string,
      options?: { bypassCache?: boolean; projectId?: string },
    ): Promise<GraphqlProjectIssueSource | null> => {
      if (overrides.issuesError) throw overrides.issuesError;
      const result =
        overrides.issue !== undefined
          ? overrides.issue
          : (issues.find((issue) => issue.url === url) ?? null);
      const requestedProjectId = options?.projectId ?? 'P1';
      return result !== null && result.projectId === requestedProjectId
        ? result
        : null;
    },
  );
  const repositories: GraphqlProjectRepositories = {
    projectRepository: {
      findProjectIdByUrl: async () =>
        overrides.projectId === undefined ? 'P1' : overrides.projectId,
      getProject: async () =>
        overrides.project === undefined ? project : overrides.project,
    },
    issueRepository: {
      getAllIssues,
      updateStatus,
      getIssueByUrl,
    },
  };
  return { repositories, updateStatus, getIssueByUrl, getAllIssues };
};

const adapterWith = (repositories: GraphqlProjectRepositories) =>
  new GraphqlProjectInboundIssueStatusRepository({
    projectUrl,
    githubRepositories: () => repositories,
  });

describe('GraphqlProjectInboundIssueStatusRepository readIssueStatus', () => {
  it.each([
    [
      'an issue of the project',
      issueUrl,
      { status: 'Awaiting Owner', isClosed: false },
    ],
    [
      'an issue that is not in the project',
      'https://github.com/o/r/issues/99',
      null,
    ],
  ])('reads the status of %s', async (_label, url, expected) => {
    const { repositories } = fakeRepositories({});
    await expect(
      adapterWith(repositories).readIssueStatus(url),
    ).resolves.toEqual(expected);
  });

  it('returns null for an issue in another project', async () => {
    const { repositories } = fakeRepositories({
      issue: { ...issues[0], projectId: 'P2' },
    });
    await expect(
      adapterWith(repositories).readIssueStatus(issueUrl),
    ).resolves.toBeNull();
  });

  it.each([
    [
      'readIssueStatus',
      (adapter: GraphqlProjectInboundIssueStatusRepository) =>
        adapter.readIssueStatus(issueUrl),
    ],
    [
      'updateIssueStatus',
      (adapter: GraphqlProjectInboundIssueStatusRepository) =>
        adapter.updateIssueStatus(issueUrl, 'Awaiting Workspace'),
    ],
  ])(
    'treats an item returned for another project as outside the project in %s',
    async (_name, run) => {
      const { repositories, getIssueByUrl } = fakeRepositories({
        issue: { ...issues[0], projectId: 'P2' },
      });
      const result = run(adapterWith(repositories));
      if (_name === 'readIssueStatus') {
        await expect(result).resolves.toBeNull();
      } else {
        await expect(result).rejects.toThrow(
          `issue is not in the project: ${issueUrl}`,
        );
      }
      expect(getIssueByUrl).toHaveBeenCalledWith(issueUrl, {
        bypassCache: true,
        projectId: 'P1',
      });
    },
  );

  it('fails with the project URL when the project is not found', async () => {
    const { repositories } = fakeRepositories({ projectId: null });
    await expect(
      adapterWith(repositories).readIssueStatus(issueUrl),
    ).rejects.toThrow(projectUrl);
  });

  it('propagates a failure of the issue read', async () => {
    const { repositories } = fakeRepositories({
      issuesError: new Error('issues boom'),
    });
    await expect(
      adapterWith(repositories).readIssueStatus(issueUrl),
    ).rejects.toThrow('issues boom');
  });
});

describe('GraphqlProjectInboundIssueStatusRepository updateIssueStatus', () => {
  it('sets the option id of the named status on the issue', async () => {
    const { repositories, updateStatus } = fakeRepositories({});
    await adapterWith(repositories).updateIssueStatus(
      issueUrl,
      'Awaiting Workspace',
    );
    expect(updateStatus).toHaveBeenCalledWith(project, issues[0], 'S-AWAITING');
  });

  it('rejects a status option the project does not have with its status name', async () => {
    const { repositories, updateStatus } = fakeRepositories({});
    await expect(
      adapterWith(repositories).updateIssueStatus(issueUrl, 'Nonexistent'),
    ).rejects.toThrow('project has no Nonexistent status option');
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('rejects an issue outside the project with its URL', async () => {
    const { repositories, updateStatus } = fakeRepositories({
      issue: { ...issues[0], projectId: 'P2' },
    });
    await expect(
      adapterWith(repositories).updateIssueStatus(
        issueUrl,
        'Awaiting Workspace',
      ),
    ).rejects.toThrow(`issue is not in the project: ${issueUrl}`);
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['a status option the project does not have', issueUrl, 'Nonexistent'],
    [
      'an issue outside the project',
      'https://github.com/o/r/issues/99',
      'Awaiting Workspace',
    ],
  ])('rejects %s without writing', async (_label, url, statusName) => {
    const { repositories, updateStatus } = fakeRepositories({});
    await expect(
      adapterWith(repositories).updateIssueStatus(url, statusName),
    ).rejects.toThrow();
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('counts URL lookups without whole-project listings for each public method', async () => {
    const cases = [
      {
        name: 'readIssueStatus',
        run: (adapter: GraphqlProjectInboundIssueStatusRepository) =>
          adapter.readIssueStatus(issueUrl),
        expectedLookups: 1,
      },
      {
        name: 'updateIssueStatus',
        run: (adapter: GraphqlProjectInboundIssueStatusRepository) =>
          adapter.updateIssueStatus(issueUrl, 'Awaiting Workspace'),
        expectedLookups: 1,
      },
    ];
    for (const testCase of cases) {
      const { repositories, getIssueByUrl, getAllIssues } = fakeRepositories(
        {},
      );
      await testCase.run(adapterWith(repositories));
      expect(getAllIssues).toHaveBeenCalledTimes(0);
      expect(getIssueByUrl).toHaveBeenCalledTimes(testCase.expectedLookups);
    }
  });
});
