import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadConfigFile } from './projectConfig';

describe('console cached-first navigation configuration', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-cached-first-navigation-config-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const load = (yaml: string) => {
    const filePath = path.join(directory, 'config.yml');
    fs.writeFileSync(filePath, yaml);
    return loadConfigFile(filePath);
  };

  it.each([
    { yaml: 'consoleCachedFirstNavigationEnabled: true', expected: true },
    { yaml: 'consoleCachedFirstNavigationEnabled: false', expected: false },
  ])('parses $yaml', ({ yaml, expected }) => {
    expect(load(yaml)).toEqual(
      expect.objectContaining({
        consoleCachedFirstNavigationEnabled: expected,
      }),
    );
  });

  it('leaves the setting absent when the key is absent', () => {
    expect(load('consoleWebPushEnabled: true')).not.toEqual(
      expect.objectContaining({ consoleCachedFirstNavigationEnabled: true }),
    );
  });
});
