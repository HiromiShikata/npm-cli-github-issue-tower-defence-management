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

  const writeRawProjectConfig = (
    projectName: string,
    content: string,
  ): void => {
    fs.writeFileSync(
      path.join(directory, `${projectName}.config.yaml`),
      content,
    );
  };

  const buildAcmeAndGlobex = () => {
    writeProjectConfig('globex', { allowedIssueAuthors: 'owner-a' });
    return build({ acme: projectUrlOf(1), globex: projectUrlOf(2) });
  };

  it.each([
    { name: 'an empty file', content: '' },
    { name: 'blank lines only', content: '\n  \n' },
    { name: 'a comment only', content: '# nothing is configured\n' },
    { name: 'an explicit null', content: 'null\n' },
    { name: 'a plain string', content: 'just some text\n' },
    { name: 'a number', content: '42\n' },
    { name: 'a list', content: '- owner-a\n- owner-b\n' },
  ])(
    'logs a project whose config is $name and still checks the others',
    ({ content }) => {
      writeRawProjectConfig('acme', content);

      const projects = buildAcmeAndGlobex();

      expect(projects.map((project) => project.projectName)).toEqual([
        'globex',
      ]);
      expect(logErrors).toHaveLength(1);
      expect(logErrors[0]).toContain('[acme]');
    },
  );

  it.each([
    { name: 'a number', config: { allowedIssueAuthors: 42 } },
    { name: 'a boolean', config: { allowedIssueAuthors: false } },
    {
      name: 'a mapping',
      config: { allowedIssueAuthors: { login: 'owner-a' } },
    },
    {
      name: 'a list holding a non-string',
      config: { allowedIssueAuthors: ['owner-a', 42] },
    },
    {
      name: 'a number under startPreparation',
      config: { startPreparation: { allowedIssueAuthors: 42 } },
    },
    {
      name: 'a mapping under startPreparation',
      config: {
        startPreparation: { allowedIssueAuthors: { login: 'owner-a' } },
      },
    },
  ])(
    'logs a project whose allowedIssueAuthors is $name and still checks the others',
    ({ config }) => {
      writeProjectConfig('acme', config);

      const projects = buildAcmeAndGlobex();

      expect(projects.map((project) => project.projectName)).toEqual([
        'globex',
      ]);
      expect(logErrors).toHaveLength(1);
      expect(logErrors[0]).toContain('[acme]');
      expect(logErrors[0]).toContain('allowedIssueAuthors');
    },
  );

  it.each([
    { name: 'a list', authors: ['owner-b', 'owner-c'] },
    { name: 'a comma-separated string', authors: 'owner-b, owner-c' },
  ])(
    'uses startPreparation.allowedIssueAuthors given as $name when there is no top-level key',
    ({ authors }) => {
      writeProjectConfig('acme', {
        startPreparation: { allowedIssueAuthors: authors },
      });

      const projects = build({ acme: projectUrlOf(1) });

      expect(projects.map((project) => project.allowedIssueAuthors)).toEqual([
        ['owner-b', 'owner-c'],
      ]);
      expect(logErrors).toEqual([]);
    },
  );

  const madeUpToken = 'madeUpTokenValue000111';

  it.each([
    {
      name: 'an unterminated quoted value',
      brokenLine: `githubToken: "${madeUpToken}`,
    },
    {
      name: 'a nested mapping on one line',
      brokenLine: `githubToken: key: ${madeUpToken}`,
    },
    {
      name: 'text after a closed quoted value',
      brokenLine: `githubToken: "a" ${madeUpToken}`,
    },
    {
      name: 'an unresolved alias',
      brokenLine: `githubToken: *${madeUpToken}`,
    },
    {
      name: 'text after a block scalar indicator',
      brokenLine: `githubToken: |${madeUpToken}`,
    },
  ])(
    'logs a YAML parse error from $name without quoting the file and still checks the others',
    ({ brokenLine }) => {
      writeRawProjectConfig(
        'acme',
        `allowedIssueAuthors: owner-a\n${brokenLine}\n`,
      );

      const projects = buildAcmeAndGlobex();

      expect(projects.map((project) => project.projectName)).toEqual([
        'globex',
      ]);
      expect(logErrors).toHaveLength(1);
      expect(logErrors[0]).toContain('[acme]');
      expect(logErrors[0]).not.toContain(madeUpToken);
    },
  );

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

    expect(logErrors).toEqual([
      `[acme] agent comment wake check failed: project not found: ${projectUrlOf(404)}`,
      `[globex] agent comment wake check waits for the board cache of ${projectUrlOf(2)}`,
      `[acme] agent comment wake check failed: project not found: ${projectUrlOf(404)}`,
    ]);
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
