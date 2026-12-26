import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectIssuesCacheRepository } from '../../../../../../repositories/ProjectIssuesCacheRepository';
import { LocalStorageCacheRepository } from '../../../../../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../../../../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../../../../../repositories/localStorageCacheDirectory';
import { createLocalStorageCacheConsoleProjectItemSource } from './localStorageCacheConsoleProjectItemSource';
import { createTdpmCacheConsoleProjectPreparationLimitSource } from './tdpmCacheConsoleProjectPreparationLimitSource';
import { createTdpmConsoleProjectSettingsReader } from './tdpmConsoleProjectSettingsReader';

describe('TDPM console project adapter integration', () => {
  let cacheHome: string;
  let configDirectory: string;
  let previousCacheHome: string | undefined;

  beforeEach(() => {
    cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-v2-cache-'));
    configDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-v2-config-'),
    );
    previousCacheHome = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = cacheHome;
  });

  afterEach(() => {
    if (previousCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previousCacheHome;
    fs.rmSync(cacheHome, { recursive: true, force: true });
    fs.rmSync(configDirectory, { recursive: true, force: true });
  });

  it('reads project settings, project items, preparation limits, and generated time from real cache files', async () => {
    const projectUrl = 'https://github.com/users/owner/projects/7';
    const project = {
      id: 'project-id',
      url: projectUrl,
      databaseId: 7,
      name: 'Project',
      status: {
        name: 'Status',
        fieldId: 'status-field-id',
        statuses: [
          { id: 'todo', name: 'Todo', color: 'GRAY' as const, description: '' },
          {
            id: 'done',
            name: 'Done',
            color: 'GREEN' as const,
            description: '',
          },
        ],
      },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: {
        name: 'Agent',
        fieldId: 'agent-field-id',
        options: [
          {
            id: 'agent-1',
            name: 'Alice',
            color: 'BLUE' as const,
            description: '',
          },
        ],
      },
    };
    const projectCache = new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      projectCacheDirectory('UMINO-1'),
    );
    await projectCache.setSingle('allIssues-project-id', {
      lastFetchedAt: '2026-12-24T00:00:00.000Z',
      lastFullFetchAt: '2026-12-23T00:00:00.000Z',
      project,
      issues: [],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    });
    await projectCache.setSingle('projectReadme/v3/owner/7', {
      fetchedAtMs: Date.now(),
      readme:
        '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 12\n</details>',
    });
    fs.writeFileSync(
      path.join(configDirectory, 'UMINO-1.config.yaml'),
      'manager: alice\nconsoleVisibleAssigneeLogins: [alice, bob]\nworkflowBlockerStoryName: Blocked\n',
    );
    const fetchReadme = jest.fn(async () => {
      throw new Error('README network fetch must not be called');
    });

    const settingsReader = createTdpmConsoleProjectSettingsReader({
      consoleProjectConfigDirectory: configDirectory,
      readmeCacheOf: (pjcode) =>
        new LocalStorageCacheRepository(
          new LocalStorageRepository(),
          projectCacheDirectory(pjcode),
        ),
      resolveGithubToken: jest.fn().mockReturnValue('github-token'),
      fetchReadme,
    });
    const itemSource = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => project.id,
      projectIssuesCacheReader: new ProjectIssuesCacheRepository(projectCache),
      settingsReader,
    });
    const preparationLimitSource =
      createTdpmCacheConsoleProjectPreparationLimitSource({
        listProjectCodes: async () => ['UMINO-1'],
        resolveProjectUrl: async () => projectUrl,
        settingsReader,
      });

    await expect(itemSource.readCurrent('UMINO-1')).resolves.toMatchObject({
      kind: 'found',
      project: {
        pjcode: 'UMINO-1',
        name: 'Project',
        githubProjectUrl: projectUrl,
        statusOptions: [
          { name: 'Todo', color: 'GRAY' },
          { name: 'Done', color: 'GREEN' },
        ],
        agentOptions: [
          { agentOptionId: 'agent-1', name: 'Alice', color: 'BLUE' },
        ],
        assigneeLogin: 'alice',
        visibleAssigneeLogins: ['alice', 'bob'],
        workflowBlockerStoryName: 'Blocked',
        maximumPreparingIssuesCount: 12,
      },
      generatedAt: '2026-12-24T00:00:00.000Z',
    });
    await expect(
      preparationLimitSource.readMaximumPreparingIssuesCount('UMINO-1'),
    ).resolves.toBe(12);
    expect(fetchReadme).not.toHaveBeenCalled();
    expect(
      fs.existsSync(
        path.join(
          projectCacheDirectory('UMINO-1'),
          'allIssues-project-id',
          'latest.json',
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(configDirectory, 'UMINO-1.config.yaml')),
    ).toBe(true);
  });
});
