import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { appendConsoleOwnerMove } from './consoleOwnerMoveStore';
import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';
import { createConsoleStatusChangeProcessor } from './consoleStatusChangeProcessor';

jest.mock('./consoleStatusChangeProcessor', () => ({
  createConsoleStatusChangeProcessor: jest.fn(() => ({ submit: jest.fn() })),
}));

const makeProject = (): Project => ({
  id: 'project-id',
  url: 'https://github.com/orgs/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'todo', name: 'Todo by human', color: 'GRAY', description: '' },
      { id: 'owner', name: 'Awaiting Owner', color: 'RED', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});
const makeIssue = (url: string, itemId: string, status: string): Issue => ({
  nameWithOwner: 'acme/repo',
  number: Number(url.split('/').pop()),
  title: 'Issue',
  state: 'OPEN',
  status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url,
  assignees: ['alice'],
  labels: [],
  org: 'acme',
  repo: 'repo',
  body: '',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  commentCount: 0,
  lastCommentId: null,
  lastCommentUpdatedAt: null,
  lastCommentBodies: [],
});

describe('console status wiring moved-item filter inputs (main contract)', () => {
  it.each([
    {
      source: 'todo-by-human',
      status: 'Todo by human',
      target: 'Awaiting Owner',
      destination: 'prs',
    },
    {
      source: 'prs',
      status: 'Awaiting Owner',
      target: 'Todo by human',
      destination: 'todo-by-human',
    },
  ] as const)(
    'drops a stale $source item moved while its read is in flight',
    async ({ source, status, target, destination }) => {
      await exerciseMove({
        source,
        status,
        target,
        destination,
        changeSnapshot: false,
      });
    },
  );

  it.each([
    {
      source: 'todo-by-human',
      status: 'Todo by human',
      target: 'Awaiting Owner',
      destination: 'prs',
    },
    {
      source: 'prs',
      status: 'Awaiting Owner',
      target: 'Todo by human',
      destination: 'todo-by-human',
    },
  ] as const)(
    'keeps a newer $destination snapshot when the move started after the read',
    async ({ source, status, target, destination }) => {
      await exerciseMove({
        source,
        status,
        target,
        destination,
        changeSnapshot: true,
      });
    },
  );
});

const exerciseMove = async (params: {
  source: 'prs' | 'todo-by-human';
  status: string;
  target: string;
  destination: 'prs' | 'todo-by-human';
  changeSnapshot: boolean;
}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'console-moved-inputs-'));
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const readStartedAt = Date.now();
  const project = makeProject();
  const issue = makeIssue(
    'https://github.com/acme/repo/issues/1',
    'item-1',
    params.status,
  );
  let cachedIssues = [issue];
  let lastFetchedAt = new Date(readStartedAt).toISOString();
  const cache = mock<ProjectIssuesCacheRepository>();
  cache.read.mockImplementation(async () => ({
    lastFetchedAt,
    lastFullFetchAt: new Date(readStartedAt).toISOString(),
    project,
    issues: cachedIssues,
    storyIssueUrlByOptionName: {},
    storyOptions: [],
    itemUpdatedAtByItemId: {},
  }));
  cache.readProject.mockResolvedValue(project);
  cache.removeIssueByItemId.mockResolvedValue(undefined);
  cache.patchIssueFields.mockResolvedValue(undefined);
  cache.replaceIssue.mockImplementation(async (_id, replacement) => {
    cachedIssues = [structuredClone(replacement)];
  });
  const repository = mock<IssueRepository>();
  repository.readCachedIssues.mockImplementation(() => cache.read(project.id));
  let completeRead!: (value: Issue) => void;
  const pendingRead = new Promise<Issue>((resolve) => {
    completeRead = resolve;
  });
  repository.getIssueByUrl.mockReturnValue(pendingRead);
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir);
  fs.writeFileSync(
    path.join(configDir, 'acme.config.yaml'),
    'manager: alice\n',
  );
  try {
    jest.mocked(createConsoleStatusChangeProcessor).mockClear();
    createConsoleStatusChangeWiring({
      dashboardProjectNames: ['acme'],
      consoleDataOutputDir: root,
      dashboardProjectConfigDirectory: configDir,
      resolveProject: async () => ({ project }),
      resolveIssueRepository: () => repository,
      projectIssuesCacheRepositoryResolver: () => cache,
    });
    const deps = jest.mocked(createConsoleStatusChangeProcessor).mock
      .calls[0]?.[0];
    if (deps === undefined)
      throw new Error('processor dependencies were not wired');
    const reading = deps.readIssue('acme', issue.url, jest.fn());
    await Promise.resolve();
    await Promise.resolve();
    const expectFunction: (constructor: FunctionConstructor) => () => void =
      expect.any.bind(expect);
    expect(repository.getIssueByUrl).toHaveBeenCalledWith(issue.url, {
      bypassCache: true,
      projectId: project.id,
      onRequest: expectFunction(Function),
    });
    clock.mockReturnValue(readStartedAt + 1_000);
    appendConsoleOwnerMove(root, 'acme', {
      projectItemId: issue.itemId,
      tabs: [params.changeSnapshot ? params.destination : params.source],
      movedAtMs: Date.now(),
    });
    completeRead(structuredClone(issue));
    const fetched = await reading;
    await deps.writeIssue('acme', issue.url, fetched);
    if (params.changeSnapshot) {
      cachedIssues = [{ ...issue, status: params.target }];
      lastFetchedAt = new Date(readStartedAt + 1_500).toISOString();
    }
    clock.mockReturnValue(readStartedAt + 2_000);
    expect(await deps.rewriteLists('acme')).toBe('wrote');
    const readItems = (tab: string): Array<{ itemId: string }> => {
      const parseList: (text: string) => { items: Array<{ itemId: string }> } =
        JSON.parse;
      const list = parseList(
        fs.readFileSync(path.join(root, 'acme', tab, 'list.json'), 'utf8'),
      );
      return list.items;
    };
    expect(readItems(params.source).map((item) => item.itemId)).toEqual([]);
    expect(readItems(params.destination).map((item) => item.itemId)).toEqual(
      params.changeSnapshot ? [issue.itemId] : [],
    );
  } finally {
    clock.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
};
