const mockPost = jest.fn();

jest.mock('ky', () => ({
  default: {
    post: mockPost,
    get: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
    extend: jest.fn(),
    create: jest.fn(),
    stop: jest.fn(),
  },
  __esModule: true,
}));

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import type { ProjectIssuesCacheDependencies } from '../../repositories/ProjectIssuesCacheRepository';
import { withInMemoryPendingPatches } from '../../repositories/projectIssuesCacheTestHelper';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import { createConsoleCacheKeyResolverByProjectUrl } from './consoleProjectResolver';
import { createConsoleProjectRepositoryByUrlResolver as createByUrl } from './consoleGithubTokenResolver';
import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';

type BoardCache = Pick<LocalStorageCacheRepository, 'getLatest' | 'set'> &
  ProjectIssuesCacheDependencies;

const PROJECT_ID = 'PVT_board_project';
const STARTUP_URL = 'https://github.com/orgs/acme/projects/1';
const BOARD_URL = 'https://github.com/orgs/acme/projects/2';

const mockJsonResponse = <T>(data: T) => ({
  json: jest.fn().mockResolvedValue(data),
});

const project: Project = {
  id: PROJECT_ID,
  url: BOARD_URL,
  databaseId: 2,
  name: 'board',
  status: {
    name: 'Status',
    fieldId: 'PVTSSF_status',
    statuses: [
      { id: 'status-todo', name: 'Todo', color: 'GRAY', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: {
    name: 'Next Action Hour',
    fieldId: 'PVTSSF_hour',
    options: [],
  },
  story: {
    name: 'Story',
    fieldId: 'PVTSSF_story',
    databaseId: 1,
    stories: [],
    workflowManagementStory: { id: 'story-id', name: 'Story' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: { name: 'Agent', fieldId: 'PVTSSF_agent', options: [] },
};

const optionsBeforeMove: FieldOption[] = [
  { id: 'opt-alpha', name: 'Alpha', color: 'BLUE', description: '' },
  { id: 'opt-beta', name: 'Beta', color: 'GREEN', description: '' },
];
const optionsAfterMove: FieldOption[] = [
  optionsBeforeMove[1],
  optionsBeforeMove[0],
];

const createInMemoryBoardCache = (): BoardCache => {
  const store = new Map<string, unknown>();
  return {
    getLatest: async () => null,
    set: async () => undefined,
    ...withInMemoryPendingPatches({
      getSingle: async (key: string) => store.get(key) ?? null,
      setSingle: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      withLock: async (_key, fn) => fn(),
    }),
  };
};

const seedBoard = async (cache: BoardCache): Promise<void> => {
  await new ProjectIssuesCacheRepository(cache).withLock(
    PROJECT_ID,
    async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: optionsBeforeMove.map(({ name, description }) => ({
          name,
          description,
        })),
        itemUpdatedAtByItemId: {},
      });
    },
  );
};

const BOARD_ISSUE_URL = 'https://github.com/acme/repo/issues/1';

const makeBoardIssue = (): Issue => ({
  nameWithOwner: 'acme/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: 'Todo',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: BOARD_ISSUE_URL,
  assignees: ['alice'],
  labels: [],
  org: 'acme',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  commentCount: 0,
  lastCommentId: null,
  lastCommentUpdatedAt: null,
  lastCommentBodies: [],
});

describe('a story move on a non-start-up board is read back from that board cache', () => {
  it('writes the new order to the board cache, and leaves the start-up board cache unchanged', async () => {
    const stores: Record<string, BoardCache> = {
      startup: createInMemoryBoardCache(),
      other: createInMemoryBoardCache(),
    };
    await seedBoard(stores.startup);
    await seedBoard(stores.other);
    const cacheKeyOf = createConsoleCacheKeyResolverByProjectUrl('startup', {
      startup: STARTUP_URL,
      other: BOARD_URL,
    });
    const projectRepositoryFor = createByUrl<GraphqlProjectRepository>({
      resolveCacheKeyForProjectUrl: cacheKeyOf,
      resolveGithubToken: () => 'token-a',
      resolveGithubTokenByProjectUrl: () => 'token-a',
      resolveTokenCandidates: () => ['token-a'],
      buildProjectRepositoryForTokenAndCacheKey: (_token, cacheKey) =>
        new GraphqlProjectRepository(
          new LocalStorageRepository(),
          'token-a',
          stores[cacheKey],
        ),
    });
    mockPost.mockReturnValueOnce(
      mockJsonResponse({
        data: {
          updateProjectV2Field: {
            projectV2Field: { options: optionsAfterMove },
          },
        },
      }),
    );

    await projectRepositoryFor(BOARD_URL).updateStoryList(
      project,
      optionsAfterMove.map(({ id, name, color, description }) => ({
        id,
        name,
        color,
        description,
      })),
    );

    const rebuiltFromBoardCache = await new ProjectIssuesCacheRepository(
      stores[cacheKeyOf(BOARD_URL)],
    ).read(PROJECT_ID);
    expect(
      rebuiltFromBoardCache?.storyOptions.map((option) => option.name),
    ).toEqual(['Beta', 'Alpha']);
    const startupCache = await new ProjectIssuesCacheRepository(
      stores.startup,
    ).read(PROJECT_ID);
    expect(startupCache?.storyOptions.map((option) => option.name)).toEqual([
      'Alpha',
      'Beta',
    ]);
    expect(
      rebuiltFromBoardCache?.project.story?.stories.map(
        (option) => option.name,
      ),
    ).toEqual(['Beta', 'Alpha']);

    const dataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-story-move-'),
    );
    const configDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-story-move-config-'),
    );
    try {
      fs.writeFileSync(
        path.join(configDir, 'other.config.yaml'),
        'manager: alice\n',
      );
      const boardCaches = {
        startup: new ProjectIssuesCacheRepository(stores.startup),
        other: new ProjectIssuesCacheRepository(stores.other),
      };
      const issues = mock<IssueRepository>();
      issues.readCachedIssues.mockImplementation(() =>
        boardCaches.other.read(PROJECT_ID),
      );
      issues.getIssueByUrl.mockResolvedValue(makeBoardIssue());
      await boardCaches.other.replaceIssue(PROJECT_ID, makeBoardIssue());
      const wiring = createConsoleStatusChangeWiring({
        dashboardProjectNames: ['startup', 'other'],
        dashboardProjectUrls: { startup: STARTUP_URL, other: BOARD_URL },
        dashboardProjectConfigDirectory: configDir,
        consoleDataOutputDir: dataDir,
        resolveProject: async (pjcode) => ({
          project:
            pjcode === 'startup' ? { ...project, url: STARTUP_URL } : project,
        }),
        resolveIssueRepository: () => issues,
        projectIssuesCacheRepositoryResolver: (pjcode) =>
          pjcode === 'startup' ? boardCaches.startup : boardCaches.other,
      });

      expect(await wiring.processor.submit([BOARD_ISSUE_URL], 'api')).toBe(
        true,
      );
      const rebuiltStories: unknown = JSON.parse(
        fs.readFileSync(
          path.join(dataDir, 'other', 'stories', 'list.json'),
          'utf8',
        ),
      );
      expect(rebuiltStories).toMatchObject({
        stories: [{ storyName: 'Beta' }, { storyName: 'Alpha' }],
      });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});
