import { spawn } from 'node:child_process';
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
import * as listsWriter from '../handlers/consoleListsWriter';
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
  const state = await setup();
  const lockPath = path.join(
    state.dataDir,
    'acme',
    '.console-list-write.lock',
  );
  try {
    writeConsoleLists({
      consoleDataOutputDir: state.dataDir,
      pjcode: 'acme',
      assigneeLogin: 'alice',
      project: state.project,
      issues: [state.oldChanged, state.moved],
      generatedAt: new Date(state.t0).toISOString(),
    });
    const writer = jest.spyOn(listsWriter, 'writeConsoleLists');
    fs.writeFileSync(lockPath, 'held');
    const started = Date.now();
    const submission = state
      .makeWiring()
      .processor.submit([state.changedUrl], 'api');
    const child = spawn(
      process.execPath,
      [
        '-e',
        'setTimeout(() => require("fs").rmSync(process.argv[1], { force: true }), 4200)',
        lockPath,
      ],
      { stdio: 'ignore' },
    );
    child.unref();
    await submission;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, 4200 - (Date.now() - started))),
    );
    expect(
      writer.mock.results.filter((result) => result.value === false),
    ).toHaveLength(1);
    while (
      !readTab(state.dataDir, 'prs').includes(state.changedUrl) &&
      Date.now() - started < 5000
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(Date.now() - started).toBeLessThanOrEqual(5000);
    expect(readTab(state.dataDir, 'prs')).toContain(state.changedUrl);
    expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
      state.changedUrl,
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(
      writer.mock.results.filter((result) => result.value === true),
    ).toHaveLength(1);
    expect(
      writer.mock.results.map((result) => {
        const value: unknown = result.value;
        return value;
      }),
    ).toEqual([false, true]);
  } finally {
    fs.rmSync(lockPath, { force: true });
    jest.restoreAllMocks();
    state.cleanup();
  }
}, 30000);

test('one successful status change writes the lists once', async () => {
  const state = await setup();
  try {
    writeConsoleLists({
      consoleDataOutputDir: state.dataDir,
      pjcode: 'acme',
      assigneeLogin: 'alice',
      project: state.project,
      issues: [state.oldChanged, state.moved],
      generatedAt: new Date(state.t0).toISOString(),
    });
    const writer = jest.spyOn(listsWriter, 'writeConsoleLists');
    const started = Date.now();
    await state.makeWiring().processor.submit([state.changedUrl], 'api');
    while (
      !readTab(state.dataDir, 'prs').includes(state.changedUrl) &&
      Date.now() - started < 5000
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(readTab(state.dataDir, 'prs')).toContain(state.changedUrl);
    expect(Date.now() - started).toBeLessThanOrEqual(5000);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(
      writer.mock.results.filter((result) => result.value === true),
    ).toHaveLength(1);
  } finally {
    jest.restoreAllMocks();
    state.cleanup();
  }
}, 30000);
