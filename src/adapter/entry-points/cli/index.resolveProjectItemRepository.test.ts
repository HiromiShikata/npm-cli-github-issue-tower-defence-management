import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import type { StartWebServerOptions } from '../console/webServer';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { program } from './index';

let startWebServerOptions: StartWebServerOptions | undefined;

jest.mock('../console/webServer', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/webServer',
  );
  return {
    ...actual,
    startWebServer: async (options: StartWebServerOptions) => {
      startWebServerOptions = options;
      return undefined;
    },
  };
});
jest.mock('../console/inTmuxByHumanListRefresher', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/inTmuxByHumanListRefresher',
  );
  return { ...actual, startInTmuxByHumanListRefresher: jest.fn() };
});
jest.mock('../handlers/consoleAgentCommentWake', () => ({
  startConsoleAgentCommentWake: jest.fn(),
}));
jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({})),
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

describe('serveWeb project item repository wiring', () => {
  let directory: string;
  let configFilePath: string;
  let projectConfigDirectory: string;

  beforeEach(() => {
    jest.clearAllMocks();
    startWebServerOptions = undefined;
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-web-item-test-'));
    configFilePath = path.join(directory, 'console.yml');
    projectConfigDirectory = path.join(directory, 'projects');
    fs.mkdirSync(projectConfigDirectory);
    process.env.GH_TOKEN = 'default-token';
    process.env.XDG_CACHE_HOME = path.join(directory, 'cache-home');
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('[]', { status: 200 }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('uses the configured project repository resolver for item reads', async () => {
    const projectUrl = 'https://github.com/orgs/example-org/projects/2';
    fs.writeFileSync(
      path.join(projectConfigDirectory, 'acme.config.yaml'),
      YAML.stringify({ projectUrl }),
    );
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({
        projectUrl: 'https://github.com/orgs/example-org/projects/1',
        projectName: 'console',
        consoleAccessToken: 'console-access-token',
        consoleProjects: { acme: projectUrl },
        consoleGithubTokens: { acme: 'acme-token' },
        consoleProjectConfigDirectory: projectConfigDirectory,
      }),
    );

    await program.parseAsync([
      'node',
      'test',
      'serveWeb',
      '--configFilePath',
      configFilePath,
      '--dashboardProjectNames',
      'acme',
    ]);

    expect(startWebServerOptions).toBeDefined();
    const repository =
      startWebServerOptions?.resolveIssueRepositoryForProjectUrl?.(projectUrl);
    expect(repository).toBeDefined();
    expect(
      jest.mocked(ApiV3CheerioRestIssueRepository).mock.calls.at(-1)?.[7],
    ).toBe('acme-token');
  });
});
