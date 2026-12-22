import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import { program } from './index';
import { startWebServer } from '../console/webServer';

jest.mock('../console/webServer', () => {
  const actual = jest.requireActual<typeof import('../console/webServer')>(
    '../console/webServer',
  );
  return {
    ...actual,
    startWebServer: jest.fn().mockResolvedValue({ close: jest.fn() }),
  };
});

describe('serveWeb dashboard-only token wiring', () => {
  let dir: string;
  let configFilePath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'serve-web-dashboard-only-token-'),
    );
    configFilePath = path.join(dir, 'config.yml');
    jest.clearAllMocks();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const runServeWeb = async (dashboardOnlyConsoleAccessToken?: string) => {
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({
        projectUrl: 'https://github.com/orgs/test/projects/1',
        projectName: 'test-project',
        manager: 'test-manager',
        consoleAccessToken: 'console-token',
        ...(dashboardOnlyConsoleAccessToken === undefined
          ? {}
          : { dashboardOnlyConsoleAccessToken }),
      }),
    );
    await program.parseAsync([
      'node',
      'test',
      'serveWeb',
      '--configFilePath',
      configFilePath,
      '--dashboardProjectNames',
      'test-project',
    ]);
  };

  it.each([
    {
      name: 'configured token',
      configuredToken: 'dashboard-token',
      expected: 'dashboard-token',
    },
    { name: 'absent token', expected: undefined },
  ])(
    'passes the $name to startWebServer',
    async ({ configuredToken, expected }) => {
      await runServeWeb(configuredToken);
      expect(startWebServer).toHaveBeenCalledTimes(1);
      expect(startWebServer).toHaveBeenCalledWith(
        expect.objectContaining({ dashboardOnlyAccessToken: expected }),
      );
    },
  );
});
