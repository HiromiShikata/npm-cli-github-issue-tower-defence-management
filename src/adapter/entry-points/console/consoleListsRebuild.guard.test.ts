import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';

import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { createConsoleListsRebuilder } from './consoleOperationApi';
import { openConsoleListStream } from './consoleListStreamHub';
import { createConsoleSyncService } from './consoleSyncDelivery';
import { writeConsoleLists } from '../handlers/consoleListsWriter';
import * as consoleListsWriter from '../handlers/consoleListsWriter';

const project: Project = {
  ...mock<Project>(),
  id: 'project-id',
  url: 'https://github.com/users/example-owner/projects/1',
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  story: null,
};

const issue = (itemId: string): Issue => ({
  ...mock<Issue>(),
  itemId,
  number: 1,
  title: itemId,
  url: `https://github.com/example/repository/issues/${itemId}`,
  nameWithOwner: 'example/repository',
  status: 'Awaiting Owner',
  story: null,
  assignees: ['owner'],
  labels: [],
  dependedIssueUrls: [],
  nextActionDate: null,
  nextActionHour: null,
  body: '',
  author: 'owner',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  isClosed: false,
  isPr: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
});

describe('console list rebuild', () => {
  let dataDirectory: string;
  let configDirectory: string;

  beforeEach(() => {
    dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'rebuild-data-'));
    configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'rebuild-config-'));
    fs.writeFileSync(
      path.join(configDirectory, 'acme.config.yaml'),
      'manager: owner\n',
    );
  });

  afterEach(() => {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
    fs.rmSync(configDirectory, { recursive: true, force: true });
  });

  const write = (itemId: string, generatedAt: string): boolean =>
    writeConsoleLists({
      consoleDataOutputDir: dataDirectory,
      pjcode: 'acme',
      assigneeLogin: 'owner',
      project,
      issues: [issue(itemId)],
      generatedAt,
    });

  const queuedList = (): string =>
    fs.readFileSync(
      path.join(dataDirectory, 'acme', 'queued', 'list.json'),
      'utf8',
    );

  it('keeps newer lists when the rebuilder holds an older GitHub read', async () => {
    write('newer-item', '2026-01-03T00:00:00Z');
    const before = queuedList();
    const issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [issue('older-item')],
      project,
      cacheUsed: false,
    });
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-01-02T00:00:00.000Z',
    );
    issueRepository.readCachedIssues.mockResolvedValue(null);
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockResolvedValue(project);

    await createConsoleListsRebuilder({
      consoleDataOutputDir: dataDirectory,
      consoleProjectConfigDirectory: configDirectory,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry: null,
    })('acme', project, { refreshIssues: true });

    expect(queuedList()).toBe(before);
  });

  it('fails a cached-list rewrite whose write was discarded and leaves the cache entry unchanged', async () => {
    const issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [issue('changed-item')],
      project,
      cacheUsed: false,
    });
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-01-02T00:00:00.000Z',
    );
    issueRepository.readCachedIssues.mockResolvedValue(null);
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockResolvedValue(project);
    const updateProjectCacheEntry = jest.fn();
    const rebuild = createConsoleListsRebuilder({
      consoleDataOutputDir: dataDirectory,
      consoleProjectConfigDirectory: configDirectory,
      resolveProjectRepository: () => projectRepository,
      resolveIssueRepository: () => issueRepository,
      updateProjectCacheEntry,
    });
    const writer = jest
      .spyOn(consoleListsWriter, 'writeConsoleLists')
      .mockReturnValue(false);
    try {
      await expect(
        rebuild('acme', project, {
          refreshIssues: false,
          refreshCachedList: true,
        }),
      ).rejects.toThrow('Console list rewrite discarded for acme');
      expect(updateProjectCacheEntry).not.toHaveBeenCalled();
    } finally {
      writer.mockRestore();
    }
  });

  it('returns without error or cache update when a non-cached rebuild write is discarded', async () => {
    const issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [issue('changed-item')],
      project,
      cacheUsed: false,
    });
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(
      '2026-01-02T00:00:00.000Z',
    );
    issueRepository.readCachedIssues.mockResolvedValue(null);
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockResolvedValue(project);
    const updateProjectCacheEntry = jest.fn();
    const writer = jest
      .spyOn(consoleListsWriter, 'writeConsoleLists')
      .mockReturnValue(false);
    try {
      await expect(
        createConsoleListsRebuilder({
          consoleDataOutputDir: dataDirectory,
          consoleProjectConfigDirectory: configDirectory,
          resolveProjectRepository: () => projectRepository,
          resolveIssueRepository: () => issueRepository,
          updateProjectCacheEntry,
        })('acme', project, { refreshIssues: true }),
      ).resolves.toBeUndefined();
      expect(updateProjectCacheEntry).not.toHaveBeenCalled();
    } finally {
      writer.mockRestore();
    }
  });

  it('sends one stream frame for one rebuild and none while it is half written', async () => {
    write('first-item', '2026-01-01T00:00:00Z');
    const syncService = createConsoleSyncService(Date.now(), null);
    const server = http.createServer((_request, response) => {
      openConsoleListStream({
        response,
        pjcode: 'acme',
        since: null,
        dataDirectory,
        syncService,
        browserKey: 'rebuild-browser',
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server has no port');
    }
    let received = '';
    const request = http.get(`http://127.0.0.1:${address.port}`, (response) => {
      response.on('data', (chunk: Buffer) => {
        received += chunk.toString('utf8');
      });
    });
    const frameCount = (): number => received.split('event: patch').length - 1;
    const settle = (): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      await settle();
      expect(frameCount()).toBe(1);

      const lockPath = path.join(
        dataDirectory,
        'acme',
        '.console-list-write.lock',
      );
      fs.writeFileSync(lockPath, '');
      fs.writeFileSync(
        path.join(dataDirectory, 'acme', 'queued', 'list.json'),
        JSON.stringify({ generatedAt: '2026-01-01T00:00:00Z', items: [] }),
      );
      await settle();
      expect(frameCount()).toBe(1);
      fs.unlinkSync(lockPath);
      await settle();
      expect(frameCount()).toBe(2);

      write('second-item', '2026-01-02T00:00:00Z');
      await settle();
      expect(frameCount()).toBe(3);
      expect(received).toContain('second-item');
    } finally {
      request.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 20000);
});
