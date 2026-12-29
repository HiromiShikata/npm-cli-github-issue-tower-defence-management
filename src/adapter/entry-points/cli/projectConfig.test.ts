import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import { isTransientApiError } from '../../../domain/usecases/isTransientApiError';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  type ConfigFile,
  loadConfigFile,
  mergeConfigs,
  parseProjectReadmeConfig,
  setProjectReadmeMaxPreparingIssuesCount,
  fetchProjectReadme,
  updateProjectV2Readme,
  fetchProjectReadmeWithCache,
  PROJECT_README_CACHE_TTL_MS,
  resetProjectReadmeInMemoryCacheForTesting,
  projectReadmeDiskCacheKey,
  isProjectReadmeDiskCache,
} from './projectConfig';

describe('project README disk cache helpers', () => {
  it.each([
    ['https://github.com/users/owner/projects/7', 'projectReadme/v3/owner/7'],
    ['https://github.com/orgs/acme/projects/12', 'projectReadme/v3/acme/12'],
  ])('builds the cache key for %s', (projectUrl, expectedKey) => {
    expect(projectReadmeDiskCacheKey(projectUrl)).toBe(expectedKey);
  });

  it.each([
    [{ fetchedAtMs: 1, readme: null }, true],
    [{ fetchedAtMs: 1, readme: 'x' }, true],
    [null, false],
    [{ readme: 'x' }, false],
    [{ fetchedAtMs: '1', readme: 'x' }, false],
  ])('guards %j as %s', (value, expected) => {
    expect(isProjectReadmeDiskCache(value)).toBe(expected);
  });
});

describe('loadConfigFile disks', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-config-disks-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeConfig = (content: string): string => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  it('parses a disks list of title and mountpoint pairs', () => {
    const filePath = writeConfig(
      [
        "projectName: 'demo'",
        'disks:',
        "  - title: 'D'",
        "    mountpoint: '/'",
        "  - title: 'S'",
        "    mountpoint: '/mountpoint-secondary'",
      ].join('\n'),
    );
    expect(loadConfigFile(filePath).disks).toEqual([
      { title: 'D', mountpoint: '/' },
      { title: 'S', mountpoint: '/mountpoint-secondary' },
    ]);
  });

  it('yields undefined disks when the key is absent', () => {
    const filePath = writeConfig("projectName: 'demo'\n");
    expect(loadConfigFile(filePath).disks).toBeUndefined();
  });

  it('yields undefined disks when an entry is missing required fields', () => {
    const filePath = writeConfig(
      ['disks:', "  - title: 'D'"].join('\n') + '\n',
    );
    expect(loadConfigFile(filePath).disks).toBeUndefined();
  });
});

describe('mergeConfigs disks', () => {
  it('prefers cli override disks over the config file disks', () => {
    const merged = mergeConfigs(
      { disks: [{ title: 'D', mountpoint: '/' }] },
      { disks: [{ title: 'C', mountpoint: '/cli' }] },
      {},
    );
    expect(merged.disks).toEqual([{ title: 'C', mountpoint: '/cli' }]);
  });

  it('falls back to the config file disks when no cli override is present', () => {
    const merged = mergeConfigs(
      { disks: [{ title: 'D', mountpoint: '/' }] },
      {},
      {},
    );
    expect(merged.disks).toEqual([{ title: 'D', mountpoint: '/' }]);
  });

  it('yields undefined disks when neither source provides them', () => {
    expect(mergeConfigs({}, {}, {}).disks).toBeUndefined();
  });
});

describe('parseProjectReadmeConfig labelsNotRequiringPullRequest', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;

  it('returns labelsNotRequiringPullRequest from the README config section', () => {
    const readme = makeReadme(
      'labelsNotRequiringPullRequest:\n  - chore\n  - accounting\n',
    );
    const result = parseProjectReadmeConfig(readme);
    expect(result.labelsNotRequiringPullRequest).toEqual([
      'chore',
      'accounting',
    ]);
  });

  it('does not emit a warning for labelsNotRequiringPullRequest', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const readme = makeReadme('labelsNotRequiringPullRequest:\n  - chore\n');
    parseProjectReadmeConfig(readme, 'https://example.com/project');
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('labelsNotRequiringPullRequest'),
    );
    warnSpy.mockRestore();
  });

  it('yields undefined labelsNotRequiringPullRequest when the key is absent', () => {
    const readme = makeReadme('defaultAgentName: impl\n');
    expect(
      parseProjectReadmeConfig(readme).labelsNotRequiringPullRequest,
    ).toBeUndefined();
  });
});

describe('parseProjectReadmeConfig labelsAsLlmAgentName', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;

  it('returns labelsAsLlmAgentName from the README config section', () => {
    const readme = makeReadme(
      'labelsAsLlmAgentName:\n  - chore\n  - accounting\n',
    );
    const result = parseProjectReadmeConfig(readme);
    expect(result.labelsAsLlmAgentName).toEqual(['chore', 'accounting']);
  });

  it('does not emit a warning for labelsAsLlmAgentName', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const readme = makeReadme('labelsAsLlmAgentName:\n  - chore\n');
    parseProjectReadmeConfig(readme, 'https://example.com/project');
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('labelsAsLlmAgentName'),
    );
    warnSpy.mockRestore();
  });

  it('yields undefined labelsAsLlmAgentName when the key is absent', () => {
    const readme = makeReadme('defaultAgentName: impl\n');
    expect(
      parseProjectReadmeConfig(readme).labelsAsLlmAgentName,
    ).toBeUndefined();
  });
});

describe('loadConfigFile consoleDataOutputDir', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-data-output-dir-'),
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

  it('parses consoleDataOutputDir from the config file', () => {
    const filePath = writeConfig(
      "projectName: 'demo'\nconsoleDataOutputDir: '/tmp/console-data'\n",
    );
    expect(loadConfigFile(filePath).consoleDataOutputDir).toBe(
      '/tmp/console-data',
    );
  });

  it('yields undefined consoleDataOutputDir when the key is absent', () => {
    const filePath = writeConfig("projectName: 'demo'\n");
    expect(loadConfigFile(filePath).consoleDataOutputDir).toBeUndefined();
  });
});

describe('loadConfigFile ignores removed dashboardOnlyConsoleAccessToken key', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-removed-dashboard-only-key-'),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('loads the file without throwing and does not expose the key', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(
      filePath,
      "projectName: 'demo'\nconsoleAccessToken: 'current-token'\ndashboardOnlyConsoleAccessToken: 'dashboard-token'\n",
    );
    const config = loadConfigFile(filePath);
    expect(config.consoleAccessToken).toBe('current-token');
    expect('dashboardOnlyConsoleAccessToken' in config).toBe(false);
  });
});

describe('loadConfigFile consoleAccessToken', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-access-token-'),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('parses consoleAccessToken from the config file', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(
      filePath,
      "projectName: 'demo'\nconsoleAccessToken: 'token-abc'\n",
    );

    expect(loadConfigFile(filePath).consoleAccessToken).toBe('token-abc');
  });

  it('parses previous console access token settings from the config file', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(
      filePath,
      [
        "projectName: 'demo'",
        "previousConsoleAccessToken: 'previous-token'",
        "previousConsoleAccessTokenExpiresAt: '2026-12-01T00:00:00.000Z'",
      ].join('\n'),
    );

    expect(loadConfigFile(filePath)).toEqual(
      expect.objectContaining({
        previousConsoleAccessToken: 'previous-token',
        previousConsoleAccessTokenExpiresAt: '2026-12-01T00:00:00.000Z',
      }),
    );
  });
});

describe('loadConfigFile previousConsoleAccessTokens', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-access-tokens-'),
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

  it('parses previousConsoleAccessTokens from the config file', () => {
    const filePath = writeConfig(
      [
        "projectName: 'demo'",
        'previousConsoleAccessTokens:',
        '  - token: previous-token-1',
        "    expiresAt: '2026-12-01T00:00:00.000Z'",
        '  - token: previous-token-2',
        "    expiresAt: '2026-12-02T00:00:00.000Z'",
      ].join('\n'),
    );

    expect(loadConfigFile(filePath).previousConsoleAccessTokens).toEqual([
      {
        token: 'previous-token-1',
        expiresAt: '2026-12-01T00:00:00.000Z',
      },
      {
        token: 'previous-token-2',
        expiresAt: '2026-12-02T00:00:00.000Z',
      },
    ]);
  });

  it('yields undefined when previousConsoleAccessTokens is absent', () => {
    const filePath = writeConfig("projectName: 'demo'\n");

    expect(
      loadConfigFile(filePath).previousConsoleAccessTokens,
    ).toBeUndefined();
  });

  it.each([
    {
      name: 'an entry without a token',
      value: [
        'previousConsoleAccessTokens:',
        '  - token: valid-token',
        "    expiresAt: '2026-12-01T00:00:00.000Z'",
        '  - expiresAt: 2026-12-02T00:00:00.000Z',
      ].join('\n'),
      expected: [
        {
          token: 'valid-token',
          expiresAt: '2026-12-01T00:00:00.000Z',
        },
        { token: undefined, expiresAt: '2026-12-02T00:00:00.000Z' },
      ],
    },
    {
      name: 'an entry without an expiry',
      value: [
        'previousConsoleAccessTokens:',
        '  - token: valid-token',
        "    expiresAt: '2026-12-01T00:00:00.000Z'",
        '  - token: malformed-token',
      ].join('\n'),
      expected: [
        {
          token: 'valid-token',
          expiresAt: '2026-12-01T00:00:00.000Z',
        },
        { token: 'malformed-token', expiresAt: undefined },
      ],
    },
    {
      name: 'a non-object entry',
      value: [
        'previousConsoleAccessTokens:',
        '  - token: valid-token',
        "    expiresAt: '2026-12-01T00:00:00.000Z'",
        '  - malformed-entry',
      ].join('\n'),
      expected: [
        {
          token: 'valid-token',
          expiresAt: '2026-12-01T00:00:00.000Z',
        },
        { token: undefined, expiresAt: undefined },
      ],
    },
    {
      name: 'a non-array value',
      value: 'previousConsoleAccessTokens: not-an-array',
      expected: [{ token: undefined, expiresAt: undefined }],
    },
  ])(
    '$name keeps valid entries and exposes the malformed entry fields',
    ({ value, expected }) => {
      const filePath = writeConfig(`projectName: 'demo'\n${value}\n`);

      expect(loadConfigFile(filePath).previousConsoleAccessTokens).toEqual(
        expected,
      );
    },
  );
});

describe('loadConfigFile consoleTimeTrackingSelection', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-time-tracking-selection-'),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('parses the exact consoleTimeTrackingSelection shape', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(
      filePath,
      [
        "projectName: 'demo'",
        'consoleTimeTrackingSelection:',
        "  endpointUrl: 'endpoint'",
        "  apiKey: 'test-key'",
        '  unchangedPjcodes:',
        '    - alpha',
        '    - beta',
      ].join('\n'),
    );

    expect(loadConfigFile(filePath).consoleTimeTrackingSelection).toEqual({
      endpointUrl: 'endpoint',
      apiKey: 'test-key',
      unchangedPjcodes: ['alpha', 'beta'],
    });
  });

  it.each([
    {
      name: 'endpointUrl is missing',
      content: "consoleTimeTrackingSelection:\n  apiKey: 'test-key'\n",
    },
    {
      name: 'apiKey is not a string',
      content:
        "consoleTimeTrackingSelection:\n  endpointUrl: 'endpoint'\n  apiKey: 1\n",
    },
    {
      name: 'unchangedPjcodes contains a non-string',
      content:
        "consoleTimeTrackingSelection:\n  endpointUrl: 'endpoint'\n  apiKey: 'test-key'\n  unchangedPjcodes:\n    - 1\n",
    },
  ])('omits the setting when $name', ({ content }) => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, content);

    expect(
      loadConfigFile(filePath).consoleTimeTrackingSelection,
    ).toBeUndefined();
  });
});

describe('parseProjectReadmeConfig consoleDataOutputDir', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;

  it('warns that consoleDataOutputDir is unknown in the README and omits it from the parse result', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const readme = makeReadme("consoleDataOutputDir: '/tmp/console-data'\n");
    const result = parseProjectReadmeConfig(
      readme,
      'https://example.com/project',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      'Unknown key "consoleDataOutputDir" in project README config section (project URL: https://example.com/project)',
    );
    expect(Object.keys(result)).not.toContain('consoleDataOutputDir');
    warnSpy.mockRestore();
  });

  it('yields undefined consoleDataOutputDir when the key is absent', () => {
    const readme = makeReadme('defaultAgentName: impl\n');
    expect(parseProjectReadmeConfig(readme)).not.toHaveProperty(
      'consoleDataOutputDir',
    );
  });
});

const returnedKeys = (result: object): string[] =>
  Object.entries(result)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);

describe('parseProjectReadmeConfig defaultAgentName', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;

  it('warns that defaultAgentName is unknown in the README and omits it from the parse result', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const readme = makeReadme('defaultAgentName: readme-agent\n');
    const result = parseProjectReadmeConfig(
      readme,
      'https://example.com/project',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      'Unknown key "defaultAgentName" in project README config section (project URL: https://example.com/project)',
    );
    expect(returnedKeys(result)).not.toContain('defaultAgentName');
    warnSpy.mockRestore();
  });

  it('yields no defaultAgentName when the README does not set the key', () => {
    const readme = makeReadme('developerAgentNames:\n  - my-developer\n');
    expect(returnedKeys(parseProjectReadmeConfig(readme))).not.toContain(
      'defaultAgentName',
    );
  });
});

describe('parseProjectReadmeConfig defaultLlmModelName', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;

  it('warns that defaultLlmModelName is unknown in the README and omits it from the parse result', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const readme = makeReadme('defaultLlmModelName: readme-model\n');
    const result = parseProjectReadmeConfig(
      readme,
      'https://example.com/project',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      'Unknown key "defaultLlmModelName" in project README config section (project URL: https://example.com/project)',
    );
    expect(returnedKeys(result)).not.toContain('defaultLlmModelName');
    warnSpy.mockRestore();
  });

  it('yields no defaultLlmModelName when the README does not set the key', () => {
    const readme = makeReadme('developerAgentNames:\n  - my-developer\n');
    expect(returnedKeys(parseProjectReadmeConfig(readme))).not.toContain(
      'defaultLlmModelName',
    );
  });
});

describe('loadConfigFile consoleGithubTokenFileDir', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-github-token-file-dir-'),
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

  it('parses consoleGithubTokenFileDir from the config file', () => {
    const filePath = writeConfig(
      "projectName: 'demo'\nconsoleGithubTokenFileDir: '/home/user/.config/tdpm'\n",
    );
    expect(loadConfigFile(filePath).consoleGithubTokenFileDir).toBe(
      '/home/user/.config/tdpm',
    );
  });

  it('yields undefined consoleGithubTokenFileDir when the key is absent', () => {
    const filePath = writeConfig("projectName: 'demo'\n");
    expect(loadConfigFile(filePath).consoleGithubTokenFileDir).toBeUndefined();
  });
});

describe('mergeConfigs consoleGithubTokenFileDir', () => {
  it('prefers the cli override consoleGithubTokenFileDir over the config file value', () => {
    const merged = mergeConfigs(
      { consoleGithubTokenFileDir: '/config-dir' },
      { consoleGithubTokenFileDir: '/cli-dir' },
      {},
    );
    expect(merged.consoleGithubTokenFileDir).toBe('/cli-dir');
  });

  it('falls back to the config file consoleGithubTokenFileDir when no cli override is present', () => {
    const merged = mergeConfigs(
      { consoleGithubTokenFileDir: '/config-dir' },
      {},
      {},
    );
    expect(merged.consoleGithubTokenFileDir).toBe('/config-dir');
  });

  it('yields undefined consoleGithubTokenFileDir when neither source provides it', () => {
    expect(mergeConfigs({}, {}, {}).consoleGithubTokenFileDir).toBeUndefined();
  });
});

describe('loadConfigFile consoleProjectConfigDirectory', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-project-config-dir-'),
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

  it('parses consoleProjectConfigDirectory from the config file', () => {
    const filePath = writeConfig(
      "projectName: 'demo'\nconsoleProjectConfigDirectory: '/home/user/.config/tdpm/project-configs'\n",
    );
    expect(loadConfigFile(filePath).consoleProjectConfigDirectory).toBe(
      '/home/user/.config/tdpm/project-configs',
    );
  });

  it('yields undefined consoleProjectConfigDirectory when the key is absent', () => {
    const filePath = writeConfig("projectName: 'demo'\n");
    expect(
      loadConfigFile(filePath).consoleProjectConfigDirectory,
    ).toBeUndefined();
  });
});

describe('mergeConfigs consoleProjectConfigDirectory', () => {
  it('prefers the cli override consoleProjectConfigDirectory over the config file value', () => {
    const merged = mergeConfigs(
      { consoleProjectConfigDirectory: '/config-dir' },
      { consoleProjectConfigDirectory: '/cli-dir' },
      {},
    );
    expect(merged.consoleProjectConfigDirectory).toBe('/cli-dir');
  });

  it('falls back to the config file consoleProjectConfigDirectory when no cli override is present', () => {
    const merged = mergeConfigs(
      { consoleProjectConfigDirectory: '/config-dir' },
      {},
      {},
    );
    expect(merged.consoleProjectConfigDirectory).toBe('/config-dir');
  });

  it('yields undefined consoleProjectConfigDirectory when neither source provides it', () => {
    expect(
      mergeConfigs({}, {}, {}).consoleProjectConfigDirectory,
    ).toBeUndefined();
  });
});

describe('loadConfigFile consoleGithubTokens', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-github-tokens-'),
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

  it('parses consoleGithubTokens map from the config file', () => {
    const filePath = writeConfig(
      "projectName: 'demo'\nconsoleGithubTokens:\n  acme: 'token-abc'\n  other: 'token-xyz'\n",
    );
    expect(loadConfigFile(filePath).consoleGithubTokens).toEqual({
      acme: 'token-abc',
      other: 'token-xyz',
    });
  });

  it('yields undefined consoleGithubTokens when the key is absent', () => {
    const filePath = writeConfig("projectName: 'demo'\n");
    expect(loadConfigFile(filePath).consoleGithubTokens).toBeUndefined();
  });

  it('yields undefined consoleGithubTokens when an entry is not a string or the value is a list', () => {
    const invalidTokenCases: { name: string; content: string }[] = [
      {
        name: 'an entry that is not a string',
        content: [
          'consoleGithubTokens:',
          "  acme: 'token-abc'",
          '  other: 123',
        ].join('\n'),
      },
      {
        name: 'a list',
        content: ['consoleGithubTokens:', "  - 'token-abc'"].join('\n'),
      },
    ];

    const observed = invalidTokenCases.map((invalidTokenCase) => ({
      name: invalidTokenCase.name,
      consoleGithubTokens: loadConfigFile(writeConfig(invalidTokenCase.content))
        .consoleGithubTokens,
    }));

    expect(observed).toEqual(
      invalidTokenCases.map((invalidTokenCase) => ({
        name: invalidTokenCase.name,
        consoleGithubTokens: undefined,
      })),
    );
  });
});

describe('loadConfigFile consoleProjects', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-projects-'),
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

  it('parses the consoleProjects map and yields undefined when it is absent, a list, or holds an entry that is not a string', () => {
    const consoleProjectsCases: {
      name: string;
      content: string;
      expectedConsoleProjects: Record<string, string> | undefined;
    }[] = [
      {
        name: 'a map of project urls',
        content: [
          'consoleProjects:',
          "  umino: 'https://github.com/users/HiromiShikata/projects/1'",
          "  acme: 'https://github.com/orgs/acme-labs/projects/2'",
        ].join('\n'),
        expectedConsoleProjects: {
          umino: 'https://github.com/users/HiromiShikata/projects/1',
          acme: 'https://github.com/orgs/acme-labs/projects/2',
        },
      },
      {
        name: 'absent',
        content: "projectName: 'demo'\n",
        expectedConsoleProjects: undefined,
      },
      {
        name: 'a list',
        content: [
          'consoleProjects:',
          "  - 'https://github.com/users/HiromiShikata/projects/1'",
        ].join('\n'),
        expectedConsoleProjects: undefined,
      },
      {
        name: 'an entry that is not a string',
        content: [
          'consoleProjects:',
          "  umino: 'https://github.com/users/HiromiShikata/projects/1'",
          '  acme: 2',
        ].join('\n'),
        expectedConsoleProjects: undefined,
      },
    ];

    const observed = consoleProjectsCases.map((consoleProjectsCase) => ({
      name: consoleProjectsCase.name,
      consoleProjects: loadConfigFile(writeConfig(consoleProjectsCase.content))
        .consoleProjects,
    }));

    expect(observed).toEqual(
      consoleProjectsCases.map((consoleProjectsCase) => ({
        name: consoleProjectsCase.name,
        consoleProjects: consoleProjectsCase.expectedConsoleProjects,
      })),
    );
  });
});

const UNRESOLVED_TAG_CONFIG_CONTENT =
  'consoleProjects:\n  umino: https://github.com/orgs/org-a/projects/1\nconsoleGithubTokens:\n  umino: !foo FAKE_SECRET_VALUE_123\n';
const FAKE_SECRET_VALUE = 'FAKE_SECRET_VALUE_123';
const YAML_WARNING_NAME = 'YAMLWarning';

describe('loadConfigFile unresolved YAML tag', () => {
  let dir: string;
  let emitWarningSpy: jest.SpyInstance;
  let stderrWriteSpy: jest.SpyInstance;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-unresolved-tag-'),
    );
    emitWarningSpy = jest
      .spyOn(process, 'emitWarning')
      .mockImplementation(() => undefined);
    stderrWriteSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
  });

  afterEach(() => {
    emitWarningSpy.mockRestore();
    stderrWriteSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns the consoleGithubTokens key and writes no YAML warning or token value to stderr', async () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, UNRESOLVED_TAG_CONFIG_CONTENT);

    const config = loadConfigFile(filePath);
    await new Promise((resolve) => setImmediate(resolve));

    const stderrText = stderrWriteSpy.mock.calls
      .map(([chunk]) => String(chunk))
      .join('');
    const warningTextsWithLeak = emitWarningSpy.mock.calls
      .map(([warning]) => String(warning))
      .filter(
        (text) =>
          text.includes(YAML_WARNING_NAME) || text.includes(FAKE_SECRET_VALUE),
      );

    expect(config.consoleGithubTokens).toHaveProperty(['umino']);
    expect(stderrText).not.toContain(FAKE_SECRET_VALUE);
    expect(stderrText).not.toContain(YAML_WARNING_NAME);
    expect(warningTextsWithLeak).toEqual([]);
  });

  it('writes one line per YAML warning with its code and position and no token value to stderr', async () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, UNRESOLVED_TAG_CONFIG_CONTENT);
    const yamlWarningPositionText = 'TAG_RESOLVE_FAILED at line 4, column 10';

    loadConfigFile(filePath);
    await new Promise((resolve) => setImmediate(resolve));

    const stderrText = stderrWriteSpy.mock.calls
      .map(([chunk]) => String(chunk))
      .join('');
    const warningLines = stderrText
      .split('\n')
      .filter((line) => line.includes(yamlWarningPositionText));

    expect(warningLines).toHaveLength(1);
    expect(stderrText).not.toContain(FAKE_SECRET_VALUE);
    expect(stderrText).not.toContain(YAML_WARNING_NAME);
  });

  it('writes only the warning code to stderr for a YAML warning without a position', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, '{}\n');
    const parsedDocument = YAML.parseDocument('{}\n');
    parsedDocument.warnings.push(
      new YAML.YAMLWarning(
        [0, 1],
        'TAG_RESOLVE_FAILED',
        'Unresolved tag: !foo',
      ),
    );
    const parseDocumentSpy = jest
      .spyOn(YAML, 'parseDocument')
      .mockReturnValueOnce(parsedDocument);

    try {
      loadConfigFile(filePath);
    } finally {
      parseDocumentSpy.mockRestore();
    }

    const stderrChunks = stderrWriteSpy.mock.calls.map(([chunk]) =>
      String(chunk),
    );
    expect(stderrChunks).toEqual(['Config file warning: TAG_RESOLVE_FAILED\n']);
  });
});

const YAML_SYNTAX_ERROR_CONFIG_CONTENT =
  'consoleProjects: {umino: https://example.com';
const YAML_TOKEN_SYNTAX_ERROR_CONFIG_CONTENT =
  'consoleGithubTokens:\n  umino: "FAKE_SECRET_VALUE_123\n';

const readYamlSyntaxErrorPosition = (content: string) => {
  const parseError = YAML.parseDocument(content).errors[0];
  const start = parseError.linePos?.[0];
  if (start === undefined) {
    throw new Error('parser reported no position for the syntax error');
  }
  return { code: parseError.code, line: start.line, column: start.col };
};

const spyCallsText = (spy: jest.SpyInstance): string =>
  spy.mock.calls.map(([chunk]) => String(chunk)).join('');

const expectedYamlSyntaxErrorLogMessage = (
  filePath: string,
  position: { code: string; line: number; column: number },
): string =>
  `Failed to load configuration file "${filePath}": ${position.code} at line ${position.line}, column ${position.column}`;

describe('loadConfigFile YAML syntax error', () => {
  let dir: string;
  let consoleErrorSpy: jest.SpyInstance;
  let consoleLogSpy: jest.SpyInstance;
  let stdoutWriteSpy: jest.SpyInstance;
  let stderrWriteSpy: jest.SpyInstance;
  let processExitSpy: jest.SpyInstance;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-yaml-syntax-error-'),
    );
    consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    stdoutWriteSpy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    stderrWriteSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    processExitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    consoleLogSpy.mockRestore();
    stdoutWriteSpy.mockRestore();
    stderrWriteSpy.mockRestore();
    processExitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('throws for a YAML syntax error and logs only the error code and position', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, YAML_SYNTAX_ERROR_CONFIG_CONTENT);
    const expectedLogMessage = expectedYamlSyntaxErrorLogMessage(
      filePath,
      readYamlSyntaxErrorPosition(YAML_SYNTAX_ERROR_CONFIG_CONTENT),
    );

    expect(() => loadConfigFile(filePath)).toThrow('process.exit called');

    const loggedText = consoleErrorSpy.mock.calls
      .map(([message]) => String(message))
      .join('');
    expect(processExitSpy).toHaveBeenCalledWith(1);
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    expect(loggedText).toBe(expectedLogMessage);
  });

  it('logs the error code and position for a syntax error on a token line without echoing the token or source text', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, YAML_TOKEN_SYNTAX_ERROR_CONFIG_CONTENT);
    const expectedLogMessage = expectedYamlSyntaxErrorLogMessage(
      filePath,
      readYamlSyntaxErrorPosition(YAML_TOKEN_SYNTAX_ERROR_CONFIG_CONTENT),
    );

    expect(() => loadConfigFile(filePath)).toThrow('process.exit called');

    const loggedText = consoleErrorSpy.mock.calls
      .map(([message]) => String(message))
      .join('');
    const outputText = [
      consoleErrorSpy,
      consoleLogSpy,
      stdoutWriteSpy,
      stderrWriteSpy,
    ]
      .map(spyCallsText)
      .join('');
    expect(processExitSpy).toHaveBeenCalledWith(1);
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    expect(loggedText).toBe(expectedLogMessage);
    expect(outputText).not.toContain('FAKE_SECRET_VALUE_123');
    expect(outputText).not.toContain('umino: "FAKE_SECRET_VALUE_123');
    expect(outputText).not.toContain('^');
    expect(outputText).not.toContain('\n');
  });

  it('logs the error code alone for a YAML syntax error without a position', () => {
    const filePath = path.join(dir, 'config.yml');
    fs.writeFileSync(filePath, '{}\n');
    const parsedDocument = YAML.parseDocument('{}\n');
    parsedDocument.errors.push(
      new YAML.YAMLParseError([0, 1], 'MISSING_CHAR', 'Unclosed quote'),
    );
    const parseDocumentSpy = jest
      .spyOn(YAML, 'parseDocument')
      .mockReturnValueOnce(parsedDocument);

    try {
      expect(() => loadConfigFile(filePath)).toThrow('process.exit called');
    } finally {
      parseDocumentSpy.mockRestore();
    }

    expect(processExitSpy).toHaveBeenCalledWith(1);
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      `Failed to load configuration file "${filePath}": MISSING_CHAR`,
    );
  });
});

describe('mergeConfigs consoleGithubTokens', () => {
  it('prefers the cli override consoleGithubTokens over the config file value', () => {
    const merged = mergeConfigs(
      { consoleGithubTokens: { acme: 'config-token' } },
      { consoleGithubTokens: { acme: 'cli-token' } },
      {},
    );
    expect(merged.consoleGithubTokens).toEqual({ acme: 'cli-token' });
  });

  it('falls back to the config file consoleGithubTokens when no cli override is present', () => {
    const merged = mergeConfigs(
      { consoleGithubTokens: { acme: 'config-token' } },
      {},
      {},
    );
    expect(merged.consoleGithubTokens).toEqual({ acme: 'config-token' });
  });

  it('yields undefined consoleGithubTokens when neither source provides it', () => {
    expect(mergeConfigs({}, {}, {}).consoleGithubTokens).toBeUndefined();
  });
});

describe('loadConfigFile developerAgentNames', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-developer-agent-names-'),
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

  it('parses developerAgentNames array from the config file', () => {
    const filePath = writeConfig(
      "projectName: 'demo'\ndeveloperAgentNames:\n  - my-developer\n  - second-developer\n",
    );
    expect(loadConfigFile(filePath).developerAgentNames).toEqual([
      'my-developer',
      'second-developer',
    ]);
  });

  it('parses legacy developerAgentName string from the config file and wraps it in an array', () => {
    const filePath = writeConfig(
      "projectName: 'demo'\ndeveloperAgentName: 'my-developer'\n",
    );
    expect(loadConfigFile(filePath).developerAgentNames).toEqual([
      'my-developer',
    ]);
  });

  it('yields undefined developerAgentNames when neither key is present', () => {
    const filePath = writeConfig("projectName: 'demo'\n");
    expect(loadConfigFile(filePath).developerAgentNames).toBeUndefined();
  });
});

describe('parseProjectReadmeConfig developerAgentNames', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;

  it('returns developerAgentNames array from the README config section', () => {
    const readme = makeReadme(
      'developerAgentNames:\n  - my-developer\n  - second-developer\n',
    );
    const result = parseProjectReadmeConfig(readme);
    expect(result.developerAgentNames).toEqual([
      'my-developer',
      'second-developer',
    ]);
  });

  it('returns developerAgentNames from legacy developerAgentName string in README config', () => {
    const readme = makeReadme("developerAgentName: 'my-developer'\n");
    const result = parseProjectReadmeConfig(readme);
    expect(result.developerAgentNames).toEqual(['my-developer']);
  });

  it('does not emit a warning for developerAgentName or developerAgentNames', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const readme = makeReadme("developerAgentName: 'my-developer'\n");
    parseProjectReadmeConfig(readme, 'https://example.com/project');
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('developerAgentName'),
    );
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('developerAgentNames'),
    );
    warnSpy.mockRestore();
  });

  it('yields undefined developerAgentNames when neither key is present', () => {
    const readme = makeReadme('defaultAgentName: impl\n');
    expect(
      parseProjectReadmeConfig(readme).developerAgentNames,
    ).toBeUndefined();
  });
});

const makeReadmeWith = (yaml: string): string =>
  `# Project\n<details>\n<summary>config</summary>\n${yaml}\n</details>\n`;

describe('setProjectReadmeMaxPreparingIssuesCount', () => {
  it('sets maximumPreparingIssuesCount in an existing config block', () => {
    const readme = makeReadmeWith('maximumPreparingIssuesCount: 3\n');
    const result = setProjectReadmeMaxPreparingIssuesCount(readme, 7);
    expect(parseProjectReadmeConfig(result).maximumPreparingIssuesCount).toBe(
      7,
    );
  });

  it('adds maximumPreparingIssuesCount when the key is absent', () => {
    const readme = makeReadmeWith('defaultAgentName: impl\n');
    const result = setProjectReadmeMaxPreparingIssuesCount(readme, 5);
    expect(parseProjectReadmeConfig(result).maximumPreparingIssuesCount).toBe(
      5,
    );
  });

  it('preserves existing config keys when updating', () => {
    const readme = makeReadmeWith(
      'defaultAgentName: impl\nmaximumPreparingIssuesCount: 3\n',
    );
    const result = setProjectReadmeMaxPreparingIssuesCount(readme, 10);
    const config = parseProjectReadmeConfig(result);
    expect(config.maximumPreparingIssuesCount).toBe(10);
    expect(result).toContain('defaultAgentName: impl');
  });

  it('appends a new config block when none exists', () => {
    const readme = '# Project\nSome description.\n';
    const result = setProjectReadmeMaxPreparingIssuesCount(readme, 4);
    expect(parseProjectReadmeConfig(result).maximumPreparingIssuesCount).toBe(
      4,
    );
  });
});

describe('loadConfigFile githubAppPrivateKeyPaths', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-github-app-keys-'),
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

  it('yields undefined when githubAppPrivateKeyPaths is absent', () => {
    const filePath = writeConfig("projectName: 'demo'\n");
    expect(loadConfigFile(filePath).githubAppPrivateKeyPaths).toBeUndefined();
  });

  it('parses a list of GitHub App private key paths', () => {
    const filePath = writeConfig(
      [
        "projectName: 'demo'",
        'githubAppPrivateKeyPaths:',
        "  - '/home/hiromi/.config/secretary/creds/hs-bot-gh-app-private-key.pem'",
      ].join('\n'),
    );
    expect(loadConfigFile(filePath).githubAppPrivateKeyPaths).toEqual([
      '/home/hiromi/.config/secretary/creds/hs-bot-gh-app-private-key.pem',
    ]);
  });

  it('yields undefined when githubAppPrivateKeyPaths contains a non-string entry', () => {
    const filePath = writeConfig(
      ['githubAppPrivateKeyPaths:', '  - 123'].join('\n'),
    );
    expect(loadConfigFile(filePath).githubAppPrivateKeyPaths).toBeUndefined();
  });

  it('yields undefined when githubAppPrivateKeyPaths is a map of project key paths', () => {
    const filePath = writeConfig(
      [
        'githubAppPrivateKeyPaths:',
        '  umino:',
        "    - '/keys/umino-private-key.pem'",
      ].join('\n'),
    );
    expect(loadConfigFile(filePath).githubAppPrivateKeyPaths).toBeUndefined();
  });
});

describe('loadConfigFile consoleGithubAppPrivateKeyPaths', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-github-app-keys-'),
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

  it('parses the per console project key path lists, omitting every entry that is not a list of strings, and yields undefined when nothing usable remains', () => {
    const keyPathsCases: {
      name: string;
      content: string;
      expectedConsoleGithubAppPrivateKeyPaths:
        Record<string, string[]> | undefined;
    }[] = [
      {
        name: 'a map of key path lists',
        content: [
          'consoleGithubAppPrivateKeyPaths:',
          '  umino:',
          "    - '/keys/umino-private-key.pem'",
          '  other:',
          "    - '/keys/other-first-private-key.pem'",
          "    - '/keys/other-second-private-key.pem'",
        ].join('\n'),
        expectedConsoleGithubAppPrivateKeyPaths: {
          umino: ['/keys/umino-private-key.pem'],
          other: [
            '/keys/other-first-private-key.pem',
            '/keys/other-second-private-key.pem',
          ],
        },
      },
      {
        name: 'entries that are not a list of strings are omitted',
        content: [
          'consoleGithubAppPrivateKeyPaths:',
          '  umino:',
          "    - '/keys/umino-private-key.pem'",
          '  numbers:',
          '    - 1',
          '    - 2',
          "  scalar: '/keys/scalar-private-key.pem'",
          '  mixed:',
          "    - '/keys/mixed-private-key.pem'",
          '    - 3',
          '  nested:',
          '    inner:',
          "      - '/keys/nested-private-key.pem'",
        ].join('\n'),
        expectedConsoleGithubAppPrivateKeyPaths: {
          umino: ['/keys/umino-private-key.pem'],
        },
      },
      {
        name: 'a list',
        content: [
          'consoleGithubAppPrivateKeyPaths:',
          "  - '/keys/umino-private-key.pem'",
        ].join('\n'),
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
      {
        name: 'a string',
        content:
          "consoleGithubAppPrivateKeyPaths: '/keys/umino-private-key.pem'",
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
      {
        name: 'a number',
        content: 'consoleGithubAppPrivateKeyPaths: 42',
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
      {
        name: 'null',
        content: 'consoleGithubAppPrivateKeyPaths:',
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
      {
        name: 'every entry is invalid',
        content: [
          'consoleGithubAppPrivateKeyPaths:',
          '  umino: 1',
          '  other:',
          '    - 2',
        ].join('\n'),
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
      {
        name: 'an empty map',
        content: 'consoleGithubAppPrivateKeyPaths: {}',
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
      {
        name: 'absent',
        content: "projectName: 'demo'\n",
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
    ];

    const observed = keyPathsCases.map((keyPathsCase) => ({
      name: keyPathsCase.name,
      consoleGithubAppPrivateKeyPaths: loadConfigFile(
        writeConfig(keyPathsCase.content),
      ).consoleGithubAppPrivateKeyPaths,
    }));

    expect(observed).toEqual(
      keyPathsCases.map((keyPathsCase) => ({
        name: keyPathsCase.name,
        consoleGithubAppPrivateKeyPaths:
          keyPathsCase.expectedConsoleGithubAppPrivateKeyPaths,
      })),
    );
  });

  it('leaves the top-level githubAppPrivateKeyPaths as written while parsing consoleGithubAppPrivateKeyPaths', () => {
    const coexistenceCases: {
      name: string;
      content: string;
      expectedGithubAppPrivateKeyPaths: string[] | undefined;
      expectedConsoleGithubAppPrivateKeyPaths:
        Record<string, string[]> | undefined;
    }[] = [
      {
        name: 'both keys are set',
        content: [
          'githubAppPrivateKeyPaths:',
          "  - '/keys/top-level-private-key.pem'",
          'consoleGithubAppPrivateKeyPaths:',
          '  umino:',
          "    - '/keys/umino-private-key.pem'",
        ].join('\n'),
        expectedGithubAppPrivateKeyPaths: ['/keys/top-level-private-key.pem'],
        expectedConsoleGithubAppPrivateKeyPaths: {
          umino: ['/keys/umino-private-key.pem'],
        },
      },
      {
        name: 'only the console map is set',
        content: [
          'consoleGithubAppPrivateKeyPaths:',
          '  umino:',
          "    - '/keys/umino-private-key.pem'",
        ].join('\n'),
        expectedGithubAppPrivateKeyPaths: undefined,
        expectedConsoleGithubAppPrivateKeyPaths: {
          umino: ['/keys/umino-private-key.pem'],
        },
      },
      {
        name: 'the console value is a list',
        content: [
          'githubAppPrivateKeyPaths:',
          "  - '/keys/top-level-private-key.pem'",
          'consoleGithubAppPrivateKeyPaths:',
          "  - '/keys/umino-private-key.pem'",
        ].join('\n'),
        expectedGithubAppPrivateKeyPaths: ['/keys/top-level-private-key.pem'],
        expectedConsoleGithubAppPrivateKeyPaths: undefined,
      },
    ];

    const observed = coexistenceCases.map((coexistenceCase) => {
      const loaded = loadConfigFile(writeConfig(coexistenceCase.content));
      return {
        name: coexistenceCase.name,
        githubAppPrivateKeyPaths: loaded.githubAppPrivateKeyPaths,
        consoleGithubAppPrivateKeyPaths: loaded.consoleGithubAppPrivateKeyPaths,
      };
    });

    expect(observed).toEqual(
      coexistenceCases.map((coexistenceCase) => ({
        name: coexistenceCase.name,
        githubAppPrivateKeyPaths:
          coexistenceCase.expectedGithubAppPrivateKeyPaths,
        consoleGithubAppPrivateKeyPaths:
          coexistenceCase.expectedConsoleGithubAppPrivateKeyPaths,
      })),
    );
  });
});

describe('mergeConfigs githubAppPrivateKeyPaths', () => {
  it('takes the array from the config file when no cli override is present', () => {
    const merged = mergeConfigs(
      { githubAppPrivateKeyPaths: ['/path/key1.pem', '/path/key2.pem'] },
      {},
      {},
    );
    expect(merged.githubAppPrivateKeyPaths).toEqual([
      '/path/key1.pem',
      '/path/key2.pem',
    ]);
  });

  it('prefers the cli override array over the config file array', () => {
    const merged = mergeConfigs(
      { githubAppPrivateKeyPaths: ['/path/key1.pem'] },
      { githubAppPrivateKeyPaths: ['/path/key2.pem', '/path/key3.pem'] },
      {},
    );
    expect(merged.githubAppPrivateKeyPaths).toEqual([
      '/path/key2.pem',
      '/path/key3.pem',
    ]);
  });

  it('yields undefined when neither source provides the array', () => {
    expect(mergeConfigs({}, {}, {}).githubAppPrivateKeyPaths).toBeUndefined();
  });
});

describe('setProjectReadmeMaxPreparingIssuesCount on an unparseable config section', () => {
  it('throws instead of replacing the section and dropping its other keys', () => {
    const readme =
      '# Project\n<details>\n<summary>config</summary>\ndefaultAgentName: agent\ninvalid: [unclosed\n</details>\n';

    expect(() => setProjectReadmeMaxPreparingIssuesCount(readme, 4)).toThrow(
      'Failed to parse YAML from project README config section',
    );
  });
});

describe('fetchProjectReadmeWithCache', () => {
  const mockCacheRepo = {
    getSingle: jest.fn<Promise<unknown>, [string]>(),
    setSingle: jest.fn<Promise<void>, [string, unknown]>(),
  };
  const projectUrl = 'https://github.com/users/TestOrg/projects/1';
  const token = 'test-token';
  const baseNowMs = new Date('2026-01-01T00:00:00.000Z').getTime();

  const makeReadmeResponse = (readme: string | null): Response =>
    new Response(
      JSON.stringify(
        readme === null
          ? { data: { organization: { projectV2: { readme: null } } } }
          : { data: { organization: { projectV2: { readme } } } },
      ),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

  beforeEach(() => {
    jest.clearAllMocks();
    resetProjectReadmeInMemoryCacheForTesting();
    mockCacheRepo.getSingle.mockResolvedValue(null);
    mockCacheRepo.setSingle.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('fetches from API and writes to both caches on the first call', async () => {
    const readme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 5</details>';
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(makeReadmeResponse(readme));

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );

    expect(result).toBe(readme);
    const diskWriteCall = mockCacheRepo.setSingle.mock.calls.find(([key]) =>
      key.startsWith('projectReadme/'),
    );
    expect(diskWriteCall).toBeDefined();
    expect(diskWriteCall?.[1]).toEqual({ fetchedAtMs: baseNowMs, readme });
  });

  it('does not call the API for a second call within the TTL (in-memory cache hit)', async () => {
    const readme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 5</details>';
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(makeReadmeResponse(readme));

    await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );
    await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs + PROJECT_README_CACHE_TTL_MS - 1,
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('calls the API again after the TTL has expired', async () => {
    const readme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 5</details>';
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => makeReadmeResponse(readme));

    await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );
    await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs + PROJECT_README_CACHE_TTL_MS + 1,
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('serves from disk cache without API call when disk cache is within TTL', async () => {
    const diskReadme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 3</details>';
    const diskFetchedAtMs = baseNowMs - (PROJECT_README_CACHE_TTL_MS - 60000);
    mockCacheRepo.getSingle.mockImplementation(async (key: string) => {
      if (key.startsWith('projectReadme/')) {
        return { fetchedAtMs: diskFetchedAtMs, readme: diskReadme };
      }
      return null;
    });
    const fetchSpy = jest.spyOn(global, 'fetch');

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );

    expect(result).toBe(diskReadme);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns null without error for a project that has no README override', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(makeReadmeResponse(null));

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );

    expect(result).toBeNull();
    const diskWriteCall = mockCacheRepo.setSingle.mock.calls.find(([key]) =>
      key.startsWith('projectReadme/'),
    );
    expect(diskWriteCall).toBeDefined();
    expect(diskWriteCall?.[1]).toEqual({
      fetchedAtMs: baseNowMs,
      readme: null,
    });
  });

  it('fetches fresh and updates cache when disk cache entry is present but beyond TTL', async () => {
    const staleFetchedAt = baseNowMs - PROJECT_README_CACHE_TTL_MS - 1;
    const freshReadme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 7</details>';
    mockCacheRepo.getSingle.mockImplementation(async (key: string) => {
      if (key.startsWith('projectReadme/')) {
        return { fetchedAtMs: staleFetchedAt, readme: 'stale content' };
      }
      return null;
    });
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(makeReadmeResponse(freshReadme));

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );

    expect(result).toBe(freshReadme);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const diskWriteCall = mockCacheRepo.setSingle.mock.calls.find(([key]) =>
      key.startsWith('projectReadme/'),
    );
    expect(diskWriteCall).toBeDefined();
    expect(diskWriteCall?.[1]).toEqual({
      fetchedAtMs: baseNowMs,
      readme: freshReadme,
    });
  });

  it('does not cache a failed read and fetches again on the next call', async () => {
    const readme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 4</details>';
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(makeReadmeResponse(readme));

    await expect(
      fetchProjectReadmeWithCache(projectUrl, token, mockCacheRepo, baseNowMs),
    ).rejects.toThrow('network down');
    expect(mockCacheRepo.setSingle).not.toHaveBeenCalled();

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs + 1,
    );

    expect(result).toBe(readme);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('never caches a failed README response in memory or on disk', async () => {
    const failureCases: {
      name: string;
      response: Response;
      expectedMessage: string;
    }[] = [
      {
        name: 'non-ok HTTP status',
        response: new Response('', { status: 503 }),
        expectedMessage: 'GraphQL request failed: HTTP 503',
      },
      {
        name: 'rate limit error without data',
        response: new Response(
          JSON.stringify({
            errors: [
              { type: 'RATE_LIMIT', message: 'API rate limit exceeded' },
            ],
          }),
          { status: 200 },
        ),
        expectedMessage: 'API rate limit exceeded',
      },
      {
        name: 'project not resolved',
        response: new Response(
          JSON.stringify({ data: { organization: null, user: null } }),
          { status: 200 },
        ),
        expectedMessage: 'did not resolve the project',
      },
    ];
    for (const failureCase of failureCases) {
      mockCacheRepo.setSingle.mockClear();
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(failureCase.response);
      let message = 'resolved without error';
      try {
        await fetchProjectReadmeWithCache(
          projectUrl,
          token,
          mockCacheRepo,
          baseNowMs,
        );
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(`${failureCase.name}: ${message}`).toContain(
        failureCase.expectedMessage,
      );
      expect(mockCacheRepo.setSingle.mock.calls.length).toBe(0);
    }
  });

  it('includes the GraphQL error type and message from a non-OK JSON response body and does not cache it', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          errors: [
            {
              type: 'NOT_FOUND',
              message: 'Could not resolve to a ProjectV2 with the number 1.',
            },
          ],
        }),
        { status: 502 },
      ),
    );

    await expect(
      fetchProjectReadmeWithCache(projectUrl, token, mockCacheRepo, baseNowMs),
    ).rejects.toThrow(
      new Error(
        'GraphQL request failed: HTTP 502: NOT_FOUND: Could not resolve to a ProjectV2 with the number 1.',
      ),
    );
    expect(mockCacheRepo.setSingle).not.toHaveBeenCalled();
  });

  it('includes the text of a non-OK plain-text response body and does not cache it', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response('upstream connect error', { status: 503 }),
      );

    await expect(
      fetchProjectReadmeWithCache(projectUrl, token, mockCacheRepo, baseNowMs),
    ).rejects.toThrow(
      new Error('GraphQL request failed: HTTP 503: upstream connect error'),
    );
    expect(mockCacheRepo.setSingle).not.toHaveBeenCalled();
  });

  it('truncates a non-OK plain-text response body to 200 characters', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('x'.repeat(250), { status: 503 }));

    await expect(
      fetchProjectReadmeWithCache(projectUrl, token, mockCacheRepo, baseNowMs),
    ).rejects.toThrow(
      new Error(`GraphQL request failed: HTTP 503: ${'x'.repeat(200)}`),
    );
  });

  it('keeps the status-only message when a non-OK response body cannot be read and does not cache it', async () => {
    const response = new Response('', { status: 503 });
    jest
      .spyOn(response, 'text')
      .mockRejectedValueOnce(new Error('stream reset'));
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(response);

    await expect(
      fetchProjectReadmeWithCache(projectUrl, token, mockCacheRepo, baseNowMs),
    ).rejects.toThrow(new Error('GraphQL request failed: HTTP 503'));
    expect(mockCacheRepo.setSingle).not.toHaveBeenCalled();
  });

  it('does not serve an expired disk entry when the fresh read fails', async () => {
    const staleFetchedAt = baseNowMs - PROJECT_README_CACHE_TTL_MS - 1;
    mockCacheRepo.getSingle.mockImplementation(async (key: string) => {
      if (key.startsWith('projectReadme/')) {
        return { fetchedAtMs: staleFetchedAt, readme: 'stale content' };
      }
      return null;
    });
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('server error', { status: 500 }));

    await expect(
      fetchProjectReadmeWithCache(projectUrl, token, mockCacheRepo, baseNowMs),
    ).rejects.toThrow('GraphQL request failed: HTTP 500');
    expect(mockCacheRepo.setSingle).not.toHaveBeenCalled();
  });

  it('returns the fetched readme even when the cache write throws', async () => {
    const readme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 2</details>';
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(makeReadmeResponse(readme));
    mockCacheRepo.setSingle.mockRejectedValueOnce(new Error('disk full'));

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );

    expect(result).toBe(readme);

    const result2 = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs + 1,
    );

    expect(result2).toBe(readme);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('ignores a fresh disk entry written under the pre-v2 key and writes the fetched README under the v3 key', async () => {
    const readme =
      '<details><summary>config</summary>maximumPreparingIssuesCount: 6</details>';
    mockCacheRepo.getSingle.mockImplementation(async (key: string) => {
      if (key === 'projectReadme/TestOrg/1') {
        return {
          fetchedAtMs: baseNowMs - (PROJECT_README_CACHE_TTL_MS - 60000),
          readme: null,
        };
      }
      return null;
    });
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(makeReadmeResponse(readme));

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      mockCacheRepo,
      baseNowMs,
    );

    expect(result).toBe(readme);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(mockCacheRepo.getSingle).toHaveBeenCalledWith(
      'projectReadme/v3/TestOrg/1',
    );
    expect(mockCacheRepo.setSingle).toHaveBeenCalledWith(
      'projectReadme/v3/TestOrg/1',
      { fetchedAtMs: baseNowMs, readme },
    );
  });
});

describe('project README rate-limit errors', () => {
  const projectUrl = 'https://github.com/users/TestOrg/projects/1';

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    {
      name: 'REST 403 quota exhaustion',
      response: new Response(
        JSON.stringify({ message: 'API rate limit exceeded' }),
        {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': '1792886460',
          },
        },
      ),
    },
    {
      name: 'REST 429 secondary exhaustion',
      response: new Response(
        JSON.stringify({ message: 'secondary rate limit' }),
        {
          status: 429,
          headers: { 'retry-after': '60' },
        },
      ),
    },
  ])(
    'fetchProjectReadme throws GitHubRateLimitError for $name',
    async ({ response }) => {
      jest.spyOn(global, 'fetch').mockResolvedValue(response);

      await expect(fetchProjectReadme(projectUrl, 'token')).rejects.toEqual(
        expect.objectContaining({ name: 'GitHubRateLimitError' }),
      );
    },
  );

  it('fetchProjectReadme throws GitHubRateLimitError for GraphQL RATE_LIMITED', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: null,
          errors: [{ type: 'RATE_LIMITED', message: 'query rate limited' }],
        }),
        { status: 200 },
      ),
    );

    await expect(
      fetchProjectReadme(projectUrl, 'token'),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);
  });

  it.each([
    {
      name: 'REST 403 quota exhaustion',
      response: new Response(
        JSON.stringify({ message: 'API rate limit exceeded' }),
        {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': '1792886460',
          },
        },
      ),
    },
    {
      name: 'GraphQL RATE_LIMITED',
      response: new Response(
        JSON.stringify({
          data: null,
          errors: [{ type: 'RATE_LIMITED', message: 'mutation rate limited' }],
        }),
        { status: 200 },
      ),
    },
  ])(
    'updateProjectV2Readme throws GitHubRateLimitError for $name',
    async ({ response }) => {
      jest.spyOn(global, 'fetch').mockResolvedValue(response);

      await expect(
        updateProjectV2Readme('project-id', 'readme', 'token'),
      ).rejects.toBeInstanceOf(GitHubRateLimitError);
    },
  );
});

describe('fetchProjectReadme failure classification', () => {
  const projectUrl = 'https://github.com/users/TestOrg/projects/1';
  const token = 'test-token';

  const captureError = async (promise: Promise<unknown>): Promise<Error> => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof Error) {
        return error;
      }
    }
    throw new Error('Expected the promise to reject with an Error');
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([401, 403, 429, 500, 502, 503, 504])(
    'throws a transient API error for a non-OK HTTP %i response with an empty body',
    async (status) => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response('', { status }));

      const error = await captureError(fetchProjectReadme(projectUrl, token));

      expect(error.message).toBe(`GraphQL request failed: HTTP ${status}`);
      expect(isTransientApiError(error)).toBe(true);
    },
  );

  it('throws a transient API error for a rate-limited GraphQL response without data', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          errors: [
            { type: 'RATE_LIMITED', message: 'API rate limit exceeded' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const error = await captureError(fetchProjectReadme(projectUrl, token));

    expect(error.message).toContain('RATE_LIMITED');
    expect(isTransientApiError(error)).toBe(true);
  });

  it('does not classify a non-OK HTTP 404 response as a transient API error', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 404 }));

    const error = await captureError(fetchProjectReadme(projectUrl, token));

    expect(error.message).toBe('GraphQL request failed: HTTP 404');
    expect(isTransientApiError(error)).toBe(false);
  });
});

describe('fetchProjectReadme on a response with a resolved project', () => {
  const projectUrl = 'https://github.com/users/TestOrg/projects/1';
  const token = 'test-token';
  const baseNowMs = new Date('2026-01-01T00:00:00.000Z').getTime();

  const organizationNotFound = {
    type: 'NOT_FOUND',
    path: ['organization'],
    message:
      "Could not resolve to an Organization with the login of 'TestOrg'.",
  };
  const userNotFound = {
    type: 'NOT_FOUND',
    path: ['user'],
    message: "Could not resolve to a User with the login of 'TestOrg'.",
  };
  const jsonResponse = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  const captureError = async (promise: Promise<unknown>): Promise<Error> => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof Error) {
        return error;
      }
    }
    throw new Error('Expected the promise to reject with an Error');
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('resolves the README text or null from the real GitHub response shapes', async () => {
    const cases: {
      name: string;
      body: unknown;
      expected: string | null;
    }[] = [
      {
        name: 'user-owned project with text beside the organization NOT_FOUND entry',
        body: {
          data: { organization: null, user: { projectV2: { readme: 'text' } } },
          errors: [organizationNotFound],
        },
        expected: 'text',
      },
      {
        name: 'user-owned project with an empty README beside the organization NOT_FOUND entry',
        body: {
          data: { organization: null, user: { projectV2: { readme: null } } },
          errors: [organizationNotFound],
        },
        expected: null,
      },
      {
        name: 'organization-owned project with an empty README beside the user NOT_FOUND entry',
        body: {
          data: { organization: { projectV2: { readme: null } }, user: null },
          errors: [userNotFound],
        },
        expected: null,
      },
      {
        name: 'text README beside an unexpected error',
        body: {
          data: { organization: null, user: { projectV2: { readme: 'text' } } },
          errors: [organizationNotFound, { type: 'FORBIDDEN', message: 'x' }],
        },
        expected: 'text',
      },
    ];
    for (const readmeCase of cases) {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(jsonResponse(readmeCase.body));

      const result = await fetchProjectReadme(projectUrl, token);

      expect(`${readmeCase.name}: ${String(result)}`).toBe(
        `${readmeCase.name}: ${String(readmeCase.expected)}`,
      );
    }
  });

  it('throws for a resolved project whose README is missing, not text, or not null', async () => {
    const cases: { name: string; body: unknown }[] = [
      {
        name: 'readme field missing',
        body: { data: { organization: null, user: { projectV2: {} } } },
      },
      {
        name: 'readme is a number',
        body: {
          data: { organization: null, user: { projectV2: { readme: 5 } } },
        },
      },
      {
        name: 'readme is an object',
        body: {
          data: { organization: { projectV2: { readme: {} } }, user: null },
        },
      },
    ];
    for (const invalidCase of cases) {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(jsonResponse(invalidCase.body));

      const error = await captureError(fetchProjectReadme(projectUrl, token));

      expect(`${invalidCase.name}: ${error.message}`).toBe(
        `${invalidCase.name}: GitHub GraphQL response has an invalid README for the project`,
      );
    }
  });

  it('throws with the error type and message for an empty README beside an unexpected error and does not cache it', async () => {
    const cases: {
      name: string;
      errors: unknown[];
      expectedMessage: string;
      transient: boolean;
    }[] = [
      {
        name: 'rate limit error on the README field',
        errors: [
          organizationNotFound,
          {
            type: 'RATE_LIMITED',
            path: ['user', 'projectV2', 'readme'],
            message: 'API rate limit exceeded',
          },
        ],
        expectedMessage:
          'GitHub GraphQL response has errors for the project README: RATE_LIMITED: API rate limit exceeded',
        transient: true,
      },
      {
        name: 'error without a path',
        errors: [{ type: 'INTERNAL', message: 'Something went wrong' }],
        expectedMessage:
          'GitHub GraphQL response has errors for the project README: INTERNAL: Something went wrong',
        transient: false,
      },
      {
        name: 'NOT_FOUND error for the project itself',
        errors: [
          organizationNotFound,
          {
            type: 'NOT_FOUND',
            path: ['user', 'projectV2'],
            message: 'Could not resolve to a ProjectV2 with the number 1.',
          },
        ],
        expectedMessage:
          'GitHub GraphQL response has errors for the project README: NOT_FOUND: Could not resolve to a ProjectV2 with the number 1.',
        transient: false,
      },
    ];
    const cacheRepository = {
      getSingle: jest.fn<Promise<unknown>, [string]>().mockResolvedValue(null),
      setSingle: jest.fn<Promise<void>, [string, unknown]>(),
    };
    for (const unexpectedCase of cases) {
      resetProjectReadmeInMemoryCacheForTesting();
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        jsonResponse({
          data: { organization: null, user: { projectV2: { readme: null } } },
          errors: unexpectedCase.errors,
        }),
      );

      const error = await captureError(
        fetchProjectReadmeWithCache(
          projectUrl,
          token,
          cacheRepository,
          baseNowMs,
        ),
      );

      expect(`${unexpectedCase.name}: ${error.message}`).toBe(
        `${unexpectedCase.name}: ${unexpectedCase.expectedMessage}`,
      );
      expect(isTransientApiError(error)).toBe(unexpectedCase.transient);
    }
    expect(cacheRepository.setSingle).not.toHaveBeenCalled();
  });

  it('still caches an empty README that arrives beside only the expected NOT_FOUND entry', async () => {
    resetProjectReadmeInMemoryCacheForTesting();
    const cacheRepository = {
      getSingle: jest.fn<Promise<unknown>, [string]>().mockResolvedValue(null),
      setSingle: jest.fn<Promise<void>, [string, unknown]>(),
    };
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        data: { organization: null, user: { projectV2: { readme: null } } },
        errors: [organizationNotFound],
      }),
    );

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      cacheRepository,
      baseNowMs,
    );

    expect(result).toBeNull();
    expect(cacheRepository.setSingle).toHaveBeenCalledWith(
      'projectReadme/v3/TestOrg/1',
      { fetchedAtMs: baseNowMs, readme: null },
    );
  });

  it('never reads a README disk cache entry written under the pre-change v2 key and fetches the README instead', async () => {
    resetProjectReadmeInMemoryCacheForTesting();
    const cacheRepository = {
      getSingle: jest
        .fn<Promise<unknown>, [string]>()
        .mockImplementation(async (key: string) => {
          if (key === 'projectReadme/v2/TestOrg/1') {
            return { fetchedAtMs: baseNowMs, readme: null };
          }
          return null;
        }),
      setSingle: jest.fn<Promise<void>, [string, unknown]>(),
    };
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        data: {
          organization: null,
          user: { projectV2: { readme: 'fresh readme' } },
        },
        errors: [organizationNotFound],
      }),
    );

    const result = await fetchProjectReadmeWithCache(
      projectUrl,
      token,
      cacheRepository,
      baseNowMs,
    );

    expect(result).toBe('fresh readme');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(cacheRepository.getSingle).not.toHaveBeenCalledWith(
      'projectReadme/v2/TestOrg/1',
    );
  });
});

describe('parseProjectReadmeConfig and mergeConfigs keep README precedence for the README keys that stay', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;

  const cases: ReadonlyArray<{
    key: keyof ConfigFile;
    readmeYaml: string;
    readmeValue: unknown;
    configFile: ConfigFile;
    cliOverrides: ConfigFile;
    cliValue: unknown;
  }> = [
    {
      key: 'maximumPreparingIssuesCount',
      readmeYaml: 'maximumPreparingIssuesCount: 7',
      readmeValue: 7,
      configFile: { maximumPreparingIssuesCount: 2 },
      cliOverrides: { maximumPreparingIssuesCount: 3 },
      cliValue: 3,
    },
    {
      key: 'utilizationPercentageThreshold',
      readmeYaml: 'utilizationPercentageThreshold: 55',
      readmeValue: 55,
      configFile: { utilizationPercentageThreshold: 40 },
      cliOverrides: { utilizationPercentageThreshold: 45 },
      cliValue: 45,
    },
    {
      key: 'defaultLlmAgentName',
      readmeYaml: 'defaultLlmAgentName: readme-llm-agent',
      readmeValue: 'readme-llm-agent',
      configFile: { defaultLlmAgentName: 'config-llm-agent' },
      cliOverrides: { defaultLlmAgentName: 'cli-llm-agent' },
      cliValue: 'cli-llm-agent',
    },
    {
      key: 'developerAgentNames',
      readmeYaml: 'developerAgentNames:\n  - readme-dev',
      readmeValue: ['readme-dev'],
      configFile: { developerAgentNames: ['config-dev'] },
      cliOverrides: { developerAgentNames: ['cli-dev'] },
      cliValue: ['cli-dev'],
    },
    {
      key: 'labelsAsLlmAgentName',
      readmeYaml: 'labelsAsLlmAgentName:\n  - readme-label',
      readmeValue: ['readme-label'],
      configFile: { labelsAsLlmAgentName: ['config-label'] },
      cliOverrides: { labelsAsLlmAgentName: ['cli-label'] },
      cliValue: ['cli-label'],
    },
  ];

  it('takes each kept key from the README over the CLI and config file, and from the CLI over the config file when the README omits it', () => {
    for (const testCase of cases) {
      const readmeOverrides = parseProjectReadmeConfig(
        makeReadme(testCase.readmeYaml),
      );

      const withReadme = mergeConfigs(
        testCase.configFile,
        testCase.cliOverrides,
        readmeOverrides,
      );
      expect({ key: testCase.key, value: withReadme[testCase.key] }).toEqual({
        key: testCase.key,
        value: testCase.readmeValue,
      });

      const withoutReadme = mergeConfigs(
        testCase.configFile,
        testCase.cliOverrides,
        {},
      );
      expect({
        key: testCase.key,
        value: withoutReadme[testCase.key],
      }).toEqual({ key: testCase.key, value: testCase.cliValue });
    }
  });
});

describe('README keys that the project README must not set', () => {
  const makeReadme = (yaml: string) =>
    `<details>\n<summary>config</summary>\n${yaml}\n</details>`;
  const projectUrl = 'https://example.com/project';

  const localOnlyCases: ReadonlyArray<{ key: string; yaml: string }> = [
    {
      key: 'preparationProcessCheckCommand',
      yaml: "preparationProcessCheckCommand: 'readme-command {URL}'",
    },
    { key: 'allowedIssueAuthors', yaml: "allowedIssueAuthors: 'readme-user'" },
    {
      key: 'autoAssignManagerAuthors',
      yaml: "autoAssignManagerAuthors: 'readme-bot'",
    },
    {
      key: 'workflowBlockerResolvedWebhookUrl',
      yaml: "workflowBlockerResolvedWebhookUrl: 'https://example.com/readme-hook'",
    },
    {
      key: 'errorReportingRepository',
      yaml: 'errorReportingRepository: example-org/readme-repo',
    },
    {
      key: 'codexHomeCandidates',
      yaml: 'codexHomeCandidates:\n  - .codex-readme',
    },
    {
      key: 'claudeCodeOauthTokenListJsonPath',
      yaml: 'claudeCodeOauthTokenListJsonPath: /readme/tokens.json',
    },
    { key: 'awLogDirectoryPath', yaml: 'awLogDirectoryPath: /readme/aw-logs' },
    {
      key: 'agentDefinitionsDirectoryPath',
      yaml: 'agentDefinitionsDirectoryPath: /readme/agents',
    },
    {
      key: 'consoleDataOutputDir',
      yaml: 'consoleDataOutputDir: /readme/console-data',
    },
  ];

  it('does not return any of the ten local-only keys, and warns once naming each key and the project URL', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const testCase of localOnlyCases) {
      warnSpy.mockClear();
      const result = parseProjectReadmeConfig(
        makeReadme(testCase.yaml),
        projectUrl,
      );
      expect(Object.keys(result)).not.toContain(testCase.key);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        `Unknown key "${testCase.key}" in project README config section (project URL: ${projectUrl})`,
      );
    }
    warnSpy.mockRestore();
  });

  it('resolves preparationProcessCheckCommand and allowedIssueAuthors to the config file values when the README sets them', () => {
    const readmeOverrides = parseProjectReadmeConfig(
      makeReadme(
        "preparationProcessCheckCommand: 'readme-command {URL}'\nallowedIssueAuthors: 'readme-user'",
      ),
    );
    const merged = mergeConfigs(
      {
        preparationProcessCheckCommand: 'config-command {URL}',
        allowedIssueAuthors: 'config-user',
      },
      {},
      readmeOverrides,
    );
    expect(merged.preparationProcessCheckCommand).toBe('config-command {URL}');
    expect(merged.allowedIssueAuthors).toBe('config-user');
  });

  it('resolves preparationProcessCheckCommand to the CLI value over the config file value when the README sets it', () => {
    const readmeOverrides = parseProjectReadmeConfig(
      makeReadme("preparationProcessCheckCommand: 'readme-command {URL}'"),
    );
    const merged = mergeConfigs(
      { preparationProcessCheckCommand: 'config-command {URL}' },
      { preparationProcessCheckCommand: 'cli-command {URL}' },
      readmeOverrides,
    );
    expect(merged.preparationProcessCheckCommand).toBe('cli-command {URL}');
  });
});

describe('loadConfigFile consoleVisibleAssigneeLogins', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-config-console-visible-assignee-logins-'),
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

  const cases: {
    name: string;
    content: string;
    expected: string[] | undefined;
  }[] = [
    {
      name: 'parses a list of logins',
      content:
        "projectName: 'demo'\nconsoleVisibleAssigneeLogins: ['owner-login', 'second-login']\n",
      expected: ['owner-login', 'second-login'],
    },
    {
      name: 'parses an empty list as an empty list',
      content: "projectName: 'demo'\nconsoleVisibleAssigneeLogins: []\n",
      expected: [],
    },
    {
      name: 'yields undefined when the key is absent',
      content: "projectName: 'demo'\n",
      expected: undefined,
    },
    {
      name: 'yields undefined when the value is a plain string',
      content:
        "projectName: 'demo'\nconsoleVisibleAssigneeLogins: 'owner-login'\n",
      expected: undefined,
    },
    {
      name: 'yields undefined when a list entry is not a string',
      content:
        'projectName: demo\nconsoleVisibleAssigneeLogins: [owner-login, 42]\n',
      expected: undefined,
    },
  ];

  it('parses or rejects consoleVisibleAssigneeLogins by its declared shape', () => {
    for (const { name, content, expected } of cases) {
      const filePath = writeConfig(content);
      expect({
        name,
        value: loadConfigFile(filePath).consoleVisibleAssigneeLogins,
      }).toEqual({ name, value: expected });
    }
  });
});

describe('mergeConfigs consoleVisibleAssigneeLogins', () => {
  it('carries the config file value through to the merged config', () => {
    const merged = mergeConfigs(
      { consoleVisibleAssigneeLogins: ['owner-login'] },
      {},
      {},
    );
    expect(merged.consoleVisibleAssigneeLogins).toEqual(['owner-login']);
  });

  it('leaves the merged value undefined when the config file omits it', () => {
    const merged = mergeConfigs({}, {}, {});
    expect(merged.consoleVisibleAssigneeLogins).toBeUndefined();
  });
});
