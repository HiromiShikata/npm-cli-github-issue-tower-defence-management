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

import type { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import type { ProjectIssuesCacheDependencies } from '../../repositories/ProjectIssuesCacheRepository';
import { withInMemoryPendingPatches } from '../../repositories/projectIssuesCacheTestHelper';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import { createConsoleCacheKeyResolverByProjectUrl } from './consoleProjectResolver';
import { createConsoleProjectRepositoryByUrlResolver as createByUrl } from './consoleGithubTokenResolver';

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
  status: { name: 'Status', fieldId: 'PVTSSF_status', statuses: [] },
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
  });
});
