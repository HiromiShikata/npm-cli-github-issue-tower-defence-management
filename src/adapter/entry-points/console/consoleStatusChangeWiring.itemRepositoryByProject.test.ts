import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';

const project: Project = {
  id: 'project-id',
  url: 'https://github.com/orgs/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'todo', name: 'Todo by human', color: 'GRAY', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

type ItemReadingRepository = IssueRepository & {
  readProjectItemOutcomesByIds: (
    projectId: string,
    itemIds: string[],
    onRequest: () => void,
  ) => Promise<[]>;
};

const waitForCall = async (count: () => number): Promise<void> => {
  for (let attempt = 0; attempt < 100 && count() === 0; attempt += 1)
    await new Promise<void>((resolve) => setImmediate(resolve));
};

test('reads the item ids from the repository resolved by the configured project url, never from an owner-named issue url', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'item-read-token-'));
  const items = mock<ItemReadingRepository>();
  items.readProjectItemOutcomesByIds.mockResolvedValue([]);
  const resolvedProjectUrls: string[] = [];
  const issueUrlsResolved: string[] = [];
  try {
    const wiring = createConsoleStatusChangeWiring({
      dashboardProjectNames: ['acme'],
      dashboardProjectUrls: { acme: project.url },
      consoleDataOutputDir: dataDir,
      resolveProject: async () => ({ project }),
      resolveIssueRepository: (url) => {
        issueUrlsResolved.push(url);
        return items;
      },
      resolveIssueRepositoryForProjectUrl: (projectUrl) => {
        resolvedProjectUrls.push(projectUrl);
        return items;
      },
      resolveGithubToken: () => 'token',
    });

    const accepted = await wiring.processor.submitItems(
      { projectId: project.id, itemIds: ['item-1'] },
      'api',
    );

    expect(accepted).toBe(true);
    await waitForCall(
      () => items.readProjectItemOutcomesByIds.mock.calls.length,
    );
    expect(resolvedProjectUrls).toEqual([project.url]);
    expect(
      issueUrlsResolved.filter((url) => url.includes('/issues/0')),
    ).toEqual([]);
    expect(items.readProjectItemOutcomesByIds).toHaveBeenCalledWith(
      project.id,
      ['item-1'],
      expect.any(Function),
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('logs that the item repository cannot read items when the resolver gives no item reader', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'item-read-missing-'));
  const log = jest.fn();
  try {
    const wiring = createConsoleStatusChangeWiring({
      dashboardProjectNames: ['acme'],
      dashboardProjectUrls: { acme: project.url },
      consoleDataOutputDir: dataDir,
      resolveProject: async () => ({ project }),
      resolveIssueRepository: () => mock<IssueRepository>(),
      resolveGithubToken: () => 'token',
      log,
    });

    await wiring.processor.submitItems(
      { projectId: project.id, itemIds: ['item-1'] },
      'api',
    );

    await waitForCall(
      () =>
        log.mock.calls.filter(([message]: [string]) =>
          message.includes('issue repository cannot read items of acme'),
        ).length,
    );
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('issue repository cannot read items of acme'),
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
