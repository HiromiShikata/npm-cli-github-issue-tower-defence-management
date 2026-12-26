import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTdpmConsoleProjectSettingsReader } from './tdpmConsoleProjectSettingsReader';
import { projectReadmeDiskCacheKey } from '../../../../../../entry-points/cli/projectConfig';

const projectUrl = 'https://github.com/users/owner/projects/1';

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
      readmeCacheOf: () => ({
        getSingle: jest.fn(),
        setSingle: jest.fn(),
      }),
      resolveGithubToken: jest.fn().mockReturnValue('github-token'),
      fetchReadme: jest.fn().mockResolvedValue(null),
    });

    return expect(reader.readSettings('UMINO-1')).resolves.toEqual(expected);
  });

  it('returns no settings and warns when the project config is missing', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const reader = createTdpmConsoleProjectSettingsReader({
        consoleProjectConfigDirectory: temporaryDirectory,
        readmeCacheOf: () => ({
          getSingle: jest.fn(),
          setSingle: jest.fn(),
        }),
        resolveGithubToken: jest.fn().mockReturnValue('github-token'),
        fetchReadme: jest.fn(),
      });

      await expect(reader.readSettings('UMINO-1')).resolves.toEqual({});
      expect(warnSpy).toHaveBeenCalledWith(
        'no project config for UMINO-1; project settings fields are omitted',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it.each([
    {
      name: 'parses the configured maximum',
      value: {
        fetchedAtMs: Date.now(),
        readme:
          '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
      },
      fetchedReadme:
        '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
      expected: 12,
    },
    {
      name: 'fetches a missing cache entry',
      value: null,
      fetchedReadme:
        '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
      expected: 12,
    },
    {
      name: 'returns null for a null README',
      value: { fetchedAtMs: Date.now(), readme: null },
      fetchedReadme: null,
      expected: null,
    },
    {
      name: 'returns null when the README has no maximum',
      value: {
        fetchedAtMs: Date.now(),
        readme:
          '<details>\n<summary>config</summary>\nmanager: alice\n</details>',
      },
      fetchedReadme:
        '<details>\n<summary>config</summary>\nmanager: alice\n</details>',
      expected: null,
    },
  ])('$name', async ({ value, fetchedReadme, expected }) => {
    const getSingle = jest
      .fn<Promise<unknown>, [string]>()
      .mockResolvedValue(value);
    const projectUrl = 'https://github.com/users/owner/projects/1';
    const fetchReadme = jest
      .fn()
      .mockImplementation(
        async (
          _projectUrl: string,
          _token: string,
          cacheRepository: { getSingle: (key: string) => unknown },
        ) => {
          await cacheRepository.getSingle(
            projectReadmeDiskCacheKey(projectUrl),
          );
          return fetchedReadme;
        },
      );
    const resolveGithubToken = jest.fn().mockReturnValue('github-token');
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: null,
      readmeCacheOf: () => ({ getSingle, setSingle: jest.fn() }),
      resolveGithubToken,
      fetchReadme,
    });

    await expect(
      reader.readMaximumPreparingIssuesCount('UMINO-1', projectUrl),
    ).resolves.toBe(expected);
    expect(getSingle).toHaveBeenCalledWith(
      projectReadmeDiskCacheKey(projectUrl),
    );
    expect(resolveGithubToken).toHaveBeenCalledWith('owner');
    const setSingleMatcher: unknown = expect.any(Function);
    expect(fetchReadme).toHaveBeenCalledWith(
      projectUrl,
      'github-token',
      expect.objectContaining({
        getSingle,
        setSingle: setSingleMatcher,
      }),
    );
  });

  it('fetches a stale cache entry', async () => {
    const getSingle = jest
      .fn()
      .mockResolvedValue({ fetchedAtMs: 1, readme: 'old' });
    const fetchReadme = jest
      .fn()
      .mockResolvedValue(
        '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
      );
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: null,
      readmeCacheOf: () => ({ getSingle, setSingle: jest.fn() }),
      resolveGithubToken: jest.fn().mockReturnValue('github-token'),
      fetchReadme,
    });

    await expect(
      reader.readMaximumPreparingIssuesCount('UMINO-1', projectUrl),
    ).resolves.toBe(12);
    expect(fetchReadme).toHaveBeenCalled();
  });

  it('rejects when the GitHub token resolver is null', async () => {
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: null,
      readmeCacheOf: () => ({ getSingle: jest.fn(), setSingle: jest.fn() }),
      resolveGithubToken: null,
      fetchReadme: jest.fn(),
    });

    await expect(
      reader.readMaximumPreparingIssuesCount('UMINO-1', projectUrl),
    ).rejects.toThrow('github token is not configured for project UMINO-1');
  });

  it('rejects when the project owner cannot be determined', async () => {
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: null,
      readmeCacheOf: () => ({ getSingle: jest.fn(), setSingle: jest.fn() }),
      resolveGithubToken: jest.fn().mockReturnValue('github-token'),
      fetchReadme: jest.fn(),
    });

    await expect(
      reader.readMaximumPreparingIssuesCount(
        'UMINO-1',
        'https://github.com/not-a-project-url',
      ),
    ).rejects.toThrow(
      'cannot determine project owner from project URL https://github.com/not-a-project-url',
    );
  });

  it('returns null for a README fetch failure', async () => {
    const fetchError = new Error('README fetch failed');
    const reader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: null,
      readmeCacheOf: () => ({ getSingle: jest.fn(), setSingle: jest.fn() }),
      resolveGithubToken: jest.fn().mockReturnValue('github-token'),
      fetchReadme: jest.fn().mockRejectedValue(fetchError),
    });

    await expect(
      reader.readMaximumPreparingIssuesCount('UMINO-1', projectUrl),
    ).resolves.toBeNull();
  });

  it('warns when a README fetch fails', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const reader = createTdpmConsoleProjectSettingsReader({
        consoleProjectConfigDirectory: null,
        readmeCacheOf: () => ({ getSingle: jest.fn(), setSingle: jest.fn() }),
        resolveGithubToken: jest.fn().mockReturnValue('github-token'),
        fetchReadme: jest
          .fn()
          .mockRejectedValue(new Error('README fetch failed')),
      });

      await expect(
        reader.readMaximumPreparingIssuesCount('UMINO-1', projectUrl),
      ).resolves.toBeNull();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
