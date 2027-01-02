import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import type { StartWebServerOptions } from '../console/webServer';
import type { startConsoleAgentCommentWake } from '../handlers/consoleAgentCommentWake';
import { FileSystemAgentCommentWakeLogRepository } from '../../repositories/FileSystemAgentCommentWakeLogRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { program } from './index';

const mockStartConsoleAgentCommentWake = jest.fn<
  ReturnType<typeof startConsoleAgentCommentWake>,
  Parameters<typeof startConsoleAgentCommentWake>
>();
jest.mock('../handlers/consoleAgentCommentWake', () => ({
  startConsoleAgentCommentWake: (
    ...args: Parameters<typeof startConsoleAgentCommentWake>
  ) => mockStartConsoleAgentCommentWake(...args),
}));
jest.mock('../console/webServer', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/webServer',
  );
  return {
    ...actual,
    startWebServer: async (_options: StartWebServerOptions) => undefined,
  };
});
jest.mock('../console/inTmuxByHumanListRefresher', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/inTmuxByHumanListRefresher',
  );
  return { ...actual, startInTmuxByHumanListRefresher: jest.fn() };
});
jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({
    findProjectIdByUrl: async (url: string) =>
      `project-id-${url.split('/').at(-1)}`,
  })),
}));
jest.mock('../../repositories/issue/ApiV3IssueRepository', () => ({
  ApiV3IssueRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/RestIssueRepository', () => ({
  RestIssueRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/GraphqlProjectItemRepository', () => ({
  GraphqlProjectItemRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/ApiV3CheerioRestIssueRepository', () => ({
  ApiV3CheerioRestIssueRepository: jest.fn().mockImplementation(() => ({})),
}));

const projectUrlOf = (projectNumber: number): string =>
  `https://github.com/orgs/example-org/projects/${projectNumber}`;

describe('serveWeb agent comment wake', () => {
  const originalEnv = process.env;
  let directory: string;
  let configFilePath: string;
  let projectConfigDirectory: string;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-web-wake-test-'));
    configFilePath = path.join(directory, 'console.yml');
    projectConfigDirectory = path.join(directory, 'projects');
    fs.mkdirSync(projectConfigDirectory);
    process.env = {
      ...originalEnv,
      GH_TOKEN: 'default-token',
      XDG_CACHE_HOME: path.join(directory, 'cache-home'),
    };
    delete process.env.TDPM_FLEET_CONFIG;
    mockStartConsoleAgentCommentWake.mockReturnValue(async () => undefined);
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('[]', { status: 200 }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const writeProjectConfig = (
    pjcode: string,
    config: Record<string, unknown>,
  ): void => {
    fs.writeFileSync(
      path.join(projectConfigDirectory, `${pjcode}.config.yaml`),
      YAML.stringify(config),
    );
  };

  const serveWeb = async (config: Record<string, unknown>): Promise<void> => {
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({
        projectUrl: projectUrlOf(1),
        projectName: 'console',
        consoleAccessToken: 'console-access-token',
        ...config,
      }),
    );
    await program.parseAsync([
      'node',
      'test',
      'serveWeb',
      '--configFilePath',
      configFilePath,
      '--dashboardProjectNames',
      'console',
    ]);
  };

  const startedProjects = () =>
    mockStartConsoleAgentCommentWake.mock.calls.flatMap(
      ([params]) => params.projects,
    );

  const serveTwoProjectsAndOneDisabled = async (): Promise<void> => {
    writeProjectConfig('acme', {
      projectUrl: projectUrlOf(2),
      allowedIssueAuthors: 'owner-a, owner-b',
    });
    writeProjectConfig('globex', {
      projectUrl: projectUrlOf(3),
      allowedIssueAuthors: 'owner-c',
    });
    writeProjectConfig('initech', {
      projectUrl: projectUrlOf(4),
      allowedIssueAuthors: 'owner-d',
      disabled: true,
    });
    await serveWeb({
      consoleProjects: {
        acme: projectUrlOf(2),
        globex: projectUrlOf(3),
        initech: projectUrlOf(4),
      },
      consoleGithubTokens: { acme: 'acme-token' },
      consoleProjectConfigDirectory: projectConfigDirectory,
    });
  };

  it('starts one check for every enabled console project with its allowed issue authors and the shared wake log', async () => {
    await serveTwoProjectsAndOneDisabled();

    expect(mockStartConsoleAgentCommentWake).toHaveBeenCalledTimes(1);
    expect(
      mockStartConsoleAgentCommentWake.mock.calls[0][0].wakeLog,
    ).toBeInstanceOf(FileSystemAgentCommentWakeLogRepository);
    expect(
      startedProjects().map((project) => ({
        projectName: project.projectName,
        allowedIssueAuthors: project.allowedIssueAuthors,
      })),
    ).toEqual([
      { projectName: 'acme', allowedIssueAuthors: ['owner-a', 'owner-b'] },
      { projectName: 'globex', allowedIssueAuthors: ['owner-c'] },
    ]);
  });

  it('lists comments with the token of each project and GH_TOKEN when it has none', async () => {
    await serveTwoProjectsAndOneDisabled();
    fetchSpy.mockClear();

    for (const project of startedProjects()) {
      await project.listRecentComments('example-org/example-repo', 0);
    }

    expect(
      fetchSpy.mock.calls.map(([, init]: [unknown, RequestInit | undefined]) =>
        new Headers(init?.headers).get('authorization'),
      ),
    ).toEqual(['Bearer acme-token', 'Bearer default-token']);
  });

  it('reads the board of each project from the cache directory of that project', async () => {
    const cacheOf = (pjcode: string) =>
      new ProjectIssuesCacheRepository(
        new LocalStorageCacheRepository(
          new LocalStorageRepository(),
          projectCacheDirectory(pjcode),
        ),
      );
    for (const [pjcode, projectNumber] of [
      ['acme', 2],
      ['globex', 3],
    ] as const) {
      await cacheOf(pjcode).withLock(`project-id-${projectNumber}`, (session) =>
        session.write({
          lastFetchedAt: '2026-12-29T00:00:00.000Z',
          lastFullFetchAt: '2026-12-29T00:00:00.000Z',
          project: {
            id: `project-id-${projectNumber}`,
            url: projectUrlOf(projectNumber),
            databaseId: projectNumber,
            name: `board of ${pjcode}`,
            status: { name: 'Status', fieldId: 'status', statuses: [] },
            nextActionDate: null,
            nextActionHour: null,
            story: null,
            remainingEstimationMinutes: null,
            dependedIssueUrlSeparatedByComma: null,
            completionDate50PercentConfidence: null,
            agent: null,
          },
          issues: [],
          storyIssueUrlByOptionName: {},
          storyOptions: [],
          itemUpdatedAtByItemId: {},
        }),
      );
    }

    await serveTwoProjectsAndOneDisabled();

    const boardNames: (string | undefined)[] = [];
    for (const project of startedProjects()) {
      boardNames.push((await project.readBoard())?.project.name);
    }
    expect(boardNames).toEqual(['board of acme', 'board of globex']);
  });

  it('writes the failures of the project setup and of the running checks to the error output', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    await serveWeb({
      consoleProjects: { acme: projectUrlOf(2) },
      consoleProjectConfigDirectory: projectConfigDirectory,
    });
    mockStartConsoleAgentCommentWake.mock.calls[0][0].logError(
      'running check failed',
    );

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[acme] agent comment wake check is not started'),
    );
    expect(errorSpy).toHaveBeenCalledWith('running check failed');
  });

  it('starts no check when the config has no console projects', async () => {
    await serveWeb({});

    expect(startedProjects()).toEqual([]);
  });
});
