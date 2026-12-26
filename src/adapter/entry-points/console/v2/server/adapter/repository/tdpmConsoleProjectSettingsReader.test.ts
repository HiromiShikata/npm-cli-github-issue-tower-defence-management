import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTdpmConsoleProjectSettingsReader } from './tdpmConsoleProjectSettingsReader';
import { projectReadmeDiskCacheKey } from '../../../../../../entry-points/cli/projectConfig';

describe('createTdpmConsoleProjectSettingsReader', () => {
  let temporaryDirectory: string;

  beforeEach(() => {
    temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-v2-project-settings-'),
    );
  });

  afterEach(() => {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  const writeConfig = (contents: string): void => {
    fs.writeFileSync(
      path.join(temporaryDirectory, 'UMINO-1.config.yaml'),
      contents,
    );
  };

  it.each([
    {
      name: 'reads configured settings',
      contents: [
        'manager: alice',
        'consoleVisibleAssigneeLogins: [alice, bob]',
        'workflowBlockerStoryName: Blocked',
      ].join('\n'),
      expected: {
        assigneeLogin: 'alice',
        visibleAssigneeLogins: ['alice', 'bob'],
        workflowBlockerStoryName: 'Blocked',
      },
    },
    {
      name: 'omits absent optional settings and preserves null workflow blocker',
      contents: 'urlOfStoryView: https://example.test/stories',
      expected: { workflowBlockerStoryName: null },
    },
  ])('$name', ({ contents, expected }) => {
    writeConfig(contents);
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: temporaryDirectory,
      readmeCacheOf: () => ({ getSingle: jest.fn() }),
    });

    return expect(reader.readSettings('UMINO-1')).resolves.toEqual(expected);
  });

  it('returns no settings when the config directory is absent', async () => {
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: null,
      readmeCacheOf: () => ({ getSingle: jest.fn() }),
    });

    await expect(reader.readSettings('UMINO-1')).resolves.toEqual({});
  });

  it('propagates a missing project config error', async () => {
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: temporaryDirectory,
      readmeCacheOf: () => ({ getSingle: jest.fn() }),
    });

    await expect(reader.readSettings('UMINO-1')).rejects.toThrow();
  });

  it.each([
    {
      name: 'parses the configured maximum',
      value: {
        fetchedAtMs: 1,
        readme:
          '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
      },
      expected: 12,
    },
    { name: 'returns null for no entry', value: null, expected: null },
    {
      name: 'returns null for a null README',
      value: { fetchedAtMs: 1, readme: null },
      expected: null,
    },
    {
      name: 'returns null when the README has no maximum',
      value: {
        fetchedAtMs: 1,
        readme:
          '<details>\n<summary>config</summary>\nmanager: alice\n</details>',
      },
      expected: null,
    },
  ])('$name', async ({ value, expected }) => {
    const getSingle = jest.fn().mockResolvedValue(value);
    const projectUrl = 'https://github.com/users/owner/projects/1';
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: null,
      readmeCacheOf: () => ({ getSingle }),
    });

    await expect(
      reader.readMaximumPreparingIssuesCount('UMINO-1', projectUrl),
    ).resolves.toBe(expected);
    expect(getSingle).toHaveBeenCalledWith(
      projectReadmeDiskCacheKey(projectUrl),
    );
  });
});
