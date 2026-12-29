import {
  GraphqlProjectInboundIssueStatusRepository,
  type GraphqlProjectIssueSource,
  type GraphqlProjectRepositories,
  type GraphqlProjectSource,
} from './GraphqlProjectInboundIssueStatusRepository';
import { GraphqlProjectInboundIssueCycleSnapshot } from './GraphqlProjectInboundIssueCycleSnapshot';
import { GraphqlProjectInboundNextActionRepository } from './GraphqlProjectInboundNextActionRepository';

const projectUrl = 'https://github.com/orgs/example/projects/1';
const project: GraphqlProjectSource = {
  status: { statuses: [{ id: 'status-1', name: 'Todo' }] },
  nextActionDate: { fieldId: 'date-field' },
  nextActionHour: { fieldId: 'hour-field' },
};

const issue = (url: string): GraphqlProjectIssueSource => ({
  url,
  status: 'Todo',
  isClosed: false,
  nextActionDate: new Date('2026-12-25'),
  nextActionHour: 9,
});

const issueUrls = [
  'https://github.com/o/r/issues/1',
  'https://github.com/o/r/issues/2',
  'https://github.com/o/r/issues/3',
];

type FakeProject = {
  repositories: GraphqlProjectRepositories;
  getAllIssues: jest.Mock;
  getIssueByUrl: jest.Mock;
  clearProjectField: jest.Mock;
};

const fakeProjectWith = (
  extraIssue?: GraphqlProjectIssueSource,
  projectIssues: GraphqlProjectIssueSource[] = issueUrls.map(issue),
): FakeProject => {
  const singleIssues = new Map(projectIssues.map((item) => [item.url, item]));
  if (extraIssue !== undefined) singleIssues.set(extraIssue.url, extraIssue);
  const getAllIssues = jest.fn(async () => ({ issues: projectIssues }));
  const getIssueByUrl = jest.fn(
    async (issueUrl: string) => singleIssues.get(issueUrl) ?? null,
  );
  const clearProjectField = jest.fn(
    async (
      _project: GraphqlProjectSource,
      fieldId: string,
      item: GraphqlProjectIssueSource,
    ) => {
      const current = singleIssues.get(item.url);
      if (current === undefined) return;
      if (fieldId === project.nextActionDate?.fieldId)
        current.nextActionDate = null;
      if (fieldId === project.nextActionHour?.fieldId)
        current.nextActionHour = null;
    },
  );
  const repositories: GraphqlProjectRepositories = {
    projectRepository: {
      findProjectIdByUrl: jest.fn(async () => 'project-1'),
      getProject: jest.fn(async () => project),
    },
    issueRepository: {
      getAllIssues,
      getIssueByUrl,
      updateStatus: jest.fn(async () => undefined),
      clearProjectField,
    },
  };
  return { repositories, getAllIssues, getIssueByUrl, clearProjectField };
};

const repositoriesWith = (
  repositories: GraphqlProjectRepositories,
  snapshot?: GraphqlProjectInboundIssueCycleSnapshot,
) => ({
  status: new GraphqlProjectInboundIssueStatusRepository({
    projectUrl,
    githubRepositories: () => repositories,
    ...(snapshot === undefined ? {} : { snapshot }),
  }),
  nextAction: new GraphqlProjectInboundNextActionRepository({
    projectUrl,
    githubRepositories: () => repositories,
    ...(snapshot === undefined ? {} : { snapshot }),
  }),
});

describe('GraphqlProjectInboundIssueCycleSnapshot', () => {
  it('finds next-action URLs with one cycle read and preserves no-cycle results', async () => {
    const mixedIssues = issueUrls.map(issue);
    mixedIssues[1].nextActionDate = null;
    mixedIssues[1].nextActionHour = null;
    const cases = [
      { label: 'with a cycle', useCycle: true, expectedScans: 1 },
      { label: 'without a cycle', useCycle: false, expectedScans: 2 },
    ];
    const findInputs = [
      [issueUrls[0], issueUrls[1]],
      [],
      [
        issueUrls[1],
        'https://github.com/o/r/issues/not-in-project',
        issueUrls[2],
      ],
    ];

    for (const testCase of cases) {
      const fake = fakeProjectWith(
        undefined,
        mixedIssues.map((item) => ({ ...item })),
      );
      const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
        projectUrl,
        githubRepositories: () => fake.repositories,
      });
      const repositories = repositoriesWith(
        fake.repositories,
        testCase.useCycle ? snapshot : undefined,
      );
      const standaloneFake = fakeProjectWith(
        undefined,
        mixedIssues.map((item) => ({ ...item })),
      );
      const standaloneNextAction = repositoriesWith(
        standaloneFake.repositories,
      ).nextAction;
      const expectedResults = [];
      for (const [inputIndex, input] of findInputs.entries()) {
        expectedResults.push(
          await standaloneNextAction.findIssueUrlsWithNextActionSet(input),
        );
        expect(standaloneFake.getAllIssues).toHaveBeenCalledTimes(
          [1, 1, 2][inputIndex],
        );
      }

      if (testCase.useCycle) {
        repositories.status.beginCycle();
        repositories.nextAction.beginCycle();
      }

      const actualResults = [];
      for (const input of findInputs) {
        actualResults.push(
          await repositories.nextAction.findIssueUrlsWithNextActionSet(input),
        );
      }
      expect(actualResults).toEqual(expectedResults);

      if (testCase.useCycle) {
        await repositories.nextAction.clearNextActionIfSet(issueUrls[0]);
        await repositories.status.readIssueStatus(issueUrls[1]);
        repositories.status.endCycle();
        repositories.nextAction.endCycle();
      }
      expect(fake.getAllIssues).toHaveBeenCalledTimes(testCase.expectedScans);
      expect(standaloneFake.getAllIssues).toHaveBeenCalledTimes(2);
    }
  });

  it('scans once for several repository reads in a cycle and preserves the no-cycle baseline', async () => {
    const cases = [
      { label: 'with a cycle', useCycle: true, expectedScans: 1 },
      { label: 'without a cycle', useCycle: false, expectedScans: 9 },
    ];

    for (const testCase of cases) {
      const fake = fakeProjectWith();
      const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
        projectUrl,
        githubRepositories: () => fake.repositories,
      });
      const repositories = repositoriesWith(
        fake.repositories,
        testCase.useCycle ? snapshot : undefined,
      );
      if (testCase.useCycle) {
        repositories.status.beginCycle();
        repositories.nextAction.beginCycle();
      }

      for (const url of issueUrls) {
        await repositories.status.readIssueStatus(url);
        await repositories.nextAction.clearNextActionIfSet(url);
      }

      if (testCase.useCycle) {
        repositories.status.endCycle();
        repositories.nextAction.endCycle();
      }
      expect(fake.getAllIssues).toHaveBeenCalledTimes(testCase.expectedScans);
    }
  });

  it('reads the current status live after the cycle snapshot is loaded', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    const { status } = repositoriesWith(fake.repositories, snapshot);
    status.beginCycle();
    await snapshot.loadProjectIssues();

    await expect(status.readIssueStatus(issueUrls[0])).resolves.toMatchObject({
      status: 'Todo',
    });
    fake.getIssueByUrl.mockImplementation(async (issueUrl: string) =>
      issueUrl === issueUrls[0]
        ? { ...issue(issueUrl), status: 'In Progress' }
        : null,
    );

    await expect(status.readIssueStatus(issueUrls[0])).resolves.toMatchObject({
      status: 'In Progress',
    });

    expect(fake.getAllIssues).toHaveBeenCalledTimes(1);
    expect(fake.getIssueByUrl).toHaveBeenCalledWith(issueUrls[0], {
      bypassCache: true,
    });
    status.endCycle();
  });

  it('does not clear a next action that the live read shows as absent', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    const repositories = repositoriesWith(fake.repositories, snapshot);
    repositories.status.beginCycle();
    repositories.nextAction.beginCycle();
    await snapshot.loadProjectIssues();

    await repositories.status.readIssueStatus(issueUrls[0]);
    fake.getIssueByUrl.mockImplementation(async (issueUrl: string) =>
      issueUrl === issueUrls[0]
        ? {
            ...issue(issueUrl),
            nextActionDate: null,
            nextActionHour: null,
          }
        : null,
    );

    await expect(
      repositories.nextAction.clearNextActionIfSet(issueUrls[0]),
    ).resolves.toBe(false);

    expect(fake.clearProjectField).not.toHaveBeenCalled();
    expect(fake.getAllIssues).toHaveBeenCalledTimes(1);
    expect(fake.getIssueByUrl).toHaveBeenCalledWith(issueUrls[0], {
      bypassCache: true,
    });
    repositories.nextAction.endCycle();
    repositories.status.endCycle();
  });

  it('finds next actions from live reads in the requested order', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    const repositories = repositoriesWith(fake.repositories, snapshot);
    repositories.status.beginCycle();
    repositories.nextAction.beginCycle();
    await snapshot.loadProjectIssues();

    await repositories.status.readIssueStatus(issueUrls[0]);
    fake.getIssueByUrl.mockImplementation(async (issueUrl: string) => {
      if (issueUrl === issueUrls[0])
        return {
          ...issue(issueUrl),
          nextActionDate: null,
          nextActionHour: null,
        };
      if (issueUrl === issueUrls[1]) return issue(issueUrl);
      return null;
    });

    await expect(
      repositories.nextAction.findIssueUrlsWithNextActionSet([
        issueUrls[0],
        issueUrls[1],
      ]),
    ).resolves.toEqual([issueUrls[1]]);

    expect(fake.getAllIssues).toHaveBeenCalledTimes(1);
    expect(fake.getIssueByUrl).toHaveBeenCalledWith(issueUrls[0], {
      bypassCache: true,
    });
    expect(fake.getIssueByUrl).toHaveBeenCalledWith(issueUrls[1], {
      bypassCache: true,
    });
    repositories.nextAction.endCycle();
    repositories.status.endCycle();
  });

  it('reflects cleared values in later reads during the same cycle', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    const { nextAction } = repositoriesWith(fake.repositories, snapshot);
    nextAction.beginCycle();

    await expect(nextAction.clearNextActionIfSet(issueUrls[0])).resolves.toBe(
      true,
    );
    await expect(nextAction.clearNextActionIfSet(issueUrls[0])).resolves.toBe(
      false,
    );

    expect(fake.clearProjectField).toHaveBeenCalledTimes(2);
    expect(fake.getIssueByUrl).toHaveBeenCalledWith(issueUrls[0], {
      bypassCache: true,
    });
    expect(fake.getIssueByUrl.mock.results.at(-1)?.value).toBeDefined();
    expect(
      await fake.getIssueByUrl(issueUrls[0], { bypassCache: true }),
    ).toMatchObject({
      nextActionDate: null,
      nextActionHour: null,
    });
    nextAction.endCycle();
  });

  it('refreshes and clears an item created during the cycle', async () => {
    const createdIssue = issue('https://github.com/o/r/issues/99');
    const fake = fakeProjectWith(createdIssue);
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    const { nextAction } = repositoriesWith(fake.repositories, snapshot);
    nextAction.beginCycle();

    await expect(
      nextAction.clearNextActionIfSet(createdIssue.url),
    ).resolves.toBe(true);

    expect(fake.getAllIssues).toHaveBeenCalledTimes(1);
    expect(fake.getIssueByUrl).toHaveBeenCalledTimes(2);
    expect(fake.getIssueByUrl.mock.calls).toEqual([
      [createdIssue.url, { bypassCache: true }],
      [createdIssue.url, { bypassCache: true }],
    ]);
    expect(fake.clearProjectField).toHaveBeenCalledTimes(2);
    nextAction.endCycle();
  });

  it('keeps a reference-counted cycle active until the final end', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    const { status } = repositoriesWith(fake.repositories, snapshot);
    status.beginCycle();
    status.beginCycle();
    await snapshot.loadProjectIssues();
    await status.readIssueStatus(issueUrls[0]);
    status.endCycle();

    expect(snapshot.isActive()).toBe(true);
    await status.readIssueStatus(issueUrls[1]);
    expect(fake.getAllIssues).toHaveBeenCalledTimes(1);

    status.endCycle();
    expect(snapshot.isActive()).toBe(false);
    await status.readIssueStatus(issueUrls[2]);
    expect(fake.getAllIssues).toHaveBeenCalledTimes(2);
  });

  it('performs a fresh full read outside a cycle', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });

    await snapshot.loadProjectIssues();
    await snapshot.loadProjectIssues();

    expect(fake.getAllIssues).toHaveBeenCalledTimes(2);
  });

  it('rejects a refresh when the issue repository cannot read one issue', async () => {
    const fake = fakeProjectWith();
    const repositoriesWithoutSingleRead: GraphqlProjectRepositories = {
      ...fake.repositories,
      issueRepository: {
        getAllIssues: fake.getAllIssues,
        updateStatus: jest.fn(async () => undefined),
      },
    };
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => repositoriesWithoutSingleRead,
    });
    snapshot.beginCycle();

    await expect(snapshot.refreshIssue(issueUrls[0])).rejects.toThrow(
      'issue repository cannot read a single issue',
    );
  });

  it('refreshes one issue without loading the project when no project load exists', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    snapshot.beginCycle();

    await expect(snapshot.refreshIssue(issueUrls[0])).resolves.toEqual(
      issue(issueUrls[0]),
    );

    expect(fake.getIssueByUrl).toHaveBeenCalledWith(issueUrls[0], {
      bypassCache: true,
    });
    expect(fake.getAllIssues).not.toHaveBeenCalled();
  });

  it('keeps an issue outside the project absent when refreshing without a project load', async () => {
    const fake = fakeProjectWith();
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () => fake.repositories,
    });
    snapshot.beginCycle();

    await expect(
      snapshot.refreshIssue('https://github.com/o/r/issues/not-in-project'),
    ).resolves.toBeNull();

    expect(fake.getIssueByUrl).toHaveBeenCalledWith(
      'https://github.com/o/r/issues/not-in-project',
      { bypassCache: true },
    );
    expect(fake.getAllIssues).not.toHaveBeenCalled();
  });
});
