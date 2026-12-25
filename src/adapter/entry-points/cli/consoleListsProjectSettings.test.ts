import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  consoleListsProjectConfigPath,
  readConsoleListsProjectSettings,
} from './consoleListsProjectSettings';

describe('readConsoleListsProjectSettings', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lists-settings-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeConfig = (content: string): string => {
    const configPath = path.join(dir, 'acme.config.yaml');
    fs.writeFileSync(configPath, content);
    return configPath;
  };

  it.each([
    {
      name: 'reads every setting the console lists use',
      yaml: [
        'manager: alice',
        'workflowBlockerStoryName: Blocked',
        'consoleVisibleAssigneeLogins: [alice, bob]',
        'urlOfStoryView: https://example.com/stories',
        'defaultTaskNameWithOwner: acme/portal',
      ].join('\n'),
      expected: {
        manager: 'alice',
        workflowBlockerStoryName: 'Blocked',
        consoleVisibleAssigneeLogins: ['alice', 'bob'],
        urlOfStoryView: 'https://example.com/stories',
        defaultTaskNameWithOwner: 'acme/portal',
      },
    },
    {
      name: 'gives null for every optional setting that is absent',
      yaml: 'manager: alice',
      expected: {
        manager: 'alice',
        workflowBlockerStoryName: null,
        consoleVisibleAssigneeLogins: null,
        urlOfStoryView: null,
        defaultTaskNameWithOwner: null,
      },
    },
    {
      name: 'gives null for manager when the file omits it',
      yaml: 'urlOfStoryView: https://example.com/stories',
      expected: {
        manager: null,
        workflowBlockerStoryName: null,
        consoleVisibleAssigneeLogins: null,
        urlOfStoryView: 'https://example.com/stories',
        defaultTaskNameWithOwner: null,
      },
    },
  ])('$name', ({ yaml, expected }) => {
    expect(readConsoleListsProjectSettings(writeConfig(yaml))).toEqual(
      expected,
    );
  });

  it.each([
    { key: 'urlOfStoryView', yaml: 'urlOfStoryView: 42' },
    { key: 'workflowBlockerStoryName', yaml: 'workflowBlockerStoryName: [a]' },
    { key: 'defaultTaskNameWithOwner', yaml: 'defaultTaskNameWithOwner: 7' },
  ])('throws and names the key when $key is not a string', ({ key, yaml }) => {
    expect(() => readConsoleListsProjectSettings(writeConfig(yaml))).toThrow(
      `config key "${key}" must be a string`,
    );
  });

  it.each([
    { name: 'yaml', file: 'acme.config.yaml', expected: 'acme.config.yaml' },
    { name: 'yml', file: 'acme.config.yml', expected: 'acme.config.yml' },
  ])('finds the $name config file for the project', ({ file, expected }) => {
    fs.writeFileSync(path.join(dir, file), 'manager: alice\n');
    expect(consoleListsProjectConfigPath(dir, 'acme')).toBe(
      path.join(dir, expected),
    );
  });

  it('throws and names both paths when the project has no config file', () => {
    expect(() => consoleListsProjectConfigPath(dir, 'acme')).toThrow(
      `no project config file for acme; tried ${path.join(dir, 'acme.config.yaml')} and ${path.join(dir, 'acme.config.yml')}`,
    );
  });
});
