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
    issues,
    makeWiring,
    t0,
    t1,
    t2: Date.now(),
    cleanup,
  };
};

const readTab = (dataDir: string, tab: string): string =>
  fs.readFileSync(path.join(dataDir, 'acme', tab, 'list.json'), 'utf8');

describe('console status change stale scheduled writes', () => {
  it.each([
    ['a failed item read', true],
    ['a confirmed item absence', false],
  ])(
    'handles %s without confusing failure and absence',
    async (_name, failed) => {
      const state = await setup();
      try {
        const awaiting = makeIssue(
          state.changedUrl,
          'item-1',
          'Awaiting Owner',
        );
        await state.cache.replaceIssue(state.project.id, awaiting);
        writeConsoleLists({
          consoleDataOutputDir: state.dataDir,
          pjcode: 'acme',
          assigneeLogin: 'alice',
          project: state.project,
          issues: [awaiting, state.moved],
          generatedAt: new Date(state.t0).toISOString(),
        });
        if (failed)
          state.issues.getIssueByUrl.mockRejectedValue(
            new Error('item read failed'),
          );
        else state.issues.getIssueByUrl.mockResolvedValue(null);
        const result = await state
          .makeWiring()
          .processor.submit([state.changedUrl], 'api');
        const cached = await state.cache.read(state.project.id);
        expect(result).toBe(!failed);
        expect(
          cached?.issues.some((item) => item.url === state.changedUrl),
        ).toBe(failed);
        expect(readTab(state.dataDir, 'prs').includes(state.changedUrl)).toBe(
          failed,
        );
      } finally {
        state.cleanup();
      }
    },
  );

  it('keeps the processor status change after a scheduled old list write', async () => {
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
      await state.makeWiring().processor.submit([state.changedUrl], 'api');
      writeConsoleLists({
        consoleDataOutputDir: state.dataDir,
        pjcode: 'acme',
        assigneeLogin: 'alice',
        project: state.project,
        issues: [state.oldChanged, state.moved],
        generatedAt: new Date(state.t1).toISOString(),
      });
      expect(readTab(state.dataDir, 'prs')).toContain(state.changedUrl);
      expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
        state.changedUrl,
      );
    } finally {
      state.cleanup();
    }
  });

  it('keeps the processor status change when the scheduled old list write ran first', async () => {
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
      writeConsoleLists({
        consoleDataOutputDir: state.dataDir,
        pjcode: 'acme',
        assigneeLogin: 'alice',
        project: state.project,
        issues: [state.oldChanged, state.moved],
        generatedAt: new Date(state.t1).toISOString(),
      });
      await state.makeWiring().processor.submit([state.changedUrl], 'api');
      expect(readTab(state.dataDir, 'prs')).toContain(state.changedUrl);
      expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
        state.changedUrl,
      );
    } finally {
      state.cleanup();
    }
  });

  it('does not restore an owner-moved item while rewriting the changed item', async () => {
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
      appendConsoleOwnerMove(state.dataDir, 'acme', {
        projectItemId: 'item-2',
        tabs: ['todo-by-human'],
        movedAtMs: state.t1,
      });
      await state.makeWiring().processor.submit([state.changedUrl], 'api');
      expect(readTab(state.dataDir, 'prs')).toContain(state.changedUrl);
      expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
        state.changedUrl,
      );
      expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
        state.movedUrl,
      );
      expect(readTab(state.dataDir, 'prs')).not.toContain(state.movedUrl);
    } finally {
      state.cleanup();
    }
  });

  it.each([
    ['restores an item read after the owner moved it', true],
    ['does not restore an item read before the owner moved it', false],
  ])('%s', async (_name, readAfterMove) => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_060_000);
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
      let releaseRead: (value: Issue) => void = () => undefined;
      let signalRead: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        signalRead = resolve;
      });
      const pending = new Promise<Issue>((resolve) => {
        releaseRead = resolve;
      });
      state.issues.getIssueByUrl.mockImplementation(async () => {
        signalRead();
        return pending;
      });
      const recordMove = () =>
        appendConsoleOwnerMove(state.dataDir, 'acme', {
          projectItemId: 'item-1',
          tabs: ['prs'],
          movedAtMs: state.t1,
        });
      if (readAfterMove) recordMove();
      clock.mockReturnValue(
        readAfterMove ? state.t1 + 1_000 : state.t1 - 1_000,
      );
      const submission = state
        .makeWiring()
        .processor.submit([state.changedUrl], 'watch');
      await started;
      if (!readAfterMove) recordMove();
      clock.mockReturnValue(state.t1 + 2_000);
      releaseRead(makeIssue(state.changedUrl, 'item-1', 'Awaiting Owner'));
      await submission;
      expect(readTab(state.dataDir, 'prs').includes(state.changedUrl)).toBe(
        readAfterMove,
      );
    } finally {
      clock.mockRestore();
      state.cleanup();
    }
  });

  it('keeps the watch status change after a scheduled old list write', async () => {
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
      const statusWatchFetch = jest.fn(
        async (input: string | URL | Request) => {
          const url = input instanceof Request ? input.url : input.toString();
          if (url.includes('/fields?'))
            return new Response(
              JSON.stringify([
                { id: 12, node_id: 'status-field', name: 'Status' },
              ]),
            );
          return new Response(
            JSON.stringify([
              {
                node_id: 'item-1',
                content: { html_url: state.changedUrl, node_id: 'issue-1' },
                fields: [
                  {
                    id: 12,
                    name: 'Status',
                    value: { name: { raw: 'Awaiting Owner' } },
                  },
                ],
              },
              {
                node_id: 'item-2',
                content: { html_url: state.movedUrl, node_id: 'issue-2' },
                fields: [
                  {
                    id: 12,
                    name: 'Status',
                    value: { name: { raw: 'Todo by human' } },
                  },
                ],
              },
            ]),
          );
        },
      );
      await state.makeWiring(statusWatchFetch).watch.tick();
      writeConsoleLists({
        consoleDataOutputDir: state.dataDir,
        pjcode: 'acme',
        assigneeLogin: 'alice',
        project: state.project,
        issues: [state.oldChanged, state.moved],
        generatedAt: new Date(state.t1).toISOString(),
      });
      expect(readTab(state.dataDir, 'prs')).toContain(state.changedUrl);
      expect(readTab(state.dataDir, 'todo-by-human')).not.toContain(
        state.changedUrl,
      );
    } finally {
      state.cleanup();
    }
  });
});
