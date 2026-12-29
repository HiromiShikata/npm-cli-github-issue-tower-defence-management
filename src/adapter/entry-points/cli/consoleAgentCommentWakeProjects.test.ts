import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { startConsoleAgentCommentWake } from '../handlers/consoleAgentCommentWake';
import { consoleAgentCommentWakeProjectsBuild } from './consoleAgentCommentWakeProjects';

jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({
    findProjectIdByUrl: async (url: string) =>
      url.endsWith('/404') ? null : `project-id-${url.split('/').at(-1)}`,
  })),
}));

const projectUrlOf = (projectNumber: number): string =>
  `https://github.com/orgs/example-org/projects/${projectNumber}`;

describe('consoleAgentCommentWakeProjectsBuild', () => {
  const originalEnv = process.env;
  let directory: string;
  let logErrors: string[];
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-projects-test-'));
    process.env = {
      ...originalEnv,
      XDG_CACHE_HOME: path.join(directory, 'cache-home'),
    };
    logErrors = [];
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('[]', { status: 200 }));
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env = originalEnv;
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const writeProjectConfig = (
    projectName: string,
    config: Record<string, unknown>,
  ): void => {
    fs.writeFileSync(
      path.join(directory, `${projectName}.config.yaml`),
      YAML.stringify(config),
    );
  };

  const build = (
    consoleProjects: Record<string, string> | null,
    consoleProjectConfigDirectory: string | null = directory,
  ) =>
    consoleAgentCommentWakeProjectsBuild({
      consoleProjects,
      consoleGithubTokens: null,
      consoleProjectConfigDirectory,
      defaultToken: 'default-token',
      localStorageRepository: new LocalStorageRepository(),
      logError: (message) => logErrors.push(message),
    });

  it('logs a project without a config file and still checks the others', () => {
    writeProjectConfig('globex', { allowedIssueAuthors: 'owner-a' });

    const projects = build({
      acme: projectUrlOf(1),
      globex: projectUrlOf(2),
    });

    expect(projects.map((project) => project.projectName)).toEqual(['globex']);
    expect(logErrors).toHaveLength(1);
    expect(logErrors[0]).toContain('[acme]');
    expect(logErrors[0]).toContain('acme.config.yaml');
  });

  it('logs every project and checks none when there is no config directory', () => {
    const projects = build(
      { acme: projectUrlOf(1), globex: projectUrlOf(2) },
      null,
    );

    expect(projects).toEqual([]);
    expect(logErrors).toHaveLength(2);
    expect(logErrors[0]).toContain('[acme]');
    expect(logErrors[1]).toContain('[globex]');
  });

  it('excludes a disabled project', () => {
    writeProjectConfig('acme', {
      allowedIssueAuthors: 'owner-a',
      disabled: true,
    });

    expect(build({ acme: projectUrlOf(1) })).toEqual([]);
    expect(logErrors).toEqual([]);
  });

  it('checks a project whose config has no allowedIssueAuthors with null authors, as schedule does', () => {
    writeProjectConfig('acme', {});

    const projects = build({ acme: projectUrlOf(1) });

    expect(
      projects.map((project) => ({
        projectName: project.projectName,
        allowedIssueAuthors: project.allowedIssueAuthors,
      })),
    ).toEqual([{ projectName: 'acme', allowedIssueAuthors: null }]);
  });

  it('logs a project that cannot be resolved on GitHub without stopping the others', async () => {
    writeProjectConfig('acme', { allowedIssueAuthors: 'owner-a' });
    writeProjectConfig('globex', { allowedIssueAuthors: 'owner-a' });
    jest.useFakeTimers();

    const stop = startConsoleAgentCommentWake({
      projects: build({
        acme: projectUrlOf(404),
        globex: projectUrlOf(2),
      }),
      wakeLog: { claimWake: jest.fn(), releaseWake: jest.fn() },
      logError: (message) => logErrors.push(message),
    });
    await jest.advanceTimersByTimeAsync(30_000);
    await stop();

    expect(logErrors).toHaveLength(2);
    expect(logErrors).toEqual(
      expect.arrayContaining([
        `[acme] agent comment wake check failed: project not found: ${projectUrlOf(404)}`,
        `[globex] agent comment wake check waits for the board cache of ${projectUrlOf(2)}`,
      ]),
    );
  });

  it('wakes nothing and logs once while the board cache is missing', async () => {
    writeProjectConfig('acme', { allowedIssueAuthors: 'owner-a' });
    const [project] = build({ acme: projectUrlOf(1) });

    await expect(project.readBoard()).resolves.toBeNull();
    await expect(project.readBoard()).resolves.toBeNull();

    expect(logErrors).toEqual([
      `[acme] agent comment wake check waits for the board cache of ${projectUrlOf(1)}`,
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns no projects when there are no console projects', () => {
    expect(build(null)).toEqual([]);
    expect(build({})).toEqual([]);
    expect(logErrors).toEqual([]);
  });
});
