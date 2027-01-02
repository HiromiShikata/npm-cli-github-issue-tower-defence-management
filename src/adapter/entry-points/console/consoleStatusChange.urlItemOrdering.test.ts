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

const OLD_STATUS = 'Awaiting Owner';
const NEW_STATUS = 'Awaiting Workspace';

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
      { id: 'owner', name: OLD_STATUS, color: 'RED', description: '' },
      { id: 'workspace', name: NEW_STATUS, color: 'BLUE', description: '' },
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

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const settle = async (reached: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !reached(); i++) {
    await new Promise<void>((done) => setTimeout(done, 0));
  }
  expect(reached()).toBe(true);
};

const setup = async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-url-item-ordering-'),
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
  const moved = makeIssue(
    'https://github.com/acme/repo/issues/2',
    'item-2',
    'Todo by human',
  );
  const cache = new ProjectIssuesCacheRepository(
    new LocalStorageCacheRepository(new LocalStorageRepository(), cacheDir),
  );
  const t0 = Date.now() - 60_000;
  await cache.withLock(project.id, (session) =>
    session.write({
      lastFetchedAt: new Date(t0).toISOString(),
      lastFullFetchAt: new Date(t0).toISOString(),
      project,
      issues: [makeIssue(changedUrl, 'item-1', OLD_STATUS), moved],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    }),
  );
  const urlReads: Deferred<Issue | null>[] = [];
  const itemReads: Deferred<ItemOutcome[]>[] = [];
  const issues = mock<ItemReadingRepository>();
  issues.readCachedIssues.mockImplementation(() => cache.read(project.id));
  issues.getIssueByUrl.mockImplementation(() => {
    const read = deferred<Issue | null>();
    urlReads.push(read);
    return read.promise;
  });
  issues.readProjectItemOutcomesByIds.mockImplementation(
    (_projectId, _itemIds, onRequest) => {
      onRequest();
      const read = deferred<ItemOutcome[]>();
      itemReads.push(read);
      return read.promise;
    },
  );
  const projects = mock<ProjectRepository>();
  projects.getProject.mockResolvedValue(project);
  const wiring = createConsoleStatusChangeWiring({
    dashboardProjectNames: ['acme'],
    dashboardProjectUrls: { acme: project.url },
    dashboardProjectConfigDirectory: configDir,
    consoleDataOutputDir: dataDir,
    resolveProject: async () => ({ project }),
    resolveIssueRepository: () => issues,
    resolveIssueRepositoryForProjectUrl: () => issues,
    resolveProjectRepository: () => projects,
    resolveGithubToken: () => 'token',
    projectIssuesCacheRepositoryResolver: () => cache,
    log: () => undefined,
  });
  return {
    wiring,
    cache,
    project,
    changedUrl,
    urlReads,
    itemReads,
    dataDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
};

type State = Awaited<ReturnType<typeof setup>>;

const submitUrlForm = (state: State): Promise<boolean> =>
  state.wiring.processor.submit([state.changedUrl], 'api');

const submitItemForm = (state: State): Promise<boolean> =>
  state.wiring.processor.submitItems(
    { projectId: state.project.id, itemIds: ['item-1'] },
    'api',
  );

const cachedStatus = async (state: State): Promise<string | null | undefined> =>
  (await state.cache.read(state.project.id))?.issues.find(
    (item) => item.url === state.changedUrl,
  )?.status;

type ListItemShape = { url: string; status?: string | null };
type ListFileShape = {
  items?: ListItemShape[];
  stories?: Array<{ items: ListItemShape[] }>;
};

const isListItemShape = (value: unknown): value is ListItemShape =>
  typeof value === 'object' &&
  value !== null &&
  'url' in value &&
  typeof value.url === 'string' &&
  (!('status' in value) ||
    value.status === undefined ||
    value.status === null ||
    typeof value.status === 'string');

const isListStory = (value: unknown): value is { items: ListItemShape[] } =>
  typeof value === 'object' &&
  value !== null &&
  'items' in value &&
  Array.isArray(value.items) &&
  value.items.every(isListItemShape);

const isListFileShape = (value: unknown): value is ListFileShape =>
  typeof value === 'object' &&
  value !== null &&
  (!('items' in value) ||
    (Array.isArray(value.items) && value.items.every(isListItemShape))) &&
  (!('stories' in value) ||
    (Array.isArray(value.stories) && value.stories.every(isListStory)));

const parseListFile = (text: string): ListFileShape => {
  const raw: unknown = JSON.parse(text);
  if (!isListFileShape(raw)) {
    throw new Error('list file does not have the expected shape');
  }
  return raw;
};

const itemsOfListFile = (file: ListFileShape): ListItemShape[] => [
  ...(file.items ?? []),
  ...(file.stories ?? []).flatMap((story) => story.items),
];

const listStatuses = (state: State): string[] =>
  fs.readdirSync(path.join(state.dataDir, 'acme')).flatMap((tab) => {
    const listPath = path.join(state.dataDir, 'acme', tab, 'list.json');
    if (!fs.existsSync(listPath)) return [];
    return itemsOfListFile(parseListFile(fs.readFileSync(listPath, 'utf8')))
      .filter((item) => item.url === state.changedUrl)
      .map((item) => item.status ?? 'missing status');
  });

describe('console url and item status writes keep the newer read', () => {
  it('keeps the newer status when a URL read started first resolves last with the older status', async () => {
    const state = await setup();
    try {
      const urlSubmit = submitUrlForm(state);
      await settle(() => state.urlReads.length === 1);
      const itemSubmit = submitItemForm(state);
      await settle(() => state.itemReads.length === 1);
      state.itemReads[0]?.resolve([
        {
          itemId: 'item-1',
          outcome: 'issue',
          issue: makeIssue(state.changedUrl, 'item-1', NEW_STATUS),
        },
      ]);
      await expect(itemSubmit).resolves.toBe(true);
      state.urlReads[0]?.resolve(
        makeIssue(state.changedUrl, 'item-1', OLD_STATUS),
      );
      await expect(urlSubmit).resolves.toBe(true);
      expect(await cachedStatus(state)).toBe(NEW_STATUS);
      expect(new Set(listStatuses(state))).toEqual(new Set([NEW_STATUS]));
    } finally {
      state.cleanup();
    }
  });

  it('keeps the newer status when an item read started first resolves last with the older status', async () => {
    const state = await setup();
    try {
      const itemSubmit = submitItemForm(state);
      await settle(() => state.itemReads.length === 1);
      const urlSubmit = submitUrlForm(state);
      await settle(() => state.urlReads.length === 1);
      state.urlReads[0]?.resolve(
        makeIssue(state.changedUrl, 'item-1', NEW_STATUS),
      );
      await expect(urlSubmit).resolves.toBe(true);
      state.itemReads[0]?.resolve([
        {
          itemId: 'item-1',
          outcome: 'issue',
          issue: makeIssue(state.changedUrl, 'item-1', OLD_STATUS),
        },
      ]);
      await expect(itemSubmit).resolves.toBe(true);
      expect(await cachedStatus(state)).toBe(NEW_STATUS);
      expect(new Set(listStatuses(state))).toEqual(new Set([NEW_STATUS]));
    } finally {
      state.cleanup();
    }
  });
});
