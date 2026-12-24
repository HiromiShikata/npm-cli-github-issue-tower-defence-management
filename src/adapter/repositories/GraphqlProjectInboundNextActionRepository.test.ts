import type {
  GraphqlProjectIssueSource,
  GraphqlProjectRepositories,
} from './GraphqlProjectInboundIssueStatusRepository';
import { GraphqlProjectInboundNextActionRepository } from './GraphqlProjectInboundNextActionRepository';

const projectUrl = 'https://github.com/orgs/example/projects/1';
const issueUrl = 'https://github.com/o/r/issues/12';
const project = {
  status: { statuses: [] },
  nextActionDate: { fieldId: 'date-field' },
  nextActionHour: { fieldId: 'hour-field' },
};
type TestIssue = GraphqlProjectIssueSource & { projectId: string };
type ReadIssues = jest.Mock<
  Promise<{ issues: GraphqlProjectIssueSource[] }>,
  []
>;
const issue: TestIssue = {
  projectId: 'project-1',
  url: issueUrl,
  status: null,
  isClosed: false,
  nextActionDate: new Date('2026-12-25'),
  nextActionHour: 9,
};

const adapterWith = (
  readIssues: ReadIssues,
  clearProjectField: jest.Mock,
  getAllIssues: ReadIssues = readIssues,
) => {
  const getIssueByUrl = jest.fn<
    Promise<GraphqlProjectIssueSource | null>,
    [string, { bypassCache?: boolean; projectId?: string }?]
  >(
    async (
      url: string,
      options?: { bypassCache?: boolean; projectId?: string },
    ): Promise<GraphqlProjectIssueSource | null> => {
      const result = await readIssues();
      const requestedProjectId = options?.projectId ?? 'project-1';
      return (
        result.issues.find(
          (readIssue: GraphqlProjectIssueSource & { projectId?: string }) =>
            readIssue.url === url && readIssue.projectId === requestedProjectId,
        ) ?? null
      );
    },
  );
  const adapter = new GraphqlProjectInboundNextActionRepository({
    projectUrl,
    githubRepositories: (): GraphqlProjectRepositories => ({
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
    }),
  });
  return { adapter, getIssueByUrl, getAllIssues };
};

describe('GraphqlProjectInboundNextActionRepository', () => {
  it('returns waiting issue URLs in input order and skips issues outside the project', async () => {
    const firstUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const secondUrl = 'https://github.com/example-org/example-tasks/issues/2';
    const thirdUrl = 'https://github.com/example-org/example-tasks/issues/3';
    const readIssues = jest.fn<
      Promise<{ issues: GraphqlProjectIssueSource[] }>,
      []
    >(async () => ({
      issues: [
        { ...issue, url: firstUrl, nextActionDate: null, nextActionHour: 8 },
        {
          ...issue,
          url: secondUrl,
          nextActionDate: null,
          nextActionHour: null,
        },
        {
          ...issue,
          url: thirdUrl,
          nextActionDate: new Date('2026-12-25'),
          nextActionHour: null,
        },
      ],
    }));

    await expect(
      adapterWith(readIssues, jest.fn()).adapter.findIssueUrlsWithNextActionSet(
        [
          thirdUrl,
          secondUrl,
          firstUrl,
          'https://github.com/example-org/example-tasks/issues/99',
        ],
      ),
    ).resolves.toEqual([thirdUrl, firstUrl]);
    expect(readIssues).toHaveBeenCalled();
  });

  it('returns an empty list without loading the project for empty input', async () => {
    const readIssues = jest.fn<
      Promise<{ issues: GraphqlProjectIssueSource[] }>,
      []
    >(async () => ({ issues: [] }));

    await expect(
      adapterWith(readIssues, jest.fn()).adapter.findIssueUrlsWithNextActionSet(
        [],
      ),
    ).resolves.toEqual([]);
    expect(readIssues).not.toHaveBeenCalled();
  });

  it('clears both set Next Action fields and returns true after read-back', async () => {
    const readIssues = jest
      .fn<Promise<{ issues: GraphqlProjectIssueSource[] }>, []>()
      .mockResolvedValueOnce({ issues: [issue] })
      .mockResolvedValueOnce({
        issues: [{ ...issue, nextActionDate: null, nextActionHour: null }],
      });
    const clearProjectField = jest.fn(async () => undefined);

    await expect(
      adapterWith(readIssues, clearProjectField).adapter.clearNextActionIfSet(
        issueUrl,
      ),
    ).resolves.toBe(true);
    expect(clearProjectField).toHaveBeenNthCalledWith(
      1,
      project,
      'date-field',
      issue,
    );
    expect(clearProjectField).toHaveBeenNthCalledWith(
      2,
      project,
      'hour-field',
      issue,
    );
    expect(readIssues).toHaveBeenCalledTimes(2);
  });

  it('returns false without writing when neither Next Action field is set', async () => {
    const readIssues = jest.fn<
      Promise<{ issues: GraphqlProjectIssueSource[] }>,
      []
    >(async () => ({
      issues: [{ ...issue, nextActionDate: null, nextActionHour: null }],
    }));
    const clearProjectField = jest.fn(async () => undefined);

    await expect(
      adapterWith(readIssues, clearProjectField).adapter.clearNextActionIfSet(
        issueUrl,
      ),
    ).resolves.toBe(false);
    expect(clearProjectField).not.toHaveBeenCalled();
  });

  it('returns false without writing when the issue is in another project', async () => {
    const readIssues = jest.fn<
      Promise<{ issues: GraphqlProjectIssueSource[] }>,
      []
    >(async () => ({
      issues: [{ ...issue, projectId: 'project-2' }],
    }));
    const clearProjectField = jest.fn(async () => undefined);

    await expect(
      adapterWith(readIssues, clearProjectField).adapter.clearNextActionIfSet(
        issueUrl,
      ),
    ).resolves.toBe(false);
    expect(clearProjectField).not.toHaveBeenCalled();
  });

  it.each([
    [
      'clearNextActionIfSet',
      (adapter: GraphqlProjectInboundNextActionRepository) =>
        adapter.clearNextActionIfSet(issueUrl),
    ],
    [
      'findIssueUrlsWithNextActionSet',
      (adapter: GraphqlProjectInboundNextActionRepository) =>
        adapter.findIssueUrlsWithNextActionSet([issueUrl]),
    ],
  ])(
    'treats an item returned for another project as outside the project in %s',
    async (_name, run) => {
      const readIssues = jest.fn(async () => ({
        issues: [{ ...issue, projectId: 'project-2' }],
      }));
      const { adapter, getIssueByUrl } = adapterWith(readIssues, jest.fn());
      const result = run(adapter);
      if (_name === 'clearNextActionIfSet') {
        await expect(result).resolves.toBe(false);
      } else {
        await expect(result).resolves.toEqual([]);
      }
      expect(getIssueByUrl).toHaveBeenCalledWith(issueUrl, {
        bypassCache: true,
        projectId: 'project-1',
      });
    },
  );

  it('throws the current error when read-back still shows a Next Action value', async () => {
    const readIssues = jest
      .fn<Promise<{ issues: GraphqlProjectIssueSource[] }>, []>()
      .mockResolvedValueOnce({ issues: [issue] })
      .mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            nextActionDate: new Date('2026-12-25'),
            nextActionHour: null,
          },
        ],
      });
    const clearProjectField = jest.fn(async () => undefined);

    await expect(
      adapterWith(readIssues, clearProjectField).adapter.clearNextActionIfSet(
        issueUrl,
      ),
    ).rejects.toThrow(`next action fields remain set for issue ${issueUrl}`);
  });

  it('counts URL lookups without whole-project listings for each public method', async () => {
    const cases = [
      {
        name: 'clearNextActionIfSet',
        readIssues: jest
          .fn()
          .mockResolvedValueOnce({ issues: [issue] })
          .mockResolvedValueOnce({
            issues: [{ ...issue, nextActionDate: null, nextActionHour: null }],
          }),
        run: (adapter: GraphqlProjectInboundNextActionRepository) =>
          adapter.clearNextActionIfSet(issueUrl),
        expectedLookups: 2,
      },
      {
        name: 'findIssueUrlsWithNextActionSet',
        readIssues: jest.fn(async () => ({ issues: [issue] })),
        run: (adapter: GraphqlProjectInboundNextActionRepository) =>
          adapter.findIssueUrlsWithNextActionSet([issueUrl]),
        expectedLookups: 1,
      },
    ];
    for (const testCase of cases) {
      const getAllIssues = jest.fn(async () => ({ issues: [] }));
      const { adapter, getIssueByUrl } = adapterWith(
        testCase.readIssues,
        jest.fn(async () => undefined),
        getAllIssues,
      );
      await testCase.run(adapter);
      expect(getAllIssues).toHaveBeenCalledTimes(0);
      expect(getIssueByUrl).toHaveBeenCalledTimes(testCase.expectedLookups);
    }
  });
});
