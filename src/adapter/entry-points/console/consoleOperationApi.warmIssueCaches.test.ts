import { mock, type MockProxy } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  type ConsoleProjectResolver,
  warmConsoleIssueCaches,
} from './consoleOperationApi';

const projectFixture = (id: string): Project => ({
  id,
  url: 'https://github.com/orgs/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  story: null,
});

describe('warming the console issue caches at server start', () => {
  let issueRepository: MockProxy<IssueRepository>;

  beforeEach(() => {
    issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [],
      project: projectFixture('id-acme'),
      cacheUsed: true,
    });
  });

  it('reads every resolved project once without forcing a refresh and skips unresolved ones', async () => {
    const resolveProject: ConsoleProjectResolver = async (pjcode) =>
      pjcode === 'gone'
        ? null
        : { pjcode, project: projectFixture(`id-${pjcode}`) };

    await warmConsoleIssueCaches(['acme', 'gone', 'beta'], {
      resolveProject,
      resolveIssueRepository: () => issueRepository,
    });

    expect(issueRepository.getAllIssues.mock.calls).toEqual([
      ['id-acme'],
      ['id-beta'],
    ]);
  });

  it('still warms the other projects and reports the failed read', async () => {
    issueRepository.getAllIssues.mockImplementation(async (projectId) => {
      if (projectId === 'id-acme') {
        throw new Error('GitHub read failed');
      }
      return {
        issues: [],
        project: projectFixture(projectId),
        cacheUsed: true,
      };
    });
    const resolveProject: ConsoleProjectResolver = async (pjcode) => ({
      pjcode,
      project: projectFixture(`id-${pjcode}`),
    });

    await expect(
      warmConsoleIssueCaches(['acme', 'beta'], {
        resolveProject,
        resolveIssueRepository: () => issueRepository,
      }),
    ).rejects.toThrow('GitHub read failed');

    expect(issueRepository.getAllIssues).toHaveBeenCalledWith('id-beta');
  });
});
