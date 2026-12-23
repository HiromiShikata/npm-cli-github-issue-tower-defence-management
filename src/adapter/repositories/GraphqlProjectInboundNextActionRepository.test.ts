import type { GraphqlProjectRepositories } from './GraphqlProjectInboundIssueStatusRepository';
import { GraphqlProjectInboundNextActionRepository } from './GraphqlProjectInboundNextActionRepository';

const projectUrl = 'https://github.com/orgs/example/projects/1';
const issueUrl = 'https://github.com/o/r/issues/12';
const project = {
  status: { statuses: [] },
  nextActionDate: { fieldId: 'date-field' },
  nextActionHour: { fieldId: 'hour-field' },
};
const issue = {
  id: 'item-12',
  url: issueUrl,
  status: null,
  isClosed: false,
  nextActionDate: new Date('2026-12-25'),
  nextActionHour: 9,
};

const adapterWith = (readIssues: jest.Mock, clearProjectField: jest.Mock) =>
  new GraphqlProjectInboundNextActionRepository({
    projectUrl,
    githubRepositories: (): GraphqlProjectRepositories => ({
      projectRepository: {
        findProjectIdByUrl: jest.fn(async () => 'project-1'),
        getProject: jest.fn(async () => project),
      },
      issueRepository: {
        getAllIssues: readIssues,
        updateStatus: jest.fn(async () => undefined),
        clearProjectField,
      },
    }),
  });

describe('GraphqlProjectInboundNextActionRepository', () => {
  it('returns waiting issue URLs in input order and skips issues outside the project', async () => {
    const firstUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const secondUrl = 'https://github.com/example-org/example-tasks/issues/2';
    const thirdUrl = 'https://github.com/example-org/example-tasks/issues/3';
    const readIssues = jest.fn(async () => ({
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
      adapterWith(readIssues, jest.fn()).findIssueUrlsWithNextActionSet([
        thirdUrl,
        secondUrl,
        firstUrl,
        'https://github.com/example-org/example-tasks/issues/99',
      ]),
    ).resolves.toEqual([thirdUrl, firstUrl]);
    expect(readIssues).toHaveBeenCalledTimes(1);
  });

  it('returns an empty list without loading the project for empty input', async () => {
    const readIssues = jest.fn(async () => ({ issues: [] }));

    await expect(
      adapterWith(readIssues, jest.fn()).findIssueUrlsWithNextActionSet([]),
    ).resolves.toEqual([]);
    expect(readIssues).not.toHaveBeenCalled();
  });

  it('clears both set Next Action fields and returns true after read-back', async () => {
    const readIssues = jest
      .fn()
      .mockResolvedValueOnce({ issues: [issue] })
      .mockResolvedValueOnce({
        issues: [{ ...issue, nextActionDate: null, nextActionHour: null }],
      });
    const clearProjectField = jest.fn(async () => undefined);

    await expect(
      adapterWith(readIssues, clearProjectField).clearNextActionIfSet(issueUrl),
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
    const readIssues = jest.fn(async () => ({
      issues: [{ ...issue, nextActionDate: null, nextActionHour: null }],
    }));
    const clearProjectField = jest.fn(async () => undefined);

    await expect(
      adapterWith(readIssues, clearProjectField).clearNextActionIfSet(issueUrl),
    ).resolves.toBe(false);
    expect(clearProjectField).not.toHaveBeenCalled();
  });

  it('throws when read-back still shows a Next Action value', async () => {
    const readIssues = jest
      .fn()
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
      adapterWith(readIssues, clearProjectField).clearNextActionIfSet(issueUrl),
    ).rejects.toThrow();
  });
});
