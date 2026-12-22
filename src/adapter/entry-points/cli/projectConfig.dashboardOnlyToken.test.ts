import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfigFile } from './projectConfig';

describe('loadConfigFile dashboardOnlyConsoleAccessToken', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-dashboard-only-token-'),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeConfig = (content: string): string => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  it('parses dashboardOnlyConsoleAccessToken from the config file', () => {
    expect(
      loadConfigFile(
        writeConfig(
          "projectName: 'demo'\ndashboardOnlyConsoleAccessToken: 'dashboard-token'\n",
        ),
      ),
    ).toEqual(
      expect.objectContaining({
        dashboardOnlyConsoleAccessToken: 'dashboard-token',
      }),
    );
  });

  it('yields undefined when dashboardOnlyConsoleAccessToken is absent', () => {
    expect(
      loadConfigFile(writeConfig("projectName: 'demo'\n"))
        .dashboardOnlyConsoleAccessToken,
    ).toBeUndefined();
  });

  it('yields undefined when dashboardOnlyConsoleAccessToken is not a string', () => {
    expect(
      loadConfigFile(
        writeConfig(
          "projectName: 'demo'\ndashboardOnlyConsoleAccessToken: 123\n",
        ),
      ),
    ).toEqual(
      expect.objectContaining({ dashboardOnlyConsoleAccessToken: undefined }),
    );
  });
});
