import { mock } from 'jest-mock-extended';
import { program } from './index';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import {
  consoleToken,
  createDirectory,
  fs,
  issueUrl,
  mockCapturedOptions,
  queued,
  setEnvironment,
  sleep,
  writeConfig,
} from './consolePressedOperationComparison.production.testHarness';

jest.mock('../console/inTmuxByHumanListRefresher', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/inTmuxByHumanListRefresher',
  );
  return { ...actual, startInTmuxByHumanListRefresher: jest.fn() };
});
jest.mock('../handlers/consoleAgentCommentWake', () => ({
  startConsoleAgentCommentWake: jest.fn(() => async () => undefined),
}));
jest.mock('../console/webServer', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/webServer',
  );
  return {
    ...actual,
    startWebServer: async (
      options: Parameters<
        typeof import('../console/webServer').startWebServer
      >[0],
    ) => {
      mockCapturedOptions.push(options);
    },
  };
});

const { startWebServer, stopWebServer } = jest.requireActual<
  typeof import('../console/webServer')
>('../console/webServer');

describe('console pressed operation comparison production story list assembly', () => {
  const originalEnv = process.env;
  let directory: string;

  beforeEach(() => {
    directory = createDirectory();
    mockCapturedOptions.length = 0;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('replays two story-list operations pressed in one rate-limit window', async () => {
    const configFilePath = writeConfig(directory);
    setEnvironment(originalEnv, directory);
    let limited = true;
    let stories: FieldOption[] = [
      { id: 'a', name: 'first', color: 'GRAY', description: '' },
      { id: 'b', name: 'second', color: 'RED', description: '' },
      { id: 'c', name: 'third', color: 'BLUE', description: '' },
    ];
    const project: Project = {
      ...mock<Project>(),
      id: 'project',
      url: 'https://github.com/orgs/example/projects/1',
      databaseId: 1,
      name: 'example',
      status: { name: 'Status', fieldId: 'status', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: {
        name: 'Story',
        fieldId: 'story',
        databaseId: 1,
        stories,
        workflowManagementStory: { id: 'a', name: 'first' },
      },
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    let records = 0;
    const storyIssue: Issue = {
      ...mock<Issue>(),
      url: 'https://github.com/example/repository/issues/43',
      title: 'first',
    };
    const taskIssue: Issue = {
      ...mock<Issue>(),
      url: issueUrl,
      story: 'first',
    };
    const issueRepository = mock<IssueRepository>();
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(null);
    issueRepository.readCachedIssues.mockResolvedValue({
      issues: [storyIssue, taskIssue],
      lastFetchedAt: new Date().toISOString(),
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [storyIssue, taskIssue],
      project,
      cacheUsed: true,
    });
    issueRepository.createCommentByUrl.mockImplementation(async () => {
      records += 1;
      return {
        id: 8,
        author: 'example',
        body: 'record',
        createdAt: new Date('2026-12-30T00:00:00Z'),
      };
    });
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockImplementation(async () => ({
      ...project,
      story: project.story === null ? null : { ...project.story, stories },
    }));
    projectRepository.updateStoryList.mockImplementation(
      async (_project, nextStories) => {
        if (limited) {
          throw new GitHubRateLimitError(
            'rate limited',
            '2026-12-30T00:01:00.000Z',
          );
        }
        stories = nextStories.map((story) => ({
          ...story,
          id: story.id ?? '',
        }));
        return stories;
      },
    );
    await program.parseAsync([
      'node',
      'test',
      'serveWeb',
      '--configFilePath',
      configFilePath,
      '--dashboardProjectNames',
      'example',
    ]);
    const options = mockCapturedOptions[0];
    options.resolveProject = async () => ({ pjcode: 'example', project });
    options.resolveProjectRepository = () => projectRepository;
    options.resolveIssueRepository = () => issueRepository;
    const server = await startWebServer({
      ...options,
      pressedOperationResendIntervalMs: 20,
      port: 0,
      warmIssueCachesAtStart: false,
    });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('server is not listening');
      }
      const request = (storyOptionId: string, direction: 'up' | 'down') =>
        fetch(
          `http://127.0.0.1:${address.port}/api/reorderstory?k=${consoleToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              pjcode: 'example',
              storyOptionId,
              direction,
            }),
          },
        );
      expect(await (await request('b', 'up')).json()).toEqual({
        ok: true,
        queued: true,
      });
      expect(await (await request('c', 'up')).json()).toEqual({
        ok: true,
        queued: true,
      });
      expect(stories.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
      limited = false;
      await sleep(2_100);
      for (let attempt = 0; attempt < 100 && queued(directory) > 0; attempt++) {
        await sleep(50);
      }
      expect({
        queued: queued(directory),
        stories: stories.map(({ id }) => id),
        records,
      }).toEqual({ queued: 0, stories: ['b', 'c', 'a'], records: 0 });
    } finally {
      await stopWebServer(server);
    }
  });

  it('records queued story-list operations when the list changed before replay', async () => {
    const configFilePath = writeConfig(directory);
    setEnvironment(originalEnv, directory);
    let limited = true;
    let stories: FieldOption[] = [
      { id: 'a', name: 'first', color: 'GRAY', description: '' },
      { id: 'b', name: 'second', color: 'RED', description: '' },
      { id: 'c', name: 'third', color: 'BLUE', description: '' },
    ];
    const project: Project = {
      ...mock<Project>(),
      id: 'project',
      url: 'https://github.com/orgs/example/projects/1',
      databaseId: 1,
      name: 'example',
      status: { name: 'Status', fieldId: 'status', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: {
        name: 'Story',
        fieldId: 'story',
        databaseId: 1,
        stories,
        workflowManagementStory: { id: 'a', name: 'first' },
      },
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    let records = 0;
    let writes = 0;
    const storyIssue: Issue = {
      ...mock<Issue>(),
      url: 'https://github.com/example/repository/issues/43',
      title: 'first',
    };
    const taskIssue: Issue = {
      ...mock<Issue>(),
      url: issueUrl,
      story: 'first',
    };
    const issueRepository = mock<IssueRepository>();
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(null);
    issueRepository.readCachedIssues.mockResolvedValue({
      issues: [storyIssue, taskIssue],
      lastFetchedAt: new Date().toISOString(),
    });
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [storyIssue, taskIssue],
      project,
      cacheUsed: true,
    });
    issueRepository.createCommentByUrl.mockImplementation(async () => {
      records += 1;
      return {
        id: 8,
        author: 'example',
        body: 'record',
        createdAt: new Date('2026-12-30T00:00:00Z'),
      };
    });
    const projectRepository = mock<ProjectRepository>();
    projectRepository.getProject.mockImplementation(async () => ({
      ...project,
      story: project.story === null ? null : { ...project.story, stories },
    }));
    projectRepository.updateStoryList.mockImplementation(
      async (_project, nextStories) => {
        if (limited) {
          throw new GitHubRateLimitError(
            'rate limited',
            '2026-12-30T00:01:00.000Z',
          );
        }
        writes += 1;
        stories = nextStories.map((story) => ({
          ...story,
          id: story.id ?? '',
        }));
        return stories;
      },
    );
    await program.parseAsync([
      'node',
      'test',
      'serveWeb',
      '--configFilePath',
      configFilePath,
      '--dashboardProjectNames',
      'example',
    ]);
    const options = mockCapturedOptions[0];
    options.resolveProject = async () => ({ pjcode: 'example', project });
    options.resolveProjectRepository = () => projectRepository;
    options.resolveIssueRepository = () => issueRepository;
    const server = await startWebServer({
      ...options,
      pressedOperationResendIntervalMs: 20,
      port: 0,
      warmIssueCachesAtStart: false,
    });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('server is not listening');
      }
      const request = (storyOptionId: string, direction: 'up' | 'down') =>
        fetch(
          `http://127.0.0.1:${address.port}/api/reorderstory?k=${consoleToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              pjcode: 'example',
              storyOptionId,
              direction,
            }),
          },
        );
      expect(await (await request('b', 'up')).json()).toEqual({
        ok: true,
        queued: true,
      });
      expect(await (await request('c', 'up')).json()).toEqual({
        ok: true,
        queued: true,
      });
      expect(stories.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
      stories = [stories[2], stories[0], stories[1]];
      limited = false;
      await sleep(2_100);
      for (let attempt = 0; attempt < 100 && queued(directory) > 0; attempt++) {
        await sleep(50);
      }
      expect({
        queued: queued(directory),
        stories: stories.map(({ id }) => id),
        records,
        writes,
      }).toEqual({
        queued: 0,
        stories: ['c', 'a', 'b'],
        records: 2,
        writes: 0,
      });
    } finally {
      await stopWebServer(server);
    }
  });
});
