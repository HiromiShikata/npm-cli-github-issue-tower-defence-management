import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  consoleProjectConfigPath,
  readConsoleProjectSettings,
} from './consoleProjectSettings';

describe('readConsoleProjectSettings', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-v2-settings-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const writeConfig = (content: string): string => {
    const configPath = path.join(directory, 'acme.config.yaml');
    fs.writeFileSync(configPath, content);
    return configPath;
  };

  it.each([
    {
      name: 'reads every setting the console uses',
      yaml: [
        'manager: alice',
        'workflowBlockerStoryName: Blocked',
        'consoleVisibleAssigneeLogins: [alice, bob]',
      ].join('\n'),
      expected: {
        manager: 'alice',
        workflowBlockerStoryName: 'Blocked',
        consoleVisibleAssigneeLogins: ['alice', 'bob'],
      },
    },
    {
      name: 'gives null for every optional setting that is absent',
      yaml: 'manager: alice',
      expected: {
        manager: 'alice',
        workflowBlockerStoryName: null,
        consoleVisibleAssigneeLogins: null,
      },
    },
  ])('$name', ({ yaml, expected }) => {
    expect(readConsoleProjectSettings(writeConfig(yaml))).toEqual(expected);
  });

  it.each([
    { key: 'workflowBlockerStoryName', yaml: 'workflowBlockerStoryName: [a]' },
  ])('throws and names the key when $key is not a string', ({ key, yaml }) => {
    expect(() => readConsoleProjectSettings(writeConfig(yaml))).toThrow(
      `config key "${key}" must be a string`,
    );
  });

  it.each([{ file: 'acme.config.yaml' }, { file: 'acme.config.yml' }])(
    'finds the $file config file',
    ({ file }) => {
      fs.writeFileSync(path.join(directory, file), 'manager: alice\n');
      expect(consoleProjectConfigPath(directory, 'acme')).toBe(
        path.join(directory, file),
      );
    },
  );

  it('throws and names both paths when the project has no config file', () => {
    expect(() => consoleProjectConfigPath(directory, 'acme')).toThrow(
      `no project config file for acme; tried ${path.join(directory, 'acme.config.yaml')} and ${path.join(directory, 'acme.config.yml')}`,
    );
  });
});
