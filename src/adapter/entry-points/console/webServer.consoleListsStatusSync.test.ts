import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';
import { startWebServer, stopWebServer } from './webServer';

const project = mock<Project>({
  id: 'project-id',
  url: 'https://github.com/users/owner/projects/1',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  story: null,
});

const issue = mock<Issue>({
  itemId: 'item-1',
  number: 1,
  title: 'Task',
  url: 'https://github.com/owner/repository/issues/1',
  nameWithOwner: 'owner/repository',
  status: 'Todo by human',
  assignees: ['owner'],
  labels: [],
  body: '',
  isClosed: false,
  isPr: false,
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  story: null,
  commentCount: 0,
  lastCommentId: null,
  lastCommentUpdatedAt: null,
  lastCommentBodies: [],
  agent: null,
  agentOptionId: null,
  storyOptionId: null,
  author: 'owner',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
});

describe('startWebServer console list status sync', () => {
  it.each([
    ['uses the default', undefined, true],
    ['honors the disabled option', false, false],
  ])('%s', async (_name, writesConsoleListsFromStatusSync, shouldWrite) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'web-list-sync-'));
    const uiDistDir = path.join(directory, 'ui');
    const projectConfigDirectory = path.join(directory, 'projects');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.mkdirSync(projectConfigDirectory, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'index.html'), 'ui');
    fs.writeFileSync(
      path.join(projectConfigDirectory, 'board.config.yaml'),
      'manager: owner\n',
    );
    const issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [issue],
      project,
      cacheUsed: false,
    });
    issueRepository.getIssueByUrl.mockResolvedValue(issue);
    const resolveProject = jest
      .fn()
      .mockResolvedValue({ pjcode: 'board', project });
    let server: http.Server | undefined;
    const startedAtMs = Math.floor(Date.now() / 1000) * 1000;
    try {
      server = await startWebServer({
        accessToken: 'access-token',
        uiDistDir,
        consoleDataOutputDir: directory,
        dashboardProjectConfigDirectory: projectConfigDirectory,
        dashboardProjectNames: ['board'],
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        port: 0,
        issueRepository,
        resolveProject,
        resolveIssueRepository: jest.fn(() => issueRepository),
        isPjcodeConfigured: () => true,
        writesConsoleListsFromStatusSync,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const listPath = path.join(directory, 'board', 'queued', 'list.json');
      expect(fs.existsSync(listPath)).toBe(shouldWrite);
      if (shouldWrite) {
        const list: unknown = JSON.parse(
          fs.readFileSync(
            path.join(directory, 'board', 'todo-by-human', 'list.json'),
            'utf8',
          ),
        );
        expect(list).toMatchObject({ items: [{ itemId: 'item-1' }] });
        const queued: unknown = JSON.parse(fs.readFileSync(listPath, 'utf8'));
        const generatedAt =
          typeof queued === 'object' &&
          queued !== null &&
          'generatedAt' in queued &&
          typeof queued.generatedAt === 'string'
            ? queued.generatedAt
            : '';
        expect(Date.parse(generatedAt)).toBeGreaterThanOrEqual(startedAtMs);
      }
      expect(issueRepository.getAllIssues).toHaveBeenCalledWith('project-id', {
        refresh: true,
      });
    } finally {
      if (server !== undefined) await stopWebServer(server);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
