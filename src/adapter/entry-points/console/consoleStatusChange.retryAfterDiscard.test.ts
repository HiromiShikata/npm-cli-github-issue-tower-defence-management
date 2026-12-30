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
import { appendConsoleOwnerMove } from './consoleOwnerMoveStore';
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

const setup = async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'console-stale-rewrite-'));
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
  const oldChanged = makeIssue(changedUrl, 'item-1', 'Todo by human');
  const moved = makeIssue(movedUrl, 'item-2', 'Todo by human');
  const cache = new ProjectIssuesCacheRepository(
    new LocalStorageCacheRepository(new LocalStorageRepository(), cacheDir),
  );
  const base = Date.now();
  const t0 = base - 60_000;
  const t1 = base - 30_000;
  await cache.withLock(project.id, (session) =>
    session.write({
      lastFetchedAt: new Date(t0).toISOString(),
      lastFullFetchAt: new Date(t0).toISOString(),
      project,
      issues: [oldChanged, moved],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    }),
  );
  const issues = mock<IssueRepository>();
  issues.readCachedIssues.mockImplementation(() => cache.read(project.id));
  issues.getIssueByUrl.mockResolvedValue(
    makeIssue(changedUrl, 'item-1', 'Awaiting Owner'),
  );
  const projects = mock<ProjectRepository>();
  projects.getProject.mockResolvedValue(project);
  const makeWiring = (statusWatchFetch?: typeof fetch) =>
    createConsoleStatusChangeWiring({
      dashboardProjectNames: ['acme'],
      dashboardProjectUrls: { acme: project.url },
      dashboardProjectConfigDirectory: configDir,
      consoleDataOutputDir: dataDir,
      resolveProject: async () => ({ project }),
      resolveIssueRepository: () => issues,
      resolveProjectRepository: () => projects,
      resolveGithubToken: () => 'token',
      projectIssuesCacheRepositoryResolver: () => cache,
      statusWatchFetch,
    });
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return {
    dataDir,
    project,
    changedUrl,
    movedUrl,
    oldChanged,
    moved,
    cache,
    makeWiring,
    t0,
    t1,
    t2: Date.now(),
    cleanup,
  };
};

const readTab = (dataDir: string, tab: string): string =>
  fs.readFileSync(path.join(dataDir, 'acme', tab, 'list.json'), 'utf8');

test('retries a discarded list rewrite without another status change', async () => {
  jest.useFakeTimers();
  const state = await setup();
  try {
    state.project.url = 'https://github.com/orgs/acme/projects/1';
    await state.cache.withLock(state.project.id, async (session) => {
      const cached = await session.read();
      if (cached === null) throw new Error('Expected cached project');
      await session.write({ ...cached, project: state.project });
    });
    writeConsoleLists({
      consoleDataOutputDir: state.dataDir,
      pjcode: 'acme',
      assigneeLogin: 'alice',
      project: state.project,
      issues: [state.oldChanged, state.moved],
      generatedAt: new Date(state.t0).toISOString(),
    });
    // This scheduled snapshot was read before item B was moved.
    const scheduledIssues = [state.oldChanged, state.moved];
    appendConsoleOwnerMove(state.dataDir, 'acme', {
      projectItemId: 'item-2',
      tabs: ['todo-by-human'],
      movedAtMs: state.t1,
    });
    const changedAt = Date.now();
    expect(
      await state.makeWiring().processor.submit([state.changedUrl], 'api'),
    ).toBe(true);
    await jest.advanceTimersByTimeAsync(1);
    expect(
      writeConsoleLists({
        consoleDataOutputDir: state.dataDir,
        pjcode: 'acme',
        assigneeLogin: 'alice',
        project: state.project,
        issues: [
          state.oldChanged,
          makeIssue(state.movedUrl, 'item-2', 'Awaiting Owner'),
        ],
        generatedAt: new Date().toISOString(),
      }),
    ).toBe(true);
    const wrote = writeConsoleLists({
      consoleDataOutputDir: state.dataDir,
      pjcode: 'acme',
      assigneeLogin: 'alice',
      project: state.project,
      issues: scheduledIssues,
      generatedAt: new Date(state.t1).toISOString(),
    });
    expect(wrote).toBe(false);
    expect(readTab(state.dataDir, 'prs')).not.toContain(state.changedUrl);
    await jest.advanceTimersByTimeAsync(4999);
    expect(readTab(state.dataDir, 'prs')).toContain(state.changedUrl);
    expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
      state.changedUrl,
    );
    expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
      state.movedUrl,
    );
    expect(Date.now() - changedAt).toBeLessThanOrEqual(5000);
  } finally {
    state.cleanup();
    jest.useRealTimers();
  }
});
