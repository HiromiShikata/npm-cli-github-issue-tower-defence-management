import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';
import { writeConsoleLists } from '../handlers/consoleListsWriter';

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

type ItemOutcome = { itemId: string; outcome: 'issue'; issue: Issue };
type ItemReadingRepository = IssueRepository & {
  readProjectItemOutcomesByIds: (
    projectId: string,
    itemIds: string[],
    onRequest: () => void,
  ) => Promise<ItemOutcome[]>;
};

const tabOfStatus: Record<string, string> = {
  'Todo by human': 'todo-by-human',
  'Awaiting Owner': 'prs',
};
const listTabs = ['prs', 'todo-by-human'] as const;

const statusChangeCases: Array<{
  name: string;
  from: string;
  to: string;
  countsAfter: Record<string, number>;
}> = [
  {
    name: 'Todo by human to Awaiting Owner',
    from: 'Todo by human',
    to: 'Awaiting Owner',
    countsAfter: { prs: 1, 'todo-by-human': 1 },
  },
  {
    name: 'Awaiting Owner to Todo by human',
    from: 'Awaiting Owner',
    to: 'Todo by human',
    countsAfter: { prs: 0, 'todo-by-human': 2 },
  },
];

const setup = async (from: string, to: string) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-itemids-overlap-'),
  );
  const dataDir = path.join(root, 'data');
  const cacheDir = path.join(root, 'cache');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, 'acme.config.yaml'),
    'manager: alice\n',
  );
  const project = makeProject();
  const changedUrl = 'https://github.com/acme/repo/issues/1';
  const movedUrl = 'https://github.com/acme/repo/issues/2';
  const changedBefore = makeIssue(changedUrl, 'item-1', from);
  const moved = makeIssue(movedUrl, 'item-2', 'Todo by human');
  const cache = new ProjectIssuesCacheRepository(
    new LocalStorageCacheRepository(new LocalStorageRepository(), cacheDir),
  );
  const t0 = Date.now() - 60_000;
  await cache.withLock(project.id, (session) =>
    session.write({
      lastFetchedAt: new Date(t0).toISOString(),
      lastFullFetchAt: new Date(t0).toISOString(),
      project,
      issues: [changedBefore, moved],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    }),
  );
  const issues = mock<ItemReadingRepository>();
  issues.readCachedIssues.mockImplementation(() => cache.read(project.id));
  issues.readProjectItemOutcomesByIds.mockImplementation(
    async (_projectId, _itemIds, onRequest) => {
      onRequest();
      return [
        {
          itemId: 'item-1',
          outcome: 'issue',
          issue: makeIssue(changedUrl, 'item-1', to),
        },
      ];
    },
  );
  const projects = mock<ProjectRepository>();
  projects.getProject.mockResolvedValue(project);
  const makeWiring = (
    projectIssuesCache: ProjectIssuesCacheRepository = cache,
  ) =>
    createConsoleStatusChangeWiring({
      dashboardProjectNames: ['acme'],
      dashboardProjectUrls: { acme: project.url },
      dashboardProjectConfigDirectory: configDir,
      consoleDataOutputDir: dataDir,
      resolveProject: async () => ({ project }),
      resolveIssueRepository: () => issues,
      resolveIssueRepositoryForProjectUrl: () => issues,
      resolveProjectRepository: () => projects,
      resolveGithubToken: () => 'token',
      projectIssuesCacheRepositoryResolver: () => projectIssuesCache,
    });
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return {
    dataDir,
    cacheDir,
    project,
    changedUrl,
    changedBefore,
    moved,
    cache,
    makeWiring,
    t0,
    cleanup,
  };
};

type ItemsState = Awaited<ReturnType<typeof setup>>;

const submitItemStatusChange = async (
  state: ItemsState,
  wiring = state.makeWiring(),
): Promise<void> => {
  const accepted = await wiring.processor.submitItems(
    { projectId: state.project.id, itemIds: ['item-1'] },
    'api',
  );
  expect(accepted).toBe(true);
};

const isUrlListFile = (
  value: unknown,
): value is { items: Array<{ url: string }> } =>
  typeof value === 'object' &&
  value !== null &&
  'items' in value &&
  Array.isArray(value.items) &&
  value.items.every(
    (item: unknown) =>
      typeof item === 'object' &&
      item !== null &&
      'url' in item &&
      typeof item.url === 'string',
  );

const listUrls = (dataDir: string, tab: string): string[] => {
  const raw: unknown = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'acme', tab, 'list.json'), 'utf8'),
  );
  if (!isUrlListFile(raw)) {
    throw new Error('list.json does not have the expected items');
  }
  return raw.items.map((item) => item.url);
};

const expectListsShow = (
  dataDir: string,
  changedUrl: string,
  to: string,
  countsAfter: Record<string, number>,
): void => {
  for (const tab of listTabs) {
    const urls = listUrls(dataDir, tab);
    expect({
      tab,
      count: urls.length,
      hasChanged: urls.includes(changedUrl),
    }).toEqual({
      tab,
      count: countsAfter[tab],
      hasChanged: tab === tabOfStatus[to],
    });
  }
};

describe('console itemIds status change survives overlapping sync and restart', () => {
  it.each(statusChangeCases)(
    'keeps the new status when a sync read started before the change is written after it: $name',
    async (testCase) => {
      const state = await setup(testCase.from, testCase.to);
      try {
        writeConsoleLists({
          consoleDataOutputDir: state.dataDir,
          pjcode: 'acme',
          assigneeLogin: 'alice',
          project: state.project,
          issues: [state.changedBefore, state.moved],
          generatedAt: new Date(state.t0).toISOString(),
        });
        const pendingBeforeFetch = await state.cache.withLock(
          state.project.id,
          (session) => session.readPendingFileNames(),
        );
        await submitItemStatusChange(state);
        await state.cache.recordSyncedChanges(
          state.project.id,
          pendingBeforeFetch,
          {
            issues: [state.changedBefore],
            project: null,
            lastFetchedAt: null,
            itemUpdatedAtByItemId: {},
          },
        );
        writeConsoleLists({
          consoleDataOutputDir: state.dataDir,
          pjcode: 'acme',
          assigneeLogin: 'alice',
          project: state.project,
          issues: [state.changedBefore, state.moved],
          generatedAt: new Date(state.t0).toISOString(),
        });
        const cached = await state.cache.read(state.project.id);
        expect(
          cached?.issues.find((item) => item.url === state.changedUrl)?.status,
        ).toBe(testCase.to);
        expectListsShow(
          state.dataDir,
          state.changedUrl,
          testCase.to,
          testCase.countsAfter,
        );
      } finally {
        state.cleanup();
      }
    },
  );

  it.each(statusChangeCases)(
    'keeps the new status after a restart over the same data directory: $name',
    async (testCase) => {
      const state = await setup(testCase.from, testCase.to);
      try {
        await submitItemStatusChange(state);
        const restartedCache = new ProjectIssuesCacheRepository(
          new LocalStorageCacheRepository(
            new LocalStorageRepository(),
            state.cacheDir,
          ),
        );
        const restartedCached = await restartedCache.read(state.project.id);
        expect(
          restartedCached?.issues.find((item) => item.url === state.changedUrl)
            ?.status,
        ).toBe(testCase.to);
        writeConsoleLists({
          consoleDataOutputDir: state.dataDir,
          pjcode: 'acme',
          assigneeLogin: 'alice',
          project: state.project,
          issues: restartedCached?.issues ?? [],
          generatedAt: new Date().toISOString(),
        });
        expectListsShow(
          state.dataDir,
          state.changedUrl,
          testCase.to,
          testCase.countsAfter,
        );
      } finally {
        state.cleanup();
      }
    },
  );

  it.each(statusChangeCases)(
    'updates the cache entry and the list file to the same new status in one update: $name',
    async (testCase) => {
      const state = await setup(testCase.from, testCase.to);
      try {
        await submitItemStatusChange(state);
        const cached = await state.cache.read(state.project.id);
        const withNewStatus =
          cached?.issues.filter((item) => item.status === testCase.to) ?? [];
        expect(withNewStatus.map((item) => item.url)).toContain(
          state.changedUrl,
        );
        expect(withNewStatus).toHaveLength(
          testCase.countsAfter[tabOfStatus[testCase.to]],
        );
        expectListsShow(
          state.dataDir,
          state.changedUrl,
          testCase.to,
          testCase.countsAfter,
        );
      } finally {
        state.cleanup();
      }
    },
  );
});
