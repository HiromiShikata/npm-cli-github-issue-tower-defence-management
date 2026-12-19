import fs from 'fs';
import os from 'os';
import path from 'path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { createConsoleListsRebuilder } from './consoleOperationApi';

const project: Project = {
  id: 'project-id',
  url: 'https://github.com/orgs/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      {
        id: 'awaiting-workspace',
        name: 'Awaiting Workspace',
        color: 'BLUE',
        description: '',
      },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
  story: null,
};

const issue: Issue = {
  nameWithOwner: 'acme/portal',
  number: 1,
  title: 'Task',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/acme/portal/issues/1',
  assignees: ['alice'],
  labels: [],
  org: 'acme',
  repo: 'portal',
  body: 'Task body',
  itemId: 'item-id',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  author: 'alice',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
};

describe('console operation API comment warming', () => {
  let dataDir: string;
  let configDir: string;
  let issueRepository: MockProxy<IssueRepository>;
  let projectRepository: MockProxy<ProjectRepository>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-operation-data-'));
    configDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-operation-config-'),
    );
    fs.writeFileSync(
      path.join(configDir, 'acme.config.yaml'),
      'manager: alice\n',
    );
    issueRepository = mock<IssueRepository>();
    projectRepository = mock<ProjectRepository>();
    issueRepository.readCachedIssues.mockResolvedValue(null);
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-11-30T00:00:00.000Z',
    );
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [issue],
      project,
      cacheUsed: false,
    });
    issueRepository.readCachedIssueOrPullRequestComments = jest
      .fn()
      .mockResolvedValue(undefined);
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
      {
        id: 1,
        author: 'alice',
        body: 'first comment',
        createdAt: new Date('2026-11-30T01:00:00.000Z'),
      },
      {
        id: 2,
        author: 'bob',
        body: 'second comment',
        createdAt: new Date('2026-11-30T02:00:00.000Z'),
      },
    ]);
    projectRepository.getProject.mockResolvedValue(project);
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('writes fetched comments as complete when the cached comments are absent', async () => {
    await createConsoleListsRebuilder({
      consoleDataOutputDir: dataDir,
      consoleProjectConfigDirectory: configDir,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry: null,
    })('acme', project, { refreshIssues: true });

    const sync: unknown = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'acme', 'sync.json'), 'utf8'),
    );
    expect(sync).toMatchObject({
      details: [
        {
          url: issue.url,
          comments: [
            expect.objectContaining({ id: 1, body: 'first comment' }),
            expect.objectContaining({ id: 2, body: 'second comment' }),
          ],
          commentsComplete: true,
        },
      ],
    });
    expect(issueRepository.getIssueOrPullRequestComments).toHaveBeenCalledWith(
      issue.url,
      { issueUpdatedAt: undefined },
    );
  });
});
