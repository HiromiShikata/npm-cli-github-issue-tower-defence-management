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

const makeProject = (): Project => ({ id: 'project-id', url: 'https://github.com/acme/projects/1', databaseId: 1, name: 'Acme', status: { name: 'Status', fieldId: 'status-field', statuses: [{ id: 'todo', name: 'Todo by human', color: 'GRAY', description: '' }, { id: 'owner', name: 'Awaiting Owner', color: 'RED', description: '' }] }, nextActionDate: null, nextActionHour: null, story: null, remainingEstimationMinutes: null, dependedIssueUrlSeparatedByComma: null, completionDate50PercentConfidence: null, agent: null });
const makeIssue = (url: string, itemId: string, status: string): Issue => ({ nameWithOwner: 'acme/repo', number: Number(url.split('/').pop()), title: 'Issue', state: 'OPEN', status, story: null, nextActionDate: null, nextActionHour: null, estimationMinutes: null, dependedIssueUrls: [], completionDate50PercentConfidence: null, url, assignees: ['alice'], labels: [], org: 'acme', repo: 'repo', body: '', itemId, isPr: false, isInProgress: false, isClosed: false, createdAt: new Date(0), author: 'author', closingIssueReferenceUrls: [], plainCrossRepoIssueReferenceUrls: [], agent: null, stateReason: null, commentCount: 0, lastCommentId: null, lastCommentUpdatedAt: null, lastCommentBodies: [] });

test('does not let a stale scheduled write restore an old status or an owner move', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'console-stale-rewrite-')); const dataDir = path.join(root, 'data'); const cacheDir = path.join(root, 'cache'); const configDir = path.join(root, 'config'); fs.mkdirSync(configDir, { recursive: true }); fs.writeFileSync(path.join(configDir, 'acme.config.yaml'), 'manager: alice\n');
  const project = makeProject(); const changedUrl = 'https://github.com/acme/repo/issues/1'; const movedUrl = 'https://github.com/acme/repo/issues/2'; const oldChanged = makeIssue(changedUrl, 'item-1', 'Todo by human'); const moved = makeIssue(movedUrl, 'item-2', 'Todo by human');
  const cache = new ProjectIssuesCacheRepository(new LocalStorageCacheRepository(new LocalStorageRepository(), cacheDir)); await cache.withLock(project.id, (session) => session.write({ lastFetchedAt: new Date(2000).toISOString(), lastFullFetchAt: new Date(2000).toISOString(), project, issues: [oldChanged, moved], storyIssueUrlByOptionName: {}, storyOptions: [], itemUpdatedAtByItemId: {} }));
  writeConsoleLists({ consoleDataOutputDir: dataDir, pjcode: 'acme', assigneeLogin: 'alice', project, issues: [oldChanged, moved], generatedAt: new Date(1000).toISOString() }); appendConsoleOwnerMove(dataDir, 'acme', { projectItemId: 'item-2', tabs: ['todo-by-human'], movedAtMs: 1500 });
  const issues = mock<IssueRepository>(); issues.readCachedIssues.mockImplementation(() => cache.read(project.id)); issues.getIssueByUrl.mockResolvedValue(makeIssue(changedUrl, 'item-1', 'Awaiting Owner')); const projects = mock<ProjectRepository>(); projects.getProject.mockResolvedValue(project);
  const wiring = createConsoleStatusChangeWiring({ dashboardProjectNames: ['acme'], dashboardProjectUrls: { acme: project.url }, dashboardProjectConfigDirectory: configDir, consoleDataOutputDir: dataDir, resolveProject: async () => ({ project }), resolveIssueRepository: () => issues, resolveProjectRepository: () => projects, projectIssuesCacheRepositoryResolver: () => cache });
  try {
    writeConsoleLists({ consoleDataOutputDir: dataDir, pjcode: 'acme', assigneeLogin: 'alice', project, issues: [oldChanged, moved], generatedAt: new Date(1000).toISOString() });
    await wiring.processor.submit([changedUrl], 'api');
    writeConsoleLists({ consoleDataOutputDir: dataDir, pjcode: 'acme', assigneeLogin: 'alice', project, issues: [oldChanged, moved], generatedAt: new Date(1000).toISOString() });
    const lists = fs.readFileSync(path.join(dataDir, 'acme', 'todo-by-human', 'list.json'), 'utf8'); const owner = fs.readFileSync(path.join(dataDir, 'acme', 'prs', 'list.json'), 'utf8');
    expect(lists).not.toContain(changedUrl); expect(lists).not.toContain(movedUrl); expect(owner).toContain(changedUrl); expect(owner).not.toContain(movedUrl);
  } finally { jest.useRealTimers(); fs.rmSync(root, { recursive: true, force: true }); }
}, 20_000);
