import {
  GraphqlProjectInboundIssueStatusRepository,
  type GraphqlProjectRepositories,
  type GraphqlProjectSource,
} from './GraphqlProjectInboundIssueStatusRepository';
import { GraphqlProjectInboundIssueCycleSnapshot } from './GraphqlProjectInboundIssueCycleSnapshot';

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
const issues = [
  { url: issueUrl, status: 'Awaiting Owner', isClosed: false },
  { url: 'https://github.com/o/r/issues/13', status: 'Done', isClosed: true },
];

const fakeRepositories = (overrides: {
  projectId?: string | null;
  project?: GraphqlProjectSource | null;
  issuesError?: Error;
}) => {
  const updateStatus = jest.fn(async () => undefined);
  const repositories: GraphqlProjectRepositories = {
    projectRepository: {
      findProjectIdByUrl: async () =>
        overrides.projectId === undefined ? 'P1' : overrides.projectId,
      getProject: async () =>
        overrides.project === undefined ? project : overrides.project,
    },
    issueRepository: {
      getAllIssues: async () => {
        if (overrides.issuesError) throw overrides.issuesError;
        return { issues };
      },
      updateStatus,
    },
  };
  return { repositories, updateStatus };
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

  it.each([
    {
      name: 'uses a fresh issue read before writing during an open cycle',
      cycleOpen: true,
      expectedFullProjectReads: 1,
    },
    {
      name: 'reads the full project once without an open cycle',
      cycleOpen: false,
      expectedFullProjectReads: 1,
    },
  ])('$name', async ({ cycleOpen, expectedFullProjectReads }) => {
    const cachedIssue = {
      url: issueUrl,
      status: 'Awaiting Owner',
      isClosed: false,
    };
    const freshIssue = {
      url: issueUrl,
      status: 'Awaiting Workspace',
      isClosed: false,
    };
    const getAllIssues = jest.fn(async () => ({ issues: [cachedIssue] }));
    const getIssueByUrl = jest.fn(async () => freshIssue);
    let singleIssueReadsAtWrite = 0;
    const updateStatus = jest.fn(async () => {
      singleIssueReadsAtWrite = getIssueByUrl.mock.calls.length;
    });
    const repositories: GraphqlProjectRepositories = {
      projectRepository: {
        findProjectIdByUrl: async () => 'P1',
        getProject: async () => project,
      },
      issueRepository: {
        getAllIssues,
        getIssueByUrl,
        updateStatus,
      },
    };
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => repositories,
    });
    const adapter = new GraphqlProjectInboundIssueStatusRepository({
      projectUrl,
      githubRepositories: () => repositories,
      snapshot,
    });
    if (cycleOpen) snapshot.beginCycle();

    await adapter.updateIssueStatus(issueUrl, 'Awaiting Workspace');

    expect(getAllIssues).toHaveBeenCalledTimes(expectedFullProjectReads);
    if (cycleOpen) {
      expect(singleIssueReadsAtWrite).toBe(1);
      expect(getIssueByUrl).toHaveBeenNthCalledWith(1, issueUrl, {
        bypassCache: true,
      });
      expect(updateStatus).toHaveBeenCalledWith(
        project,
        freshIssue,
        'S-AWAITING',
      );
    }
  });
});
