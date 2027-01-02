import { MockProxy, mock } from 'jest-mock-extended';
import dotenv from 'dotenv';
import type { Issue } from '../../../domain/entities/Issue';
import { GenerateConsoleListsUseCase } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import {
  ApiV3CheerioRestIssueRepository,
  RELATED_OPEN_PRS_CACHE_TTL_MS,
  REQUIRED_CHECKS_CACHE_TTL_MS,
} from './ApiV3CheerioRestIssueRepository';
import { StaleProjectItemError } from '../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import {
  ProjectIssuesCacheDependencies,
  ProjectIssuesCacheRepository,
} from '../ProjectIssuesCacheRepository';
import {
  createInMemoryPendingPatchStore,
  withInMemoryPendingPatches,
} from '../projectIssuesCacheTestHelper';

const stubInMemoryPendingPatches = (
  cache: MockProxy<LocalStorageCacheRepository>,
): void => {
  const store = createInMemoryPendingPatchStore();
  cache.appendPendingPatch.mockImplementation(store.appendPendingPatch);
  cache.listPendingPatches.mockImplementation(store.listPendingPatches);
  cache.removePendingPatches.mockImplementation(store.removePendingPatches);
};
import {
  ClearDependedIssueURLUseCase,
  GitHubConfirmedNotFoundError,
} from '../../../domain/usecases/ClearDependedIssueURLUseCase';
import { GitHubRateLimitError } from './githubRateLimitRetry';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type {
  GraphqlProjectItemRepository,
  ProjectItem,
  ProjectItemLight,
} from './GraphqlProjectItemRepository';
import { ProjectFieldWriteVerificationError } from './GraphqlProjectItemRepository';
import { RestIssueRepository } from './RestIssueRepository';
import type { ProjectFieldWriteOutcome } from '../../../domain/entities/ProjectFieldWriteOutcome';

dotenv.config();

const githubToken = process.env.GH_TOKEN;
const describeWhenCredentials = githubToken ? describe : describe.skip;

const buildTestProject = (id: string): Project => ({
  id,
  url: 'https://github.com/orgs/o/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: { name: 'Status', fieldId: 'f-status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});

const buildCachedIssueRecord = (url: string, title: string) => ({
  nameWithOwner: 'o/r',
  url,
  title,
  number: 1,
  state: 'OPEN',
  labels: [],
  assignees: [],
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  status: null,
  story: null,
  org: 'o',
  repo: 'r',
  body: '',
  itemId: 'item-cached',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-06T00:00:00.000Z',
  author: '',
  closingIssueReferenceUrls: [],
});

const buildProjectItem = (url: string, title: string): ProjectItem => ({
  id: `item-${title}`,
  nameWithOwner: 'o/r',
  number: 1,
  title,
  state: 'OPEN',
  url,
  body: null,
  labels: [],
  assignees: [],
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-06T00:00:00.000Z',
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  isRepoArchived: false,
  stateReason: null,
  customFields: [],
});

const buildLightItem = (
  id: string,
  url: string,
  updatedAt: string,
): ProjectItemLight => ({
  id,
  updatedAt,
  url,
  number: 1,
});

const buildCustomFieldWithOptionId = (
  name: string,
  value: string | null,
  optionId: string | null,
): { name: string; value: string | null; optionId: string | null } => ({
  name,
  value,
  optionId,
});

const buildStaleItemTestIssue = (itemId: string, url: string): Issue => ({
  nameWithOwner: 'o/r',
  url,
  title: 'issue',
  number: 1,
  state: 'OPEN',
  labels: [],
  assignees: [],
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  status: null,
  story: null,
  org: 'o',
  repo: 'r',
  body: '',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01'),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  isRepoArchived: false,
  stateReason: null,
});

const invokeWriteWithCacheRefusedWrite = async (
  method: (...args: never[]) => unknown,
  receiver: object,
  args: unknown[],
): Promise<ProjectFieldWriteOutcome | void> => {
  const result: unknown = await Reflect.apply(method, receiver, args);
  if (
    result === undefined ||
    result === 'applied' ||
    result === 'overwrittenByAnotherWriter' ||
    result === 'skipped'
  ) {
    return result;
  }
  throw new Error(
    `Unexpected project field write outcome: ${JSON.stringify(result)}`,
  );
};

describe('ApiV3CheerioRestIssueRepository', () => {
  describe('convertProjectItemToIssue', () => {
    const projectItemWithCustomFields = (
      customFields: {
        name: string;
        value: string | null;
        optionId?: string | null;
      }[],
      statusUpdatedAt?: string,
    ) => ({
      id: 'status-entered-1',
      nameWithOwner: 'HiromiShikata/test-repository',
      number: 44,
      title: 'status entered at',
      state: 'OPEN' as const,
      url: 'https://github.com/HiromiShikata/test-repository/issues/44',
      body: 'body',
      labels: [],
      assignees: [],
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-02T00:00:00Z',
      author: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      isRepoArchived: false,
      stateReason: null,
      customFields,
      statusUpdatedAt,
    });

    it('carries the updatedAt of the Status field value as statusEnteredAt', () => {
      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.convertProjectItemToIssue(
        projectItemWithCustomFields(
          [{ name: 'Status', value: 'Todo by human', optionId: 'todo-option' }],
          '2026-12-05T18:00:00Z',
        ),
      );
      expect(result.statusEnteredAt).toEqual(new Date('2026-12-05T18:00:00Z'));
    });

    it('leaves statusEnteredAt unset when the Status field value carries no updatedAt', () => {
      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.convertProjectItemToIssue(
        projectItemWithCustomFields([
          { name: 'Status', value: null, optionId: null },
        ]),
      );
      expect(result.statusEnteredAt).toBeUndefined();
    });

    it('passes through comment metadata and converts the last comment timestamp', () => {
      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.convertProjectItemToIssue({
        id: 'comment-metadata-1',
        nameWithOwner: 'HiromiShikata/test-repository',
        number: 42,
        title: 'comment metadata',
        state: 'OPEN',
        url: 'https://github.com/HiromiShikata/test-repository/issues/42',
        body: 'body',
        labels: [],
        assignees: [],
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-02T00:00:00Z',
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        isRepoArchived: false,
        stateReason: null,
        customFields: [],
        commentCount: 3,
        lastCommentId: 77,
        lastCommentUpdatedAt: '2024-01-03T00:00:00.000Z',
      });
      expect(result).toMatchObject({
        commentCount: 3,
        lastCommentId: 77,
        lastCommentUpdatedAt: new Date('2024-01-03T00:00:00.000Z'),
      });
    });

    it('preserves null comment metadata', () => {
      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.convertProjectItemToIssue({
        id: 'comment-metadata-2',
        nameWithOwner: 'HiromiShikata/test-repository',
        number: 43,
        title: 'null comment metadata',
        state: 'OPEN',
        url: 'https://github.com/HiromiShikata/test-repository/issues/43',
        body: 'body',
        labels: [],
        assignees: [],
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-02T00:00:00Z',
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        isRepoArchived: false,
        stateReason: null,
        customFields: [],
        lastCommentId: null,
        lastCommentUpdatedAt: null,
      });
      expect(result).toMatchObject({
        lastCommentId: null,
        lastCommentUpdatedAt: null,
      });
    });

    const testCases: {
      name: string;
      params: Parameters<
        ApiV3CheerioRestIssueRepository['convertProjectItemToIssue']
      >;
      expected: Awaited<
        ReturnType<ApiV3CheerioRestIssueRepository['convertProjectItemToIssue']>
      >;
    }[] = [
      {
        name: 'normal case',
        params: [
          {
            id: 'test-id-1',
            nameWithOwner: 'HiromiShikata/test-repository',
            number: 38,
            title: 'test-title',
            state: 'OPEN',
            url: 'https://github.com/HiromiShikata/test-repository/issues/38',
            body: 'test-body',
            labels: [],
            assignees: [],
            createdAt: '2024-01-01T00:00:00Z',
            updatedAt: '2024-01-02T00:00:00Z',
            author: 'test-author',
            closingIssueReferenceUrls: [
              'https://github.com/HiromiShikata/test-repository/issues/7',
            ],
            plainCrossRepoIssueReferenceUrls: [],
            isRepoArchived: false,
            stateReason: 'REOPENED' as const,
            customFields: [
              { name: 'nextActionDate', value: '2000-01-01' },
              { name: 'nextActionHour', value: '1' },
              { name: 'remainingEstimationMinutes', value: '60' },
              { name: 'story', value: 'test-story' },
              { name: 'status', value: 'test-status' },
            ],
          },
        ],
        expected: {
          assignees: [],
          body: 'test-body',
          estimationMinutes: null,
          isPr: false,
          itemId: 'test-id-1',
          labels: [],
          nameWithOwner: 'HiromiShikata/test-repository',
          nextActionDate: new Date('2000-01-01'),
          nextActionHour: 1,
          number: 38,
          org: 'HiromiShikata',
          repo: 'test-repository',
          state: 'OPEN',
          status: 'test-status',
          story: 'test-story',
          title: 'test-title',
          url: 'https://github.com/HiromiShikata/test-repository/issues/38',
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          author: 'test-author',
          closingIssueReferenceUrls: [
            'https://github.com/HiromiShikata/test-repository/issues/7',
          ],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          isRepoArchived: false,
          stateReason: 'REOPENED',
        },
      },
      {
        name: 'author type from the project item is carried to the issue as authorIsBot',
        params: [
          {
            id: 'test-id-bot',
            nameWithOwner: 'HiromiShikata/test-repository',
            number: 40,
            title: 'test-title-bot',
            state: 'OPEN',
            url: 'https://github.com/HiromiShikata/test-repository/issues/40',
            body: 'test-body',
            labels: [],
            assignees: [],
            createdAt: '2024-01-01T00:00:00Z',
            updatedAt: '2024-01-02T00:00:00Z',
            author: 'test-bot',
            authorIsBot: true,
            closingIssueReferenceUrls: [],
            plainCrossRepoIssueReferenceUrls: [],
            isRepoArchived: false,
            stateReason: null,
            customFields: [],
          },
        ],
        expected: {
          assignees: [],
          body: 'test-body',
          estimationMinutes: null,
          isPr: false,
          itemId: 'test-id-bot',
          labels: [],
          nameWithOwner: 'HiromiShikata/test-repository',
          nextActionDate: null,
          nextActionHour: null,
          number: 40,
          org: 'HiromiShikata',
          repo: 'test-repository',
          state: 'OPEN',
          status: null,
          story: null,
          title: 'test-title-bot',
          url: 'https://github.com/HiromiShikata/test-repository/issues/40',
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          author: 'test-bot',
          authorIsBot: true,
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          isRepoArchived: false,
          stateReason: null,
        },
      },
      {
        name: 'dependedIssueUrls with whitespace around URLs should be trimmed',
        params: [
          {
            id: 'test-id-2',
            nameWithOwner: 'HiromiShikata/test-repository',
            number: 39,
            title: 'test-title-2',
            state: 'OPEN',
            url: 'https://github.com/HiromiShikata/test-repository/issues/39',
            body: 'test-body',
            labels: [],
            assignees: [],
            createdAt: '2024-01-01T00:00:00Z',
            updatedAt: '2024-01-02T00:00:00Z',
            author: '',
            closingIssueReferenceUrls: [],
            plainCrossRepoIssueReferenceUrls: [],
            isRepoArchived: false,
            stateReason: null,
            customFields: [
              {
                name: 'DependedIssueUrls',
                value:
                  'https://github.com/HiromiShikata/test-repository/issues/1, https://github.com/HiromiShikata/test-repository/issues/2',
              },
            ],
          },
        ],
        expected: {
          assignees: [],
          body: 'test-body',
          estimationMinutes: null,
          isPr: false,
          itemId: 'test-id-2',
          labels: [],
          nameWithOwner: 'HiromiShikata/test-repository',
          nextActionDate: null,
          nextActionHour: null,
          number: 39,
          org: 'HiromiShikata',
          repo: 'test-repository',
          state: 'OPEN',
          status: null,
          story: null,
          title: 'test-title-2',
          url: 'https://github.com/HiromiShikata/test-repository/issues/39',
          dependedIssueUrls: [
            'https://github.com/HiromiShikata/test-repository/issues/1',
            'https://github.com/HiromiShikata/test-repository/issues/2',
          ],
          completionDate50PercentConfidence: null,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          author: '',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          isRepoArchived: false,
          stateReason: null,
        },
      },
      {
        name: 'sets storyOptionId from the Story custom field optionId',
        params: [
          {
            id: 'test-id-3',
            nameWithOwner: 'HiromiShikata/test-repository',
            number: 40,
            title: 'test-title-3',
            state: 'OPEN',
            url: 'https://github.com/HiromiShikata/test-repository/issues/40',
            body: 'test-body',
            labels: [],
            assignees: [],
            createdAt: '2024-01-01T00:00:00Z',
            updatedAt: '2024-01-02T00:00:00Z',
            author: '',
            closingIssueReferenceUrls: [],
            plainCrossRepoIssueReferenceUrls: [],
            isRepoArchived: false,
            stateReason: null,
            customFields: [
              buildCustomFieldWithOptionId(
                'story',
                'test-story-3',
                'STORY_OPTION_ID_A',
              ),
            ],
          },
        ],
        expected: {
          assignees: [],
          body: 'test-body',
          estimationMinutes: null,
          isPr: false,
          itemId: 'test-id-3',
          labels: [],
          nameWithOwner: 'HiromiShikata/test-repository',
          nextActionDate: null,
          nextActionHour: null,
          number: 40,
          org: 'HiromiShikata',
          repo: 'test-repository',
          state: 'OPEN',
          status: null,
          story: 'test-story-3',
          storyOptionId: 'STORY_OPTION_ID_A',
          title: 'test-title-3',
          url: 'https://github.com/HiromiShikata/test-repository/issues/40',
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          author: '',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          isRepoArchived: false,
          stateReason: null,
        },
      },
      {
        name: 'passes plainCrossRepoIssueReferenceUrls through unchanged',
        params: [
          {
            id: 'test-id-4',
            nameWithOwner: 'HiromiShikata/test-repository',
            number: 41,
            title: 'test-title-4',
            state: 'OPEN',
            url: 'https://github.com/HiromiShikata/test-repository/issues/41',
            body: 'test-body',
            labels: [],
            assignees: [],
            createdAt: '2024-01-01T00:00:00Z',
            updatedAt: '2024-01-02T00:00:00Z',
            author: '',
            closingIssueReferenceUrls: [],
            plainCrossRepoIssueReferenceUrls: [
              'https://github.com/other-org/other-repo/issues/5',
            ],
            isRepoArchived: false,
            stateReason: null,
            customFields: [],
          },
        ],
        expected: {
          assignees: [],
          body: 'test-body',
          estimationMinutes: null,
          isPr: false,
          itemId: 'test-id-4',
          labels: [],
          nameWithOwner: 'HiromiShikata/test-repository',
          nextActionDate: null,
          nextActionHour: null,
          number: 41,
          org: 'HiromiShikata',
          repo: 'test-repository',
          state: 'OPEN',
          status: null,
          story: null,
          title: 'test-title-4',
          url: 'https://github.com/HiromiShikata/test-repository/issues/41',
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          author: '',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [
            'https://github.com/other-org/other-repo/issues/5',
          ],
          agent: null,
          isRepoArchived: false,
          stateReason: null,
        },
      },
    ];
    test.each(testCases)('%s', (arg) => {
      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.convertProjectItemToIssue(...arg.params);
      expect(result).toEqual(arg.expected);
    });
  });
  describe('convertProjectItemToIssue — agentOptionId', () => {
    it('sets agentOptionId from the Agent custom field optionId', () => {
      const { repository } = createApiV3CheerioRestIssueRepository();
      const projectItem: ProjectItem = {
        id: 'test-id-agent-1',
        nameWithOwner: 'HiromiShikata/test-repository',
        number: 50,
        title: 'test-title-agent-1',
        state: 'OPEN',
        url: 'https://github.com/HiromiShikata/test-repository/issues/50',
        body: 'test-body',
        labels: [],
        assignees: [],
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-02T00:00:00Z',
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        isRepoArchived: false,
        stateReason: null,
        customFields: [
          buildCustomFieldWithOptionId(
            'agent',
            'developer',
            'AGENT_OPTION_ID_X',
          ),
        ],
      };
      const result = repository.convertProjectItemToIssue(projectItem);
      const expectedBase = {
        assignees: [],
        body: 'test-body',
        estimationMinutes: null,
        isPr: false,
        itemId: 'test-id-agent-1',
        labels: [],
        nameWithOwner: 'HiromiShikata/test-repository',
        nextActionDate: null,
        nextActionHour: null,
        number: 50,
        org: 'HiromiShikata',
        repo: 'test-repository',
        state: 'OPEN',
        status: null,
        story: null,
        title: 'test-title-agent-1',
        url: 'https://github.com/HiromiShikata/test-repository/issues/50',
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2024-01-01T00:00:00Z'),
        updatedAt: new Date('2024-01-02T00:00:00Z'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: 'developer',
        isRepoArchived: false,
        stateReason: null,
      };
      const expected = { ...expectedBase, agentOptionId: 'AGENT_OPTION_ID_X' };
      expect(result).toEqual(expected);
    });
    it('leaves agentOptionId unset when the Agent custom field has no optionId', () => {
      const { repository } = createApiV3CheerioRestIssueRepository();
      const projectItem: ProjectItem = {
        id: 'test-id-agent-2',
        nameWithOwner: 'HiromiShikata/test-repository',
        number: 51,
        title: 'test-title-agent-2',
        state: 'OPEN',
        url: 'https://github.com/HiromiShikata/test-repository/issues/51',
        body: 'test-body',
        labels: [],
        assignees: [],
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-02T00:00:00Z',
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        isRepoArchived: false,
        stateReason: null,
        customFields: [{ name: 'agent', value: 'developer' }],
      };
      const result = repository.convertProjectItemToIssue(projectItem);
      const expected = {
        assignees: [],
        body: 'test-body',
        estimationMinutes: null,
        isPr: false,
        itemId: 'test-id-agent-2',
        labels: [],
        nameWithOwner: 'HiromiShikata/test-repository',
        nextActionDate: null,
        nextActionHour: null,
        number: 51,
        org: 'HiromiShikata',
        repo: 'test-repository',
        state: 'OPEN',
        status: null,
        story: null,
        title: 'test-title-agent-2',
        url: 'https://github.com/HiromiShikata/test-repository/issues/51',
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2024-01-01T00:00:00Z'),
        updatedAt: new Date('2024-01-02T00:00:00Z'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: 'developer',
        isRepoArchived: false,
        stateReason: null,
      };
      expect(result).toEqual(expected);
    });
  });
  describe('getStoryObjectMap', () => {
    it('keeps two story option instances separate when they share the same display name but have different ids', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project: Project = {
        ...buildTestProject('test-project-id'),
        story: {
          name: 'Story',
          fieldId: 'f-story',
          databaseId: 3,
          stories: [
            {
              id: 'story-option-a',
              name: 'Duplicate Name',
              color: 'GRAY',
              description: '',
            },
            {
              id: 'story-option-b',
              name: 'Duplicate Name',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: {
            id: 'story-option-a',
            name: 'Duplicate Name',
          },
        },
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue();
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(
              'https://github.com/o/r/issues/1',
              'Issue for option A',
            ),
            customFields: [
              buildCustomFieldWithOptionId(
                'Story',
                'Duplicate Name',
                'story-option-a',
              ),
            ],
          },
          {
            ...buildProjectItem(
              'https://github.com/o/r/issues/2',
              'Issue for option B',
            ),
            customFields: [
              buildCustomFieldWithOptionId(
                'Story',
                'Duplicate Name',
                'story-option-b',
              ),
            ],
          },
        ],
        inconsistencyMessage: null,
      });

      const storyObjectMap = await repository.getStoryObjectMap(project);

      expect(storyObjectMap.size).toBe(2);
      expect(
        storyObjectMap.get('story-option-a')?.issues.map((issue) => issue.url),
      ).toEqual(['https://github.com/o/r/issues/1']);
      expect(
        storyObjectMap.get('story-option-b')?.issues.map((issue) => issue.url),
      ).toEqual(['https://github.com/o/r/issues/2']);
    });
  });
  describe('getAllIssues full fetch', () => {
    it('fetches the project and all items when no cache exists', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('test-project-id');
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('test-project-id');

      expect(result.issues).toEqual([]);
      expect(result.project).toBe(project);
      expect(result.cacheUsed).toBe(false);
      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledWith('test-project-id');
      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledTimes(1);
    });

    it('memoizes the refresh so a second call does not fetch again', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('test-project-id'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');
      await repository.getAllIssues('test-project-id');

      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledTimes(1);
    });

    it('writes storyIssueUrlByOptionName built from story-labeled issues into the cache', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      const projectWithStoryOption: Project = {
        ...buildTestProject('test-project-id'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'story-alpha-id',
              name: 'umino / story alpha',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      projectRepository.getProject.mockResolvedValue(projectWithStoryOption);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(
              'https://github.com/o/r/issues/10',
              'umino / story alpha',
            ),
            labels: ['story'],
            customFields: [{ name: 'story', value: 'umino / story alpha' }],
          },
          {
            ...buildProjectItem(
              'https://github.com/o/r/issues/20',
              'regular task',
            ),
            labels: [],
            customFields: [{ name: 'story', value: 'umino / story alpha' }],
          },
        ],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {
          'umino / story alpha': 'https://github.com/o/r/issues/10',
        },
      });
    });

    it('includes story-labeled issues with null story field in storyIssueUrlByOptionName when title matches a story option name during full fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      const projectWithFindMaJob: Project = {
        ...buildTestProject('test-project-id'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'find-ma-job-id',
              name: 'find ma job',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      projectRepository.getProject.mockResolvedValue(projectWithFindMaJob);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(
              'https://github.com/o/r/issues/31124',
              'find ma job',
            ),
            labels: ['story'],
            customFields: [],
          },
        ],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {
          'find ma job': 'https://github.com/o/r/issues/31124',
        },
      });
    });

    it('includes story-labeled issues whose story field is the explicit NO STORY marker in storyIssueUrlByOptionName when title matches a story option name during full fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      const projectWithFindMaJob: Project = {
        ...buildTestProject('test-project-id'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'find-ma-job-id',
              name: 'find ma job',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      projectRepository.getProject.mockResolvedValue(projectWithFindMaJob);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(
              'https://github.com/o/r/issues/31124',
              'find ma job',
            ),
            labels: ['story'],
            customFields: [{ name: 'story', value: 'regular / NO STORY' }],
          },
        ],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {
          'find ma job': 'https://github.com/o/r/issues/31124',
        },
      });
    });

    it('excludes story-labeled issues with null story field and non-matching title from storyIssueUrlByOptionName during full fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      const projectWithKnownStory: Project = {
        ...buildTestProject('test-project-id'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'known-story-id',
              name: 'find ma job',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      projectRepository.getProject.mockResolvedValue(projectWithKnownStory);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(
              'https://github.com/o/r/issues/99999',
              'some unregistered story',
            ),
            labels: ['story'],
            customFields: [],
          },
        ],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).not.toHaveProperty([
        'storyIssueUrlByOptionName',
        'some unregistered story',
      ]);
    });

    it('writes storyOptions derived from project story stories during full fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      const projectWithStories: Project = {
        ...buildTestProject('test-project-id'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 's1',
              name: 'regular / alpha',
              color: 'BLUE',
              description: 'Alpha work',
            },
            {
              id: 's2',
              name: 'regular / beta',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      projectRepository.getProject.mockResolvedValue(projectWithStories);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyOptions: [
          { name: 'regular / alpha', description: 'Alpha work' },
          { name: 'regular / beta', description: '' },
        ],
      });
    });

    it('writes empty storyOptions when project has no story field during full fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('test-project-id'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({ storyOptions: [] });
    });
  });

  it('does not let an older refresh overwrite a newer out-of-order refresh', async () => {
    const {
      repository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      dateRepository,
    } = createApiV3CheerioRestIssueRepository();
    const project = buildTestProject('out-of-order-project');
    dateRepository.now.mockResolvedValue(new Date('2026-12-01T00:00:01Z'));
    localStorageCacheRepository.getSingle.mockResolvedValue(null);
    projectRepository.getProject.mockResolvedValue(project);
    localStorageCacheRepository.setSingle.mockResolvedValue();
    let releaseOld!: (value: {
      issues: ProjectItem[];
      inconsistencyMessage: null;
    }) => void;
    const oldResult = new Promise<{
      issues: ProjectItem[];
      inconsistencyMessage: null;
    }>((resolve) => {
      releaseOld = resolve;
    });
    graphqlProjectItemRepository.fetchProjectItems
      .mockReturnValueOnce(oldResult)
      .mockResolvedValueOnce({
        issues: [buildProjectItem('https://github.com/o/r/issues/1', 'Done')],
        inconsistencyMessage: null,
      });

    const oldRefresh = repository.getAllIssues('out-of-order-project', {
      refresh: true,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const newRefresh = repository.getAllIssues('out-of-order-project', {
      refresh: true,
    });
    await newRefresh;
    releaseOld({
      issues: [
        buildProjectItem('https://github.com/o/r/issues/1', 'Preparation'),
      ],
      inconsistencyMessage: null,
    });
    await oldRefresh;

    const result = await repository.getAllIssues('out-of-order-project');
    expect(result.issues[0].title).toBe('Done');
    const lastCacheWrite =
      localStorageCacheRepository.setSingle.mock.calls.at(-1)?.[1];
    expect(lastCacheWrite).toEqual(
      expect.objectContaining({
        issues: [expect.objectContaining({ title: 'Done' })],
      }),
    );
  });

  describe('getAllIssues full fetch cache preservation', () => {
    const storyIssueUrl = 'https://github.com/o/r/issues/100';
    const freshIssueUrl = 'https://github.com/o/r/issues/1';

    const buildFullFetchTriggeredCache = (issues: object[] = []) => ({
      lastFetchedAt: '2026-07-07T00:50:00.000Z',
      lastFullFetchAt: '2026-07-07T00:00:00.000Z',
      project: buildTestProject('proj-full'),
      issues,
      storyIssueUrlByOptionName: {},
      storyOptions: [],
    });

    it('returns only fresh pagination items when no cache exists', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('proj-full'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [buildProjectItem(freshIssueUrl, 'Fresh Issue')],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getAllIssues('proj-full');

      expect(result.issues.map((i) => i.url)).toEqual([freshIssueUrl]);
    });

    it('preserves a cached story issue absent from fresh pagination', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(
        buildFullFetchTriggeredCache([
          {
            ...buildCachedIssueRecord(storyIssueUrl, 'regular / StoryA'),
            labels: ['story'],
            story: 'regular / StoryA',
          },
        ]),
      );
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('proj-full'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [buildProjectItem(freshIssueUrl, 'Task Issue')],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        {
          ...buildProjectItem(storyIssueUrl, 'regular / StoryA'),
          id: 'item-cached',
          labels: ['story'],
          customFields: [{ name: 'story', value: 'regular / StoryA' }],
          isArchivedFromProject: false,
        },
      ]);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getAllIssues('proj-full');

      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-cached']);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
      expect(result.issues.map((i) => i.url)).toContain(storyIssueUrl);
      expect(result.issues.map((i) => i.url)).toContain(freshIssueUrl);
    });

    it('removes a cached issue absent from fresh pagination when the live check reports it no longer exists', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const removedIssueUrl = 'https://github.com/o/r/issues/900';
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(
        buildFullFetchTriggeredCache([
          buildCachedIssueRecord(removedIssueUrl, 'Removed Issue'),
        ]),
      );
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('proj-full'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [buildProjectItem(freshIssueUrl, 'Fresh Issue')],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getAllIssues('proj-full');

      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-cached']);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
      expect(result.issues.map((i) => i.url)).not.toContain(removedIssueUrl);
      expect(result.issues.map((i) => i.url)).toContain(freshIssueUrl);
    });

    it('removes a cached issue absent from fresh pagination when the live check reports it archived from the project', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const archivedIssueUrl = 'https://github.com/o/r/issues/901';
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(
        buildFullFetchTriggeredCache([
          buildCachedIssueRecord(archivedIssueUrl, 'Archived Issue'),
        ]),
      );
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('proj-full'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [buildProjectItem(freshIssueUrl, 'Fresh Issue')],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        {
          ...buildProjectItem(archivedIssueUrl, 'Archived Issue'),
          id: 'item-cached',
          isArchivedFromProject: true,
        },
      ]);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getAllIssues('proj-full');

      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-cached']);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
      expect(result.issues.map((i) => i.url)).not.toContain(archivedIssueUrl);
      expect(result.issues.map((i) => i.url)).toContain(freshIssueUrl);
    });

    it('updates a cached issue absent from fresh pagination with fresh live-check data when the live check reports it still active', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const stillActiveIssueUrl = 'https://github.com/o/r/issues/902';
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(
        buildFullFetchTriggeredCache([
          buildCachedIssueRecord(stillActiveIssueUrl, 'Stale Title'),
        ]),
      );
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('proj-full'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [buildProjectItem(freshIssueUrl, 'Fresh Issue')],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        {
          ...buildProjectItem(stillActiveIssueUrl, 'Live-Checked Title'),
          id: 'item-cached',
          isArchivedFromProject: false,
        },
      ]);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getAllIssues('proj-full');

      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-cached']);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
      const reconciledIssue = result.issues.find(
        (i) => i.url === stillActiveIssueUrl,
      );
      expect(reconciledIssue?.title).toBe('Live-Checked Title');
      expect(result.issues.map((i) => i.url)).toContain(freshIssueUrl);
    });

    it('uses the fresh pagination entry when a story issue appears in both cache and pagination', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(
        buildFullFetchTriggeredCache([
          {
            ...buildCachedIssueRecord(storyIssueUrl, 'Old Story Title'),
            labels: ['story'],
            story: 'regular / StoryA',
          },
        ]),
      );
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('proj-full'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(storyIssueUrl, 'Updated Story Title'),
            labels: ['story'],
            customFields: [{ name: 'story', value: 'regular / StoryA' }],
          },
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getAllIssues('proj-full');

      const storyIssue = result.issues.find((i) => i.url === storyIssueUrl);
      expect(storyIssue?.title).toBe('Updated Story Title');
    });

    it('includes a story issue from fresh pagination when cache has no story issue', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(
        buildFullFetchTriggeredCache([
          buildCachedIssueRecord(freshIssueUrl, 'Task Issue'),
        ]),
      );
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('proj-full'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(storyIssueUrl, 'regular / StoryA'),
            labels: ['story'],
            customFields: [{ name: 'story', value: 'regular / StoryA' }],
          },
          buildProjectItem(freshIssueUrl, 'Task Issue'),
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getAllIssues('proj-full');

      expect(result.issues.map((i) => i.url)).toContain(storyIssueUrl);
    });

    type FullFetchLastFullFetchAtCase = {
      name: string;
      priorCachedLastFullFetchAt: string | null;
      inconsistencyMessage: string | null;
      expectedLastFullFetchAt: string;
    };

    const fullFetchLastFullFetchAtCases: FullFetchLastFullFetchAtCase[] = [
      {
        name: 'A1: no prior cache, consistent after retry writes the current time',
        priorCachedLastFullFetchAt: null,
        inconsistencyMessage: null,
        expectedLastFullFetchAt: '2026-07-07T02:00:00.000Z',
      },
      {
        name: 'A2: no prior cache, still inconsistent after retry writes the epoch fallback',
        priorCachedLastFullFetchAt: null,
        inconsistencyMessage:
          'fetchProjectItems: still inconsistent after retry',
        expectedLastFullFetchAt: '1970-01-01T00:00:00.000Z',
      },
      {
        name: 'A3: prior cached timestamp, consistent after retry writes the current time',
        priorCachedLastFullFetchAt: '2026-07-07T00:00:00.000Z',
        inconsistencyMessage: null,
        expectedLastFullFetchAt: '2026-07-07T02:00:00.000Z',
      },
      {
        name: 'A4: prior cached timestamp, still inconsistent after retry leaves it unchanged',
        priorCachedLastFullFetchAt: '2026-07-07T00:00:00.000Z',
        inconsistencyMessage:
          'fetchProjectItems: still inconsistent after retry',
        expectedLastFullFetchAt: '2026-07-07T00:00:00.000Z',
      },
    ];

    it.each(fullFetchLastFullFetchAtCases)(
      'writes lastFullFetchAt according to the pagination inconsistency outcome: $name',
      async ({
        priorCachedLastFullFetchAt,
        inconsistencyMessage,
        expectedLastFullFetchAt,
      }) => {
        const {
          repository,
          graphqlProjectItemRepository,
          localStorageCacheRepository,
          projectRepository,
          dateRepository,
        } = createApiV3CheerioRestIssueRepository();
        dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
        localStorageCacheRepository.getSingle.mockResolvedValue(
          priorCachedLastFullFetchAt === null
            ? null
            : {
                lastFetchedAt: priorCachedLastFullFetchAt,
                lastFullFetchAt: priorCachedLastFullFetchAt,
                project: buildTestProject('proj-table-a'),
                issues: [],
                storyIssueUrlByOptionName: {},
                storyOptions: [],
              },
        );
        projectRepository.getProject.mockResolvedValue(
          buildTestProject('proj-table-a'),
        );
        graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
          issues: [buildProjectItem(freshIssueUrl, 'Fresh Issue')],
          inconsistencyMessage,
        });
        localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

        await repository.getAllIssues('proj-table-a');

        const cacheWrite =
          localStorageCacheRepository.setSingle.mock.calls[0][1];
        expect(cacheWrite).toMatchObject({
          lastFullFetchAt: expectedLastFullFetchAt,
        });
      },
    );
  });

  describe('get', () => {
    it('reads the single project item scoped to the given project without consulting the getAllIssues memo', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('test-project-id');
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem('https://github.com/o/r/issues/1', 'live title'),
      );

      await repository.getAllIssues('test-project-id');
      const issue = await repository.get(
        'https://github.com/o/r/issues/1',
        project,
      );

      expect(issue?.title).toBe('live title');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl.mock.calls,
      ).toEqual([['https://github.com/o/r/issues/1', 'test-project-id']]);
    });

    const issueUrlOnTwoProjects = 'https://github.com/o/r/issues/1';

    const buildProjectScopedItem = (
      itemId: string,
      status: string,
      story: string,
      nextActionHour: string,
    ): ProjectItem => ({
      ...buildProjectItem(issueUrlOnTwoProjects, itemId),
      id: itemId,
      customFields: [
        { name: 'Status', value: status },
        { name: 'story', value: story },
        { name: 'nextActionHour', value: nextActionHour },
      ],
    });

    const itemOnOtherProject = buildProjectScopedItem(
      'item-on-other-project',
      'Awaiting Workspace',
      'other story',
      '9',
    );
    const itemOnRequestedProject = buildProjectScopedItem(
      'item-on-requested-project',
      'Preparation',
      'requested story',
      '17',
    );

    const arrangeItemsOnTwoProjects = (
      graphqlProjectItemRepository: ReturnType<
        typeof createApiV3CheerioRestIssueRepository
      >['graphqlProjectItemRepository'],
    ): void => {
      const itemsByProjectId = new Map<string, ProjectItem>([
        ['other-project-id', itemOnOtherProject],
        ['requested-project-id', itemOnRequestedProject],
      ]);
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockImplementation(
        async (_issueUrl: string, projectId?: string) =>
          projectId === undefined
            ? Array.from(itemsByProjectId.values())[0]
            : (itemsByProjectId.get(projectId) ?? null),
      );
    };

    it('returns the project item of the requested project when the issue is on two projects', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      arrangeItemsOnTwoProjects(graphqlProjectItemRepository);

      const issue = await repository.get(
        issueUrlOnTwoProjects,
        buildTestProject('requested-project-id'),
      );

      expect(issue?.itemId).toBe('item-on-requested-project');
      expect(issue?.status).toBe('Preparation');
      expect(issue?.story).toBe('requested story');
      expect(issue?.nextActionHour).toBe(17);
    });

    it('returns null when the issue has project items only on other projects', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      arrangeItemsOnTwoProjects(graphqlProjectItemRepository);

      const issue = await repository.get(
        issueUrlOnTwoProjects,
        buildTestProject('project-without-any-item'),
      );

      expect(issue).toBeNull();
    });
  });

  describe('getAllIssues incremental fetch', () => {
    it('light-scans from the UTC day before the lastFetchedAt UTC day, detail-fetches changed items by id, and upserts by url', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      const freshProject = buildTestProject('cached-project');
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [
          buildCachedIssueRecord(
            'https://github.com/o/r/issues/1',
            'stale title',
          ),
        ],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [
          buildLightItem(
            'item-fresh',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:40:00.000Z',
          ),
          buildLightItem(
            'item-new',
            'https://github.com/o/r/issues/2',
            '2026-07-07T00:44:00.000Z',
          ),
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        buildProjectItem('https://github.com/o/r/issues/1', 'fresh title'),
        buildProjectItem('https://github.com/o/r/issues/2', 'new issue'),
      ]);
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(result.cacheUsed).toBe(true);
      expect(result.project).toBe(freshProject);
      expect(projectRepository.getProject).toHaveBeenCalledWith(
        'cached-project',
      );
      const lightCall =
        graphqlProjectItemRepository.fetchProjectItemsLight.mock.calls[0];
      expect(lightCall[0]).toBe('cached-project');
      expect(lightCall[1]).toBe('updated:>=2026-07-06');
      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-fresh', 'item-new']);
      const titlesByUrl = new Map(
        result.issues.map((issue) => [issue.url, issue.title]),
      );
      expect(titlesByUrl.get('https://github.com/o/r/issues/1')).toBe(
        'fresh title',
      );
      expect(titlesByUrl.get('https://github.com/o/r/issues/2')).toBe(
        'new issue',
      );
      expect(result.issues.map((issue) => issue.itemId)).toEqual([
        'item-cached',
        'item-fresh title',
        'item-new issue',
      ]);
      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toEqual(
        expect.objectContaining({
          lastFetchedAt: '2026-07-07T00:45:00.000Z',
          lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        }),
      );
    });

    it('completes without throwing and updates the cache with only the items received when fetchProjectItemsByIds returns a partial list because one changed item id was tolerated as deleted from the project board', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      const freshProject = buildTestProject('cached-project');
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [
          buildCachedIssueRecord(
            'https://github.com/o/r/issues/1',
            'stale title',
          ),
        ],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [
          buildLightItem(
            'item-fresh',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:40:00.000Z',
          ),
          buildLightItem(
            'item-deleted',
            'https://github.com/o/r/issues/2',
            '2026-07-07T00:44:00.000Z',
          ),
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        buildProjectItem('https://github.com/o/r/issues/1', 'fresh title'),
      ]);
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-fresh', 'item-deleted']);
      expect(result.cacheUsed).toBe(true);
      expect(result.issues).toHaveLength(2);
      expect(result.issues.map((issue) => issue.itemId)).toEqual([
        'item-cached',
        'item-fresh title',
      ]);
      expect(result.issues[1].title).toBe('fresh title');
      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toEqual(
        expect.objectContaining({
          lastFetchedAt: '2026-07-07T00:45:00.000Z',
          lastFullFetchAt: '2026-07-07T00:00:00.000Z',
          issues: [
            expect.objectContaining({
              itemId: 'item-cached',
              title: 'stale title',
            }),
            expect.objectContaining({
              itemId: 'item-fresh title',
              title: 'fresh title',
            }),
          ],
        }),
      );
    });

    it('detail-fetches every light-scanned item without a watermark entry, including one updated before lastFetchedAt minus the clock-skew buffer', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [],
        itemUpdatedAtByItemId: {},
      });
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('cached-project'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [
          buildLightItem(
            'wellBefore',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:20:00.000Z',
          ),
          buildLightItem(
            'withinBuffer',
            'https://github.com/o/r/issues/2',
            '2026-07-07T00:27:00.000Z',
          ),
          buildLightItem(
            'atLastFetched',
            'https://github.com/o/r/issues/3',
            '2026-07-07T00:30:00.000Z',
          ),
          buildLightItem(
            'after',
            'https://github.com/o/r/issues/4',
            '2026-07-07T00:40:00.000Z',
          ),
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith([
        'wellBefore',
        'withinBuffer',
        'atLastFetched',
        'after',
      ]);
    });

    it('applies the skew buffer and the one-day lookback across a UTC-midnight boundary, scanning from two UTC days before today', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:30:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:02:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [],
        itemUpdatedAtByItemId: { beforeBuffer: '2026-07-06T23:55:00.000Z' },
      });
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('cached-project'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [
          buildLightItem(
            'previousDay',
            'https://github.com/o/r/issues/1',
            '2026-07-06T23:58:00.000Z',
          ),
          buildLightItem(
            'beforeBuffer',
            'https://github.com/o/r/issues/2',
            '2026-07-06T23:55:00.000Z',
          ),
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      const lightCall =
        graphqlProjectItemRepository.fetchProjectItemsLight.mock.calls[0];
      expect(lightCall[1]).toBe('updated:>=2026-07-05');
      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['previousDay']);
    });

    it('skips the detail fetch entirely when no light item changed since its watermark', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [
          buildCachedIssueRecord(
            'https://github.com/o/r/issues/1',
            'unchanged title',
          ),
        ],
        itemUpdatedAtByItemId: { stale: '2026-07-07T00:10:00.000Z' },
      });
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('cached-project'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [
          buildLightItem(
            'stale',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:10:00.000Z',
          ),
        ],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).not.toHaveBeenCalled();
      expect(result.cacheUsed).toBe(true);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0].title).toBe('unchanged title');
      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toEqual(
        expect.objectContaining({
          lastFetchedAt: '2026-07-07T00:45:00.000Z',
          lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        }),
      );
    });

    it('performs a full fetch when the hourly gate has elapsed', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:50:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [],
      });
      const freshProject = buildTestProject('fresh-project');
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(result.cacheUsed).toBe(false);
      expect(result.project).toBe(freshProject);
      expect(projectRepository.getProject).toHaveBeenCalledWith(
        'cached-project',
      );
    });

    it('writes storyIssueUrlByOptionName built from story-labeled issues during incremental fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/50',
              'story issue',
            ),
            itemId: 'item-story',
            labels: ['story'],
            story: 'umino / story beta',
            storyOptionId: 'umino-story-beta',
          },
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/51',
              'task issue',
            ),
            itemId: 'item-task',
            labels: [],
            story: 'umino / story beta',
            storyOptionId: 'umino-story-beta',
          },
        ],
      });
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('cached-project'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({ storyIssueUrlByOptionName: {} });
    });

    it('includes story-labeled issues with null story field in storyIssueUrlByOptionName when title matches a story option name during incremental fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      const projectWithFindMaJob: Project = {
        ...buildTestProject('cached-project'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'find-ma-job-id',
              name: 'find ma job',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: projectWithFindMaJob,
        issues: [
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/31124',
              'find ma job',
            ),
            labels: ['story'],
            story: null,
          },
        ],
      });
      projectRepository.getProject.mockResolvedValue(projectWithFindMaJob);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {
          'find ma job': 'https://github.com/o/r/issues/31124',
        },
      });
    });

    it('includes story-labeled issues whose story field is the explicit NO STORY marker in storyIssueUrlByOptionName when title matches a story option name during incremental fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      const projectWithFindMaJob: Project = {
        ...buildTestProject('cached-project'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'find-ma-job-id',
              name: 'find ma job',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: projectWithFindMaJob,
        issues: [
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/31124',
              'find ma job',
            ),
            labels: ['story'],
            story: 'regular / NO STORY',
            storyOptionId: 'no-story-option-id',
          },
        ],
      });
      projectRepository.getProject.mockResolvedValue(projectWithFindMaJob);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {
          'find ma job': 'https://github.com/o/r/issues/31124',
        },
      });
    });

    it('writes storyOptions derived from project story stories during incremental fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [],
      });
      const projectWithStories: Project = {
        ...buildTestProject('cached-project'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 's1',
              name: 'regular / workflow improvement',
              color: 'BLUE',
              description: 'Workflow tasks',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      projectRepository.getProject.mockResolvedValue(projectWithStories);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyOptions: [
          {
            name: 'regular / workflow improvement',
            description: 'Workflow tasks',
          },
        ],
      });
    });

    it('never calls fetchProjectItemByUrl during an incremental fetch even when a cached issue is absent from the light-scan result', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [
          buildCachedIssueRecord(
            'https://github.com/o/r/issues/1',
            'unchanged cached issue',
          ),
        ],
      });
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('cached-project'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [
          buildLightItem(
            'item-new',
            'https://github.com/o/r/issues/2',
            '2026-07-07T00:44:00.000Z',
          ),
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        buildProjectItem('https://github.com/o/r/issues/2', 'new issue'),
      ]);
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
    });

    it('light-scans from the UTC day before the cutoff day and detail-fetches an unwatermarked item updated on the previous UTC day shortly before a cutoff just after midnight', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:20:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:08:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [],
        itemUpdatedAtByItemId: {},
      });
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('cached-project'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [
          buildLightItem(
            'item-delayed-index',
            'https://github.com/o/r/issues/1',
            '2026-07-06T23:58:00.000Z',
          ),
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        {
          ...buildProjectItem(
            'https://github.com/o/r/issues/1',
            'delayed index issue',
          ),
          id: 'item-delayed-index',
          updatedAt: '2026-07-06T23:58:00.000Z',
        },
      ]);
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      const lightCall =
        graphqlProjectItemRepository.fetchProjectItemsLight.mock.calls[0];
      expect(lightCall[1]).toBe('updated:>=2026-07-06');
      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-delayed-index']);
    });

    type IncrementalFetchLastFetchedAtCase = {
      name: string;
      inconsistencyMessage: string | null;
      expectedLastFetchedAt: string;
    };

    const incrementalFetchLastFetchedAtCases: IncrementalFetchLastFetchedAtCase[] =
      [
        {
          name: 'B1: consistent after retry writes the current time',
          inconsistencyMessage: null,
          expectedLastFetchedAt: '2026-07-07T00:45:00.000Z',
        },
        {
          name: 'B2: still inconsistent after retry leaves it unchanged',
          inconsistencyMessage:
            'fetchProjectItemsLight: still inconsistent after retry',
          expectedLastFetchedAt: '2026-07-07T00:30:00.000Z',
        },
      ];

    it.each(incrementalFetchLastFetchedAtCases)(
      'writes lastFetchedAt according to the light-fetch pagination inconsistency outcome: $name',
      async ({ inconsistencyMessage, expectedLastFetchedAt }) => {
        const {
          repository,
          graphqlProjectItemRepository,
          localStorageCacheRepository,
          projectRepository,
          dateRepository,
        } = createApiV3CheerioRestIssueRepository();
        dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
        localStorageCacheRepository.getSingle.mockResolvedValue({
          lastFetchedAt: '2026-07-07T00:30:00.000Z',
          lastFullFetchAt: '2026-07-07T00:00:00.000Z',
          project: buildTestProject('cached-project'),
          issues: [],
          storyIssueUrlByOptionName: {},
          storyOptions: [],
        });
        projectRepository.getProject.mockResolvedValue(
          buildTestProject('cached-project'),
        );
        graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
          lightItems: [],
          inconsistencyMessage,
        });
        localStorageCacheRepository.setSingle.mockResolvedValue();

        await repository.getAllIssues('cached-project');

        const cacheWrite =
          localStorageCacheRepository.setSingle.mock.calls[0][1];
        expect(cacheWrite).toMatchObject({
          lastFetchedAt: expectedLastFetchedAt,
        });
      },
    );
  });

  describe('getAllIssues per-item updatedAt watermark', () => {
    const buildWatermarkedProjectItem = (
      itemId: string,
      url: string,
      updatedAt: string,
    ): ProjectItem => ({
      ...buildProjectItem(url, `title of ${itemId}`),
      id: itemId,
      updatedAt,
    });

    const buildCachedIssueRecordForItem = (itemId: string, url: string) => ({
      ...buildCachedIssueRecord(url, `cached title of ${itemId}`),
      itemId,
    });

    type ItemUpdatedAtWatermarkCase = {
      scenario: string;
      now: string;
      cachedIssues: ReturnType<typeof buildCachedIssueRecordForItem>[];
      storedItemUpdatedAtByItemId:
        Record<string, string> | 'field absent from a legacy cache';
      lightItems: ProjectItemLight[];
      fullFetchItems: ProjectItem[];
      liveProjectItemsOfCachedIssuesAbsentFromFullFetch: ProjectItem[];
      expectedDetailFetchedItemIds: string[];
      expectedResultItemIds: string[];
      expectedItemUpdatedAtByItemId: Record<string, string>;
    };

    const itemUpdatedAtWatermarkCases: ItemUpdatedAtWatermarkCase[] = [
      {
        scenario:
          'an incremental fetch detail-fetches a light item without a watermark entry even when it was updated before lastFetchedAt, and records its updatedAt',
        now: '2026-07-07T00:45:00Z',
        cachedIssues: [
          buildCachedIssueRecordForItem(
            'item-watermarked',
            'https://github.com/o/r/issues/1',
          ),
        ],
        storedItemUpdatedAtByItemId: {
          'item-watermarked': '2026-07-07T00:10:00.000Z',
        },
        lightItems: [
          buildLightItem(
            'item-never-synced',
            'https://github.com/o/r/issues/2',
            '2026-07-06T12:00:00.000Z',
          ),
        ],
        fullFetchItems: [],
        liveProjectItemsOfCachedIssuesAbsentFromFullFetch: [],
        expectedDetailFetchedItemIds: ['item-never-synced'],
        expectedResultItemIds: ['item-never-synced', 'item-watermarked'],
        expectedItemUpdatedAtByItemId: {
          'item-watermarked': '2026-07-07T00:10:00.000Z',
          'item-never-synced': '2026-07-06T12:00:00.000Z',
        },
      },
      {
        scenario:
          'an incremental fetch detail-fetches a light item updated after its watermark even when it was updated before lastFetchedAt, and advances its watermark',
        now: '2026-07-07T00:45:00Z',
        cachedIssues: [
          buildCachedIssueRecordForItem(
            'item-updated',
            'https://github.com/o/r/issues/1',
          ),
        ],
        storedItemUpdatedAtByItemId: {
          'item-updated': '2026-07-07T00:10:00.000Z',
        },
        lightItems: [
          buildLightItem(
            'item-updated',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:20:00.000Z',
          ),
        ],
        fullFetchItems: [],
        liveProjectItemsOfCachedIssuesAbsentFromFullFetch: [],
        expectedDetailFetchedItemIds: ['item-updated'],
        expectedResultItemIds: ['item-updated'],
        expectedItemUpdatedAtByItemId: {
          'item-updated': '2026-07-07T00:20:00.000Z',
        },
      },
      {
        scenario:
          'an incremental fetch skips a light item whose updatedAt equals its watermark even when it was updated after lastFetchedAt, and keeps its watermark',
        now: '2026-07-07T00:45:00Z',
        cachedIssues: [
          buildCachedIssueRecordForItem(
            'item-unchanged',
            'https://github.com/o/r/issues/1',
          ),
        ],
        storedItemUpdatedAtByItemId: {
          'item-unchanged': '2026-07-07T00:40:00.000Z',
        },
        lightItems: [
          buildLightItem(
            'item-unchanged',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:40:00.000Z',
          ),
        ],
        fullFetchItems: [],
        liveProjectItemsOfCachedIssuesAbsentFromFullFetch: [],
        expectedDetailFetchedItemIds: [],
        expectedResultItemIds: ['item-unchanged'],
        expectedItemUpdatedAtByItemId: {
          'item-unchanged': '2026-07-07T00:40:00.000Z',
        },
      },
      {
        scenario:
          'an incremental fetch skips a light item whose updatedAt is older than its watermark even when it was updated after lastFetchedAt, and keeps its watermark',
        now: '2026-07-07T00:45:00Z',
        cachedIssues: [
          buildCachedIssueRecordForItem(
            'item-older',
            'https://github.com/o/r/issues/1',
          ),
        ],
        storedItemUpdatedAtByItemId: {
          'item-older': '2026-07-07T00:42:00.000Z',
        },
        lightItems: [
          buildLightItem(
            'item-older',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:41:00.000Z',
          ),
        ],
        fullFetchItems: [],
        liveProjectItemsOfCachedIssuesAbsentFromFullFetch: [],
        expectedDetailFetchedItemIds: [],
        expectedResultItemIds: ['item-older'],
        expectedItemUpdatedAtByItemId: {
          'item-older': '2026-07-07T00:42:00.000Z',
        },
      },
      {
        scenario:
          'an incremental fetch reads a legacy cache without itemUpdatedAtByItemId and treats every light item as unwatermarked',
        now: '2026-07-07T00:45:00Z',
        cachedIssues: [
          buildCachedIssueRecordForItem(
            'item-legacy-cached',
            'https://github.com/o/r/issues/1',
          ),
        ],
        storedItemUpdatedAtByItemId: 'field absent from a legacy cache',
        lightItems: [
          buildLightItem(
            'item-legacy-cached',
            'https://github.com/o/r/issues/1',
            '2026-07-07T00:10:00.000Z',
          ),
          buildLightItem(
            'item-legacy-new',
            'https://github.com/o/r/issues/2',
            '2026-07-07T00:40:00.000Z',
          ),
        ],
        fullFetchItems: [],
        liveProjectItemsOfCachedIssuesAbsentFromFullFetch: [],
        expectedDetailFetchedItemIds: ['item-legacy-cached', 'item-legacy-new'],
        expectedResultItemIds: ['item-legacy-cached', 'item-legacy-new'],
        expectedItemUpdatedAtByItemId: {
          'item-legacy-cached': '2026-07-07T00:10:00.000Z',
          'item-legacy-new': '2026-07-07T00:40:00.000Z',
        },
      },
      {
        scenario:
          'a full fetch rebuilds the map from exactly the resulting items, dropping the entries of an item removed from the board and of an item without a cached issue',
        now: '2026-07-07T02:00:00Z',
        cachedIssues: [
          buildCachedIssueRecordForItem(
            'item-removed-from-board',
            'https://github.com/o/r/issues/10',
          ),
          buildCachedIssueRecordForItem(
            'item-live-refetched',
            'https://github.com/o/r/issues/11',
          ),
        ],
        storedItemUpdatedAtByItemId: {
          'item-removed-from-board': '2026-07-07T00:10:00.000Z',
          'item-orphan': '2026-07-07T00:15:00.000Z',
          'item-live-refetched': '2026-07-07T00:20:00.000Z',
        },
        lightItems: [],
        fullFetchItems: [
          buildWatermarkedProjectItem(
            'item-fetched-a',
            'https://github.com/o/r/issues/12',
            '2026-07-07T01:10:00.000Z',
          ),
          buildWatermarkedProjectItem(
            'item-fetched-b',
            'https://github.com/o/r/issues/13',
            '2026-07-07T01:50:00.000Z',
          ),
        ],
        liveProjectItemsOfCachedIssuesAbsentFromFullFetch: [
          buildWatermarkedProjectItem(
            'item-live-refetched',
            'https://github.com/o/r/issues/11',
            '2026-07-07T01:30:00.000Z',
          ),
        ],
        expectedDetailFetchedItemIds: [
          'item-removed-from-board',
          'item-live-refetched',
        ],
        expectedResultItemIds: [
          'item-fetched-a',
          'item-fetched-b',
          'item-live-refetched',
        ],
        expectedItemUpdatedAtByItemId: {
          'item-fetched-a': '2026-07-07T01:10:00.000Z',
          'item-fetched-b': '2026-07-07T01:50:00.000Z',
          'item-live-refetched': '2026-07-07T01:30:00.000Z',
        },
      },
    ];

    it.each(itemUpdatedAtWatermarkCases)(
      'writes itemUpdatedAtByItemId and detail-fetches by per-item watermark: $scenario',
      async ({
        now,
        cachedIssues,
        storedItemUpdatedAtByItemId,
        lightItems,
        fullFetchItems,
        liveProjectItemsOfCachedIssuesAbsentFromFullFetch,
        expectedDetailFetchedItemIds,
        expectedResultItemIds,
        expectedItemUpdatedAtByItemId,
      }) => {
        const {
          repository,
          graphqlProjectItemRepository,
          localStorageCacheRepository,
          projectRepository,
          dateRepository,
        } = createApiV3CheerioRestIssueRepository();
        dateRepository.now.mockResolvedValue(new Date(now));
        localStorageCacheRepository.getSingle.mockResolvedValue({
          lastFetchedAt: '2026-07-07T00:30:00.000Z',
          lastFullFetchAt: '2026-07-07T00:00:00.000Z',
          project: buildTestProject('cached-project'),
          issues: cachedIssues,
          storyIssueUrlByOptionName: {},
          storyOptions: [],
          ...(storedItemUpdatedAtByItemId === 'field absent from a legacy cache'
            ? {}
            : { itemUpdatedAtByItemId: storedItemUpdatedAtByItemId }),
        });
        projectRepository.getProject.mockResolvedValue(
          buildTestProject('cached-project'),
        );
        graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
          lightItems,
          inconsistencyMessage: null,
        });
        const detailProjectItems = lightItems.map((lightItem) =>
          buildWatermarkedProjectItem(
            lightItem.id,
            lightItem.url,
            lightItem.updatedAt,
          ),
        );
        graphqlProjectItemRepository.fetchProjectItemsByIds.mockImplementation(
          async (itemIds: string[]) =>
            [
              ...detailProjectItems,
              ...liveProjectItemsOfCachedIssuesAbsentFromFullFetch,
            ].filter((item) => itemIds.includes(item.id)),
        );
        graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
          issues: fullFetchItems,
          inconsistencyMessage: null,
        });
        localStorageCacheRepository.setSingle.mockResolvedValue();

        const result = await repository.getAllIssues('cached-project');

        const detailFetchedItemIds =
          graphqlProjectItemRepository.fetchProjectItemsByIds.mock.calls.flatMap(
            ([itemIds]) => itemIds,
          );
        expect([...detailFetchedItemIds].sort()).toEqual(
          [...expectedDetailFetchedItemIds].sort(),
        );
        expect(
          graphqlProjectItemRepository.fetchProjectItemByUrl,
        ).not.toHaveBeenCalled();
        expect(result.issues.map((issue) => issue.itemId).sort()).toEqual(
          [...expectedResultItemIds].sort(),
        );
        const cacheWrite =
          localStorageCacheRepository.setSingle.mock.calls[0][1];
        expect(cacheWrite).toEqual(
          expect.objectContaining({
            itemUpdatedAtByItemId: expectedItemUpdatedAtByItemId,
          }),
        );
      },
    );

    it('keeps the watermark of an item absent from several consecutive light scans untouched and detail-fetches it on the first cycle it reappears with an updatedAt newer than that watermark', async () => {
      const projectId = 'proj-delayed-item-watermark';
      const cacheKey = `allIssues-${projectId}`;
      const project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      const syncedIssueUrl = 'https://github.com/o/r/issues/1';
      const delayedIssueUrl = 'https://github.com/o/r/issues/2';
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(syncedIssueUrl, 'synced issue'),
            itemId: 'item-synced',
          },
          {
            ...buildCachedIssueRecord(
              delayedIssueUrl,
              'delayed issue before update',
            ),
            itemId: 'item-delayed',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {
          'item-synced': '2026-07-07T00:20:00.000Z',
          'item-delayed': '2026-07-07T00:05:00.000Z',
        },
      });
      const syncedLightItem = buildLightItem(
        'item-synced',
        syncedIssueUrl,
        '2026-07-07T00:20:00.000Z',
      );
      const reappearedDelayedLightItem = buildLightItem(
        'item-delayed',
        delayedIssueUrl,
        '2026-07-07T00:32:00.000Z',
      );
      const updatedDelayedProjectItem: ProjectItem = {
        ...buildProjectItem(delayedIssueUrl, 'delayed issue after update'),
        id: 'item-delayed',
        updatedAt: '2026-07-07T00:32:00.000Z',
      };
      const refreshCycles: { now: string; lightItems: ProjectItemLight[] }[] = [
        { now: '2026-07-07T00:40:00Z', lightItems: [syncedLightItem] },
        { now: '2026-07-07T00:45:00Z', lightItems: [syncedLightItem] },
        { now: '2026-07-07T00:50:00Z', lightItems: [syncedLightItem] },
        {
          now: '2026-07-07T00:55:00Z',
          lightItems: [syncedLightItem, reappearedDelayedLightItem],
        },
      ];
      const observedRefreshCycles: {
        now: string;
        detailFetchedItemIds: string[];
        delayedIssueTitle: string | null;
        storedItemUpdatedAtByItemId: unknown;
      }[] = [];

      for (const refreshCycle of refreshCycles) {
        const {
          repository,
          graphqlProjectItemRepository,
          projectRepository,
          dateRepository,
        } = buildProcessRepository(cache);
        dateRepository.now.mockResolvedValue(new Date(refreshCycle.now));
        projectRepository.getProject.mockResolvedValue(project);
        graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
          lightItems: refreshCycle.lightItems,
          inconsistencyMessage: null,
        });
        graphqlProjectItemRepository.fetchProjectItemsByIds.mockImplementation(
          async (itemIds: string[]) =>
            [updatedDelayedProjectItem].filter((item) =>
              itemIds.includes(item.id),
            ),
        );

        const result = await repository.getAllIssues(projectId);

        const storedCache = await cache.getSingle(cacheKey);
        observedRefreshCycles.push({
          now: refreshCycle.now,
          detailFetchedItemIds:
            graphqlProjectItemRepository.fetchProjectItemsByIds.mock.calls.flatMap(
              ([itemIds]) => itemIds,
            ),
          delayedIssueTitle:
            result.issues.find((issue) => issue.url === delayedIssueUrl)
              ?.title ?? null,
          storedItemUpdatedAtByItemId:
            typeof storedCache === 'object' &&
            storedCache !== null &&
            'itemUpdatedAtByItemId' in storedCache
              ? storedCache.itemUpdatedAtByItemId
              : 'field absent from the stored cache',
        });
      }

      const watermarksWhileDelayedItemIsAbsentFromLightScan = {
        'item-synced': '2026-07-07T00:20:00.000Z',
        'item-delayed': '2026-07-07T00:05:00.000Z',
      };
      expect(observedRefreshCycles).toEqual([
        {
          now: '2026-07-07T00:40:00Z',
          detailFetchedItemIds: [],
          delayedIssueTitle: 'delayed issue before update',
          storedItemUpdatedAtByItemId:
            watermarksWhileDelayedItemIsAbsentFromLightScan,
        },
        {
          now: '2026-07-07T00:45:00Z',
          detailFetchedItemIds: [],
          delayedIssueTitle: 'delayed issue before update',
          storedItemUpdatedAtByItemId:
            watermarksWhileDelayedItemIsAbsentFromLightScan,
        },
        {
          now: '2026-07-07T00:50:00Z',
          detailFetchedItemIds: [],
          delayedIssueTitle: 'delayed issue before update',
          storedItemUpdatedAtByItemId:
            watermarksWhileDelayedItemIsAbsentFromLightScan,
        },
        {
          now: '2026-07-07T00:55:00Z',
          detailFetchedItemIds: ['item-delayed'],
          delayedIssueTitle: 'delayed issue after update',
          storedItemUpdatedAtByItemId: {
            'item-synced': '2026-07-07T00:20:00.000Z',
            'item-delayed': '2026-07-07T00:32:00.000Z',
          },
        },
      ]);
    });
  });

  describe('getAllIssues story option rename detection', () => {
    const buildStoryOption = (
      id: string,
      name: string,
    ): {
      id: string;
      name: string;
      color: 'GRAY';
      description: string;
    } => ({ id, name, color: 'GRAY', description: '' });

    const buildProjectWithStories = (
      id: string,
      stories: { id: string; name: string }[],
    ): Project => ({
      ...buildTestProject(id),
      story: {
        name: 'Story',
        fieldId: 'story-field-id',
        databaseId: 1,
        stories: stories.map((s) => buildStoryOption(s.id, s.name)),
        workflowManagementStory: { id: 'wms-id', name: 'workflow management' },
      },
    });

    it('calls projectRepository.getProject on every incremental fetch cycle', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockResolvedValue(cachedProject);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      expect(projectRepository.getProject).toHaveBeenCalledWith(
        'cached-project',
      );
    });

    it('escalates to full fetch when a story option name changes between cache and fresh project', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Old Story Name' },
      ]);
      const freshProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'New Story Name' },
      ]);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledWith('cached-project');
      expect(
        graphqlProjectItemRepository.fetchProjectItemsLight,
      ).not.toHaveBeenCalled();
      expect(result.cacheUsed).toBe(false);
    });

    it('escalates to full fetch when a cached issue has a story but no storyOptionId (stale cache schema)', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      const freshProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      const staleSchemaIssue = {
        ...buildCachedIssueRecord(
          'https://github.com/o/r/issues/1',
          'Stale schema issue',
        ),
        story: 'Story A',
      };
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [staleSchemaIssue],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledWith('cached-project');
      expect(
        graphqlProjectItemRepository.fetchProjectItemsLight,
      ).not.toHaveBeenCalled();
      expect(result.cacheUsed).toBe(false);
    });

    it('proceeds with incremental fetch when every cached issue already carries a storyOptionId or has no story', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      const freshProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      const issueWithNoStory = {
        ...buildCachedIssueRecord(
          'https://github.com/o/r/issues/2',
          'No story issue',
        ),
        story: null,
      };
      const issueWithBoundStoryOption = {
        ...buildCachedIssueRecord(
          'https://github.com/o/r/issues/3',
          'Bound story issue',
        ),
        story: 'Story A',
        storyOptionId: 'opt-1',
      };
      const issueWithConfirmedNoStoryOption = {
        ...buildCachedIssueRecord(
          'https://github.com/o/r/issues/4',
          'Unmatched story text issue',
        ),
        story: 'Unmatched story text',
        storyOptionId: null,
      };
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [
          issueWithNoStory,
          issueWithBoundStoryOption,
          issueWithConfirmedNoStoryOption,
        ],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.fetchProjectItemsLight,
      ).toHaveBeenCalled();
      expect(result.cacheUsed).toBe(true);
    });

    it('escalates to full fetch when a story option is removed in the fresh project', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
        { id: 'opt-2', name: 'Story B' },
      ]);
      const freshProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledWith('cached-project');
      expect(result.cacheUsed).toBe(false);
    });

    it('proceeds with incremental fetch when story options are unchanged', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      const freshProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).not.toHaveBeenCalled();
      expect(result.cacheUsed).toBe(true);
    });

    it('writes the fresh project (not cache.project) to cache during incremental fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
      ]);
      const freshProject = buildProjectWithStories('cached-project', [
        { id: 'opt-1', name: 'Story A' },
        { id: 'opt-2', name: 'Story B (new)' },
      ]);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toEqual(
        expect.objectContaining({ project: freshProject }),
      );
    });

    it('falls back to cache.project and logs a warning when getProject fails during incremental fetch', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockRejectedValue(
        new Error('network error'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(result.cacheUsed).toBe(true);
      expect(result.project).toBe(cachedProject);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to refresh project metadata'),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('cached-project'),
      );
      warnSpy.mockRestore();
    });

    it('re-throws the error when getProject fails during a full fetch with no cache', async () => {
      const {
        repository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockRejectedValue(
        new Error('project fetch failed'),
      );

      await expect(repository.getAllIssues('cached-project')).rejects.toThrow(
        'project fetch failed',
      );
    });

    it('falls back to cache.project when getProject fails with a transient network error during a full fetch with cache present', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:50:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockRejectedValue(
        Object.assign(
          new Error(
            'Request failed due to a network error: GET https://api.github.com/users/HiromiShikata/projectsV2/48/fields?per_page=100',
          ),
          { name: 'NetworkError' },
        ),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(result.cacheUsed).toBe(true);
      expect(result.project).toBe(cachedProject);
    });

    it('re-throws the error when getProject fails with a non-transient error during a full fetch with cache present', async () => {
      const {
        repository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:50:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });
      projectRepository.getProject.mockRejectedValue(
        new Error('project fetch failed'),
      );

      await expect(repository.getAllIssues('cached-project')).rejects.toThrow(
        'project fetch failed',
      );
    });
  });

  describe('getLastIssuesFetchedAt', () => {
    it('reports null before any fetch has happened for the project', () => {
      const { repository } = createApiV3CheerioRestIssueRepository();

      expect(repository.getLastIssuesFetchedAt('test-project-id')).toBeNull();
    });

    it('reports the full-fetch read time rather than a later moment', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('test-project-id'),
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('test-project-id');

      expect(repository.getLastIssuesFetchedAt('test-project-id')).toBe(
        '2026-07-07T00:00:00.000Z',
      );
    });

    it('reports the incremental-fetch read time and keeps projects independent', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [],
      });
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('cached-project'),
      );
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      await repository.getAllIssues('cached-project');

      expect(repository.getLastIssuesFetchedAt('cached-project')).toBe(
        '2026-07-07T00:45:00.000Z',
      );
      expect(repository.getLastIssuesFetchedAt('other-project')).toBeNull();
    });
  });

  describe('readCachedIssues', () => {
    it('reports null when the project has no cache file yet', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);

      expect(await repository.readCachedIssues('test-project-id')).toBeNull();
    });

    it('reports the cached issues and their read time without reading GitHub', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
      } = createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-12-01T03:23:00.000Z',
        lastFullFetchAt: '2026-12-01T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [],
      });

      expect(await repository.readCachedIssues('cached-project')).toEqual({
        issues: [],
        lastFetchedAt: '2026-12-01T03:23:00.000Z',
      });
      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.fetchProjectItemsLight,
      ).not.toHaveBeenCalled();
      expect(projectRepository.getProject).not.toHaveBeenCalled();
    });

    const readRestoredIssue = async (
      cachedFields: Record<string, unknown>,
    ): Promise<Issue> => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-12-01T03:23:00.000Z',
        lastFullFetchAt: '2026-12-01T00:00:00.000Z',
        project: buildTestProject('cached-project'),
        issues: [
          {
            ...buildCachedIssueRecord('https://github.com/o/r/issues/1', 't'),
            ...cachedFields,
          },
        ],
      });
      const cache = await repository.readCachedIssues('cached-project');
      const restored = cache?.issues[0];
      if (restored === undefined) {
        throw new Error('the cached issue was not restored');
      }
      return restored;
    };

    it.each([
      {
        name: 'an ISO string becomes the same instant as a Date',
        cachedFields: { lastCommentUpdatedAt: '2026-11-30T12:34:56.000Z' },
        expected: new Date('2026-11-30T12:34:56.000Z'),
      },
      {
        name: 'a cached null stays null',
        cachedFields: { lastCommentUpdatedAt: null },
        expected: null,
      },
      {
        name: 'a missing field stays undefined',
        cachedFields: {},
        expected: undefined,
      },
      {
        name: 'an unparsable string becomes null',
        cachedFields: { lastCommentUpdatedAt: 'not-a-date' },
        expected: null,
      },
      {
        name: 'a number becomes null',
        cachedFields: { lastCommentUpdatedAt: 1764506096000 },
        expected: null,
      },
    ])(
      'restores lastCommentUpdatedAt from the cache: $name',
      async ({ cachedFields, expected }) => {
        const restored = await readRestoredIssue(cachedFields);

        expect(restored.lastCommentUpdatedAt).toEqual(expected);
      },
    );

    it.each([
      { field: 'nextActionDate', expected: null },
      { field: 'completionDate50PercentConfidence', expected: null },
      { field: 'updatedAt', expected: undefined },
    ])(
      'restores an unparsable $field as the value used for an absent one',
      async ({ field, expected }) => {
        const restored = await readRestoredIssue({ [field]: 'not-a-date' });

        expect(restored).toMatchObject({ [field]: expected });
        expect(
          Object.values(restored).some(
            (value) => value instanceof Date && Number.isNaN(value.getTime()),
          ),
        ).toBe(false);
      },
    );

    it('restores an unparsable createdAt as a valid Date', async () => {
      const restored = await readRestoredIssue({ createdAt: 'not-a-date' });

      expect(Number.isNaN(restored.createdAt.getTime())).toBe(false);
    });

    it('lets the console lists use case serialise a cache-restored lastCommentUpdatedAt', async () => {
      const restored = await readRestoredIssue({
        status: 'Awaiting Owner',
        assignees: ['tester'],
        lastCommentUpdatedAt: '2026-11-30T12:34:56.000Z',
      });

      const lists = new GenerateConsoleListsUseCase().run({
        project: buildTestProject('cached-project'),
        issues: [restored],
        pjcode: 'demo',
        assigneeLogin: 'tester',
        generatedAt: '2026-12-01T00:00:00Z',
        workflowBlockerStoryName: null,
        urlOfStoryView: null,
        now: new Date('2026-12-01T00:00:00Z'),
      });

      expect(
        lists.prs.items.find((item) => item.url === restored.url)
          ?.lastCommentUpdatedAt,
      ).toBe('2026-11-30T12:34:56.000Z');
    });

    it('keeps rehydrating the other date fields and defaults of a cached issue', async () => {
      const restored = await readRestoredIssue({
        nextActionDate: '2026-12-02T00:00:00.000Z',
        completionDate50PercentConfidence: '2026-12-03T00:00:00.000Z',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-06T00:00:00.000Z',
        stateReason: 'SOMETHING_ELSE',
      });

      expect(restored).toMatchObject({
        nextActionDate: new Date('2026-12-02T00:00:00.000Z'),
        completionDate50PercentConfidence: new Date('2026-12-03T00:00:00.000Z'),
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-06T00:00:00.000Z'),
        closingIssueReferenceUrls: [],
        stateReason: null,
      });
    });
  });

  describe('getAllIssues throws when fetchProjectItems throws', () => {
    it('should not write cache and should propagate error when fetchProjectItems throws', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(
        buildTestProject('test-project-id'),
      );
      const fetchError = new Error(
        'fetchProjectItems: expected 5 items but accumulated 1',
      );
      graphqlProjectItemRepository.fetchProjectItems.mockRejectedValue(
        fetchError,
      );

      await expect(repository.getAllIssues('test-project-id')).rejects.toThrow(
        fetchError,
      );
      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });
  });

  describe('updateStatus on-disk cache', () => {
    it('mirrors the status the owner set into the on-disk cache, not only the in-process memo', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      const project: Project = {
        ...buildTestProject('test-project-id'),
        status: {
          name: 'Status',
          fieldId: 'test-status-field-id',
          statuses: [
            {
              id: 'awaiting-id',
              name: 'Awaiting Workspace',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };
      const issue = {
        nameWithOwner: 'acme/portal',
        number: 38,
        title: 'task',
        state: 'OPEN' as const,
        status: 'Todo',
        story: null,
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        url: 'https://github.com/acme/portal/issues/38',
        assignees: [],
        labels: [],
        org: 'acme',
        repo: 'portal',
        body: '',
        itemId: 'test-item-id',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2024-01-01'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
      };
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-12-01T03:23:00.000Z',
        lastFullFetchAt: '2026-12-01T00:00:00.000Z',
        project,
        issues: [issue],
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();
      await repository.updateStatus(project, issue, 'awaiting-id');

      const written =
        localStorageCacheRepository.setSingle.mock.calls.at(-1)?.[1];
      expect(written).toEqual(
        expect.objectContaining({
          issues: [
            expect.objectContaining({
              itemId: 'test-item-id',
              status: 'Awaiting Workspace',
            }),
          ],
        }),
      );
    });
  });

  describe('updateStatus', () => {
    it('should call graphqlProjectItemRepository.updateProjectField with correct parameters', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      const project = {
        id: 'test-project-id',
        url: 'https://github.com/users/test/projects/1',
        databaseId: 1,
        name: 'test-project',
        status: {
          name: 'Status',
          fieldId: 'test-status-field-id',
          statuses: [],
        },
        nextActionDate: null,
        nextActionHour: null,
        story: null,
        remainingEstimationMinutes: null,
        dependedIssueUrlSeparatedByComma: null,
        completionDate50PercentConfidence: null,
        agent: null,
      };
      const issue = {
        nameWithOwner: 'HiromiShikata/test-repository',
        number: 38,
        title: 'test-title',
        state: 'OPEN' as const,
        status: 'test-status',
        story: null,
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        url: 'https://github.com/HiromiShikata/test-repository/issues/38',
        assignees: [],
        labels: [],
        org: 'HiromiShikata',
        repo: 'test-repository',
        body: 'test-body',
        itemId: 'test-item-id',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2024-01-01'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
      };
      const statusId = 'new-status-id';

      await repository.updateStatus(project, issue, statusId);

      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'test-status-field-id',
        'test-item-id',
        {
          singleSelectOptionId: 'new-status-id',
        },
      );
    });

    it('updates the in-memory getAllIssues memo so subsequent getAllIssues calls reflect the new status', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = {
        ...buildTestProject('proj-1'),
        status: {
          name: 'Status',
          fieldId: 'f-status',
          statuses: [
            {
              id: 'aw-id',
              name: 'Awaiting Workspace',
              color: 'GRAY' as const,
              description: '',
            },
            {
              id: 'prep-id',
              name: 'Preparation',
              color: 'YELLOW' as const,
              description: '',
            },
          ],
        },
      };
      dateRepository.now.mockResolvedValue(
        new Date('2026-01-01T00:00:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem('https://github.com/o/r/issues/1', 'Issue 1'),
            id: 'item-1',
            customFields: [{ name: 'status', value: 'Awaiting Workspace' }],
          },
        ],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      const firstResult = await repository.getAllIssues('proj-1');
      expect(firstResult.issues[0].status).toBe('Awaiting Workspace');

      const issue = firstResult.issues[0];
      await repository.updateStatus(project, issue, 'prep-id');

      const secondResult = await repository.getAllIssues('proj-1');
      expect(secondResult.issues[0].status).toBe('Preparation');
      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledTimes(1);
    });

    it('propagates a ProjectFieldWriteVerificationError thrown by updateProjectField unchanged', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new ProjectFieldWriteVerificationError('item-id', 'field-id', 'A', 'B'),
      );

      const project = {
        id: 'test-project-id',
        url: 'https://github.com/users/test/projects/1',
        databaseId: 1,
        name: 'test-project',
        status: {
          name: 'Status',
          fieldId: 'test-status-field-id',
          statuses: [],
        },
        nextActionDate: null,
        nextActionHour: null,
        story: null,
        remainingEstimationMinutes: null,
        dependedIssueUrlSeparatedByComma: null,
        completionDate50PercentConfidence: null,
        agent: null,
      };
      const issue = {
        nameWithOwner: 'HiromiShikata/test-repository',
        number: 38,
        title: 'test-title',
        state: 'OPEN' as const,
        status: 'test-status',
        story: null,
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        url: 'https://github.com/HiromiShikata/test-repository/issues/38',
        assignees: [],
        labels: [],
        org: 'HiromiShikata',
        repo: 'test-repository',
        body: 'test-body',
        itemId: 'test-item-id',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2024-01-01'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
      };

      await expect(
        repository.updateStatus(project, issue, 'new-status-id'),
      ).rejects.toThrow(ProjectFieldWriteVerificationError);
    });
  });

  describe('getCachedProject', () => {
    it('returns the daemon-cached project without any GraphQL project load', async () => {
      const { repository, localStorageCacheRepository, projectRepository } =
        createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [],
      });

      const result = await repository.getCachedProject('cached-project');

      expect(result).toEqual(cachedProject);
      expect(localStorageCacheRepository.getSingle).toHaveBeenCalledWith(
        'allIssues-cached-project',
      );
      expect(projectRepository.getProject).not.toHaveBeenCalled();
    });

    it('returns null on a cache miss so the caller can fall back to GraphQL', async () => {
      const { repository, localStorageCacheRepository, projectRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);

      const result = await repository.getCachedProject('missing-project');

      expect(result).toBeNull();
      expect(projectRepository.getProject).not.toHaveBeenCalled();
    });

    it('returns null when cached project data does not match the expected Project shape', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        project: { invalid: 'data' },
      });

      const result = await repository.getCachedProject('some-project');

      expect(result).toBeNull();
    });
  });

  describe('updateNextActionDate', () => {
    const projectWithNextActionDate = (): Project => ({
      ...buildTestProject('nad-project'),
      nextActionDate: { name: 'Next Action Date', fieldId: 'nad-field' },
    });

    it('uses the provided project item id and skips the GraphQL item fetch', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      await repository.updateNextActionDate(
        'https://github.com/o/r/issues/1',
        projectWithNextActionDate(),
        new Date('2026-07-20T00:00:00.000Z'),
        'given-item-id',
      );

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith('nad-project', 'nad-field', 'given-item-id', {
        date: '2026-07-20',
      });
    });

    it('falls back to fetchProjectItemByUrl when no project item id is provided', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem('https://github.com/o/r/issues/1', 'fallback'),
      );

      await repository.updateNextActionDate(
        'https://github.com/o/r/issues/1',
        projectWithNextActionDate(),
        new Date('2026-07-20T00:00:00.000Z'),
      );

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith('https://github.com/o/r/issues/1', 'nad-project');
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith('nad-project', 'nad-field', 'item-fallback', {
        date: '2026-07-20',
      });
    });

    it('logs issueUrl and date at the start of the call', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem('https://github.com/o/r/issues/42', 'item'),
      );
      const logSpy = jest
        .spyOn(console, 'log')
        .mockImplementation(() => undefined);

      await repository.updateNextActionDate(
        'https://github.com/o/r/issues/42',
        projectWithNextActionDate(),
        new Date('2026-09-23T00:00:00.000Z'),
      );

      expect(logSpy).toHaveBeenCalledWith(
        'updateNextActionDate: issueUrl=https://github.com/o/r/issues/42 date=2026-09-23',
      );
      logSpy.mockRestore();
    });
  });

  describe('updateNextActionHour', () => {
    const buildProjectWithHourOptions = (
      optionEntries: { id: string; name: string }[],
    ): Project & {
      nextActionHour: NonNullable<Project['nextActionHour']>;
    } => ({
      ...buildTestProject('hour-project'),
      nextActionHour: {
        name: 'Next Action Hour',
        fieldId: 'nah-field',
        options: optionEntries.map((o) => ({
          ...o,
          color: 'GRAY' as const,
          description: '',
        })),
      },
    });

    const testIssue = {
      ...mock<Issue>(),
      itemId: 'test-item-id',
    };

    it('submits singleSelectOptionId when a matching option exists', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      const project = buildProjectWithHourOptions([{ id: 'opt9', name: '9' }]);

      await repository.updateNextActionHour(project, testIssue, 9);

      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith('hour-project', 'nah-field', 'test-item-id', {
        singleSelectOptionId: 'opt9',
      });
    });

    it('falls back to number when no matching option exists', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      const project = buildProjectWithHourOptions([]);

      await repository.updateNextActionHour(project, testIssue, 9);

      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith('hour-project', 'nah-field', 'test-item-id', {
        number: 9,
      });
    });
  });

  describe('replaceDependedIssueUrlField', () => {
    const projectWithDependedIssueUrlField = {
      ...mock<Project>(),
      id: 'test-project-id',
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL separated by comma',
        fieldId: 'depended-field-id',
      },
    };
    const taskIssue = {
      ...mock<Issue>(),
      url: 'https://github.com/owner/repo/issues/1',
      itemId: 'item-1',
    };

    it('overwrites an existing value by writing the new text to the project text field', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();

      await repository.replaceDependedIssueUrlField(
        projectWithDependedIssueUrlField,
        taskIssue,
        'https://github.com/owner/repo/issues/3',
      );

      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'depended-field-id',
        'item-1',
        'https://github.com/owner/repo/issues/3',
      );
      expect(
        graphqlProjectItemRepository.clearProjectField,
      ).not.toHaveBeenCalled();
    });

    it('clears the project field when the value is null', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.clearProjectField.mockResolvedValue();

      await repository.replaceDependedIssueUrlField(
        projectWithDependedIssueUrlField,
        taskIssue,
        null,
      );

      expect(
        graphqlProjectItemRepository.clearProjectField,
      ).toHaveBeenCalledWith('test-project-id', 'depended-field-id', 'item-1');
      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).not.toHaveBeenCalled();
    });

    it('returns skipped when clearing the project field is refused', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.clearProjectField.mockResolvedValue(
        'skipped',
      );

      await expect(
        repository.replaceDependedIssueUrlField(
          projectWithDependedIssueUrlField,
          taskIssue,
          null,
        ),
      ).resolves.toBe('skipped');
    });

    it('does nothing when the project has no depended issue URL field', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();

      await repository.replaceDependedIssueUrlField(
        {
          ...projectWithDependedIssueUrlField,
          dependedIssueUrlSeparatedByComma: null,
        },
        taskIssue,
        'https://github.com/owner/repo/issues/3',
      );

      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.clearProjectField,
      ).not.toHaveBeenCalled();
    });

    it('propagates a non-stale write error', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.updateProjectTextField.mockRejectedValue(
        new Error('write failed'),
      );

      await expect(
        repository.replaceDependedIssueUrlField(
          projectWithDependedIssueUrlField,
          taskIssue,
          'https://github.com/owner/repo/issues/3',
        ),
      ).rejects.toThrow('write failed');
    });
  });

  describe('setDependedIssueUrl', () => {
    const projectWithDependedIssueUrlField = {
      ...mock<Project>(),
      id: 'test-project-id',
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL separated by comma',
        fieldId: 'depended-field-id',
      },
    };
    const prUrl = 'https://github.com/owner/repo/pull/100';
    const issueTargetUrl = 'https://github.com/owner/repo/issues/50';
    const taskIssueUrl = 'https://github.com/owner/repo/issues/1';

    const makeProjectItem = (
      id: string,
      customFields: { name: string; value: string | null }[],
    ): ProjectItem => ({
      ...mock<ProjectItem>(),
      id,
      url: prUrl,
      customFields,
    });

    it('should skip creating a project item and skip setting the field when the target URL is a pull request with no existing project item on the current project (table row 1)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        null,
      );

      await repository.setDependedIssueUrl(
        prUrl,
        projectWithDependedIssueUrlField,
        taskIssueUrl,
      );

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(prUrl, 'test-project-id');
      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).not.toHaveBeenCalled();
    });

    it('should set the field on the existing project item without adding the PR when it already belongs to the current project (table row 2)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        makeProjectItem('existing-project-item-id', []),
      );
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();

      await repository.setDependedIssueUrl(
        prUrl,
        projectWithDependedIssueUrlField,
        taskIssueUrl,
      );

      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'depended-field-id',
        'existing-project-item-id',
        taskIssueUrl,
      );
    });

    it('should add the issue to the current project and set the field when the target URL is an issue with no existing project item on the current project (table row 3)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        null,
      );
      graphqlProjectItemRepository.addIssueToProject.mockResolvedValue(
        'new-project-item-id',
      );
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();

      await repository.setDependedIssueUrl(
        issueTargetUrl,
        projectWithDependedIssueUrlField,
        taskIssueUrl,
      );

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(issueTargetUrl, 'test-project-id');
      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).toHaveBeenCalledWith('test-project-id', issueTargetUrl);
      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'depended-field-id',
        'new-project-item-id',
        taskIssueUrl,
      );
    });

    it('should set the field on the existing project item without adding it when the target URL is an issue that already belongs to the current project (table row 4)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        makeProjectItem('existing-project-item-id-issue', []),
      );
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();

      await repository.setDependedIssueUrl(
        issueTargetUrl,
        projectWithDependedIssueUrlField,
        taskIssueUrl,
      );

      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'depended-field-id',
        'existing-project-item-id-issue',
        taskIssueUrl,
      );
    });

    it('should do nothing when the depended-issue-url field value is already set on the existing project item', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        makeProjectItem('existing-project-item-id', [
          {
            name: 'Depended Issue URL separated by comma',
            value: taskIssueUrl,
          },
        ]),
      );

      await repository.setDependedIssueUrl(
        prUrl,
        projectWithDependedIssueUrlField,
        taskIssueUrl,
      );

      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).not.toHaveBeenCalled();
    });

    describe('live itemId cross-check logging via setDependedIssueUrl', () => {
      afterEach(() => {
        jest.restoreAllMocks();
      });

      it('should log the live itemId cross-check diagnostic line naming operation=update, the PR URL, and the project item id used in the mutation when setting the field on an existing project item', async () => {
        const consoleLogSpy = jest
          .spyOn(console, 'log')
          .mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
          makeProjectItem('existing-project-item-id', []),
        );
        graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();

        await repository.setDependedIssueUrl(
          prUrl,
          projectWithDependedIssueUrlField,
          taskIssueUrl,
        );

        expect(consoleLogSpy).toHaveBeenCalledWith(
          `Depended issue URL field write live itemId cross-check: operation=update issueUrl=${prUrl} itemId=existing-project-item-id liveItemId=existing-project-item-id`,
        );
      });

      it('should log the live itemId cross-check diagnostic line naming the newly created project item id when the target URL is an issue with no existing project item', async () => {
        const consoleLogSpy = jest
          .spyOn(console, 'log')
          .mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
          null,
        );
        graphqlProjectItemRepository.addIssueToProject.mockResolvedValue(
          'new-project-item-id',
        );
        graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();

        await repository.setDependedIssueUrl(
          issueTargetUrl,
          projectWithDependedIssueUrlField,
          taskIssueUrl,
        );

        expect(consoleLogSpy).toHaveBeenCalledWith(
          `Depended issue URL field write live itemId cross-check: operation=update issueUrl=${issueTargetUrl} itemId=new-project-item-id liveItemId=null`,
        );
      });

      it('should log ITEM_ID_MISMATCH with both identifiers when the live re-fetch returns a different project item id than the one used in the mutation', async () => {
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        graphqlProjectItemRepository.fetchProjectItemByUrl
          .mockResolvedValueOnce(
            makeProjectItem('existing-project-item-id', []),
          )
          .mockResolvedValueOnce(makeProjectItem('item-live-different', []));
        graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();

        await repository.setDependedIssueUrl(
          prUrl,
          projectWithDependedIssueUrlField,
          taskIssueUrl,
        );

        expect(consoleWarnSpy).toHaveBeenCalledWith(
          `ITEM_ID_MISMATCH: operation=update issueUrl=${prUrl} itemId=existing-project-item-id liveItemId=item-live-different`,
        );
      });
    });
  });

  describe('setIssueAgentField', () => {
    const agentFieldOptions: FieldOption[] = [];
    const projectWithAgentField: Project = {
      ...mock<Project>(),
      id: 'test-project-id',
      agent: {
        name: 'Agent',
        fieldId: 'agent-field-id',
        options: agentFieldOptions,
      },
    };
    const projectWithNoAgentField: Project = {
      ...mock<Project>(),
      id: 'test-project-id',
      agent: null,
    };
    const issueUrl = 'https://github.com/owner/repo/issues/50';
    const prUrl = 'https://github.com/owner/repo/pull/100';
    const agentOptionId = 'agent-option-id';

    const makeProjectItem = (id: string, url: string): ProjectItem => ({
      ...mock<ProjectItem>(),
      id,
      url,
      customFields: [],
    });

    it('should return immediately and call no repository method when project.agent is null (case 1)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();

      await repository.setIssueAgentField(
        issueUrl,
        projectWithNoAgentField,
        agentOptionId,
      );

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).not.toHaveBeenCalled();
    });

    it('should create the project item and set the agent field when the target URL is an issue with no existing project item (case 2)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        null,
      );
      graphqlProjectItemRepository.addIssueToProject.mockResolvedValue(
        'new-project-item-id',
      );

      await repository.setIssueAgentField(
        issueUrl,
        projectWithAgentField,
        agentOptionId,
      );

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(issueUrl, 'test-project-id');
      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).toHaveBeenCalledWith('test-project-id', issueUrl);
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'agent-field-id',
        'new-project-item-id',
        { singleSelectOptionId: agentOptionId },
      );
    });

    it('should set the agent field on the existing project item without adding it when the target URL is an issue that already has a project item (case 3)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        makeProjectItem('existing-project-item-id', issueUrl),
      );

      await repository.setIssueAgentField(
        issueUrl,
        projectWithAgentField,
        agentOptionId,
      );

      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'agent-field-id',
        'existing-project-item-id',
        { singleSelectOptionId: agentOptionId },
      );
    });

    it('should skip entirely, calling neither addIssueToProject nor updateProjectField, when the target URL is a pull request with no existing project item (case 4)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        null,
      );

      await repository.setIssueAgentField(
        prUrl,
        projectWithAgentField,
        agentOptionId,
      );

      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(prUrl, 'test-project-id');
      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).not.toHaveBeenCalled();
    });

    it('should set the agent field on the existing project item without adding it when the target URL is a pull request that already has a project item (case 5)', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        makeProjectItem('existing-pr-project-item-id', prUrl),
      );

      await repository.setIssueAgentField(
        prUrl,
        projectWithAgentField,
        agentOptionId,
      );

      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith(
        'test-project-id',
        'agent-field-id',
        'existing-pr-project-item-id',
        { singleSelectOptionId: agentOptionId },
      );
    });
  });

  describe('project field write outcome handling', () => {
    const issueUrl = 'https://github.com/owner/repo/issues/50';
    const project: Project & {
      story: NonNullable<Project['story']>;
      nextActionHour: NonNullable<Project['nextActionHour']>;
    } = {
      ...buildTestProject('project-id'),
      agent: { name: 'Agent', fieldId: 'agent-field-id', options: [] },
      nextActionDate: { name: 'Next Action Date', fieldId: 'date-field-id' },
      nextActionHour: {
        name: 'Next Action Hour',
        fieldId: 'hour-field-id',
        options: [],
      },
      story: {
        name: 'Story',
        fieldId: 'story-field-id',
        databaseId: 1,
        stories: [],
        workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
      },
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL separated by comma',
        fieldId: 'depended-field-id',
      },
    };
    const issue: Issue = {
      ...mock<Issue>(),
      url: issueUrl,
      itemId: 'item-id',
      labels: [],
    };
    const issueProjectItem: ProjectItem = {
      ...mock<ProjectItem>(),
      id: issue.itemId,
      url: issueUrl,
      customFields: [],
    };

    it.each([
      {
        name: 'Agent write result is returned unchanged',
        outcome: 'overwrittenByAnotherWriter',
      },
      {
        name: 'Agent write applied result is returned unchanged',
        outcome: 'applied',
      },
      {
        name: 'Agent write skipped result is returned unchanged',
        outcome: 'skipped',
      },
    ] as const)('$name', async ({ outcome }) => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        issueProjectItem,
      );
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        outcome,
      );
      await expect(
        repository.setIssueAgentField(issueUrl, project, 'agent-option-id'),
      ).resolves.toBe(outcome);
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith(project.id, project.agent?.fieldId, issue.itemId, {
        singleSelectOptionId: 'agent-option-id',
      });
    });

    it.each([
      { name: 'project without Agent field', target: 'missingField' },
      { name: 'pull request absent from board', target: 'absentPullRequest' },
    ])('$name returns skipped without writing', async ({ target }) => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        null,
      );
      const result =
        target === 'missingField'
          ? await repository.setIssueAgentField(
              issueUrl,
              { ...project, agent: null },
              'agent-option-id',
            )
          : await repository.setIssueAgentField(
              'https://github.com/owner/repo/pull/100',
              project,
              'agent-option-id',
            );
      expect(result).toBe('skipped');
      expect(
        graphqlProjectItemRepository.addIssueToProject,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).not.toHaveBeenCalled();
    });

    const otherWrites = [
      {
        name: 'status',
        invoke: (repository: ApiV3CheerioRestIssueRepository) =>
          repository.updateStatus(project, issue, 'status-option-id'),
      },
      {
        name: 'story',
        invoke: (repository: ApiV3CheerioRestIssueRepository) =>
          repository.updateStory(project, issue, 'story-option-id'),
      },
      {
        name: 'next action date',
        invoke: (repository: ApiV3CheerioRestIssueRepository) =>
          repository.updateNextActionDate(
            issueUrl,
            project,
            new Date('2026-10-17T00:00:00Z'),
            issue.itemId,
          ),
      },
      {
        name: 'next action hour',
        invoke: (repository: ApiV3CheerioRestIssueRepository) =>
          repository.updateNextActionHour(project, issue, 17),
      },
    ];

    it.each(otherWrites)(
      '$name finishes without returning overwritten outcome',
      async ({ invoke }) => {
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
          'overwrittenByAnotherWriter',
        );
        await expect(invoke(repository)).resolves.toBeUndefined();
        expect(
          graphqlProjectItemRepository.updateProjectField,
        ).toHaveBeenCalledTimes(1);
      },
    );

    it('updates the later-read cache after a skipped status write', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();
      const statusProject = {
        ...project,
        status: {
          name: 'Status',
          fieldId: 'status-field-id',
          statuses: [
            {
              id: 'status-option-id',
              name: 'Preparation',
              color: 'YELLOW' as const,
              description: '',
            },
          ],
        },
      };
      const cachedIssue = {
        ...buildStaleItemTestIssue(issueProjectItem.id, issueProjectItem.url),
        status: 'Awaiting Workspace',
      };
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: new Date().toISOString(),
        lastFullFetchAt: new Date().toISOString(),
        project: statusProject,
        issues: [cachedIssue],
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        issueProjectItem,
      );
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'skipped',
      );

      await expect(
        repository.updateStatus(statusProject, issue, 'status-option-id'),
      ).resolves.toBe('skipped');

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          issues: [expect.objectContaining({ status: 'Preparation' })],
        }),
      );
    });

    it.each(otherWrites)(
      '$name propagates write verification error unchanged',
      async ({ invoke }) => {
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        const error = new ProjectFieldWriteVerificationError(
          issue.itemId,
          'field-id',
          'A',
          'B',
        );
        graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
          error,
        );
        await expect(invoke(repository)).rejects.toBe(error);
      },
    );

    it.each(['overwrittenByAnotherWriter', 'verificationError'])(
      'text-field and depended-issue-URL writers handle %s',
      async (outcome) => {
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
          issueProjectItem,
        );
        const error = new ProjectFieldWriteVerificationError(
          issue.itemId,
          'depended-field-id',
          'A',
          'B',
        );
        if (outcome === 'verificationError') {
          graphqlProjectItemRepository.updateProjectTextField.mockRejectedValue(
            error,
          );
          await expect(
            repository.updateProjectTextField(
              project,
              'depended-field-id',
              issue,
              'value',
            ),
          ).rejects.toBe(error);
          await expect(
            repository.setDependedIssueUrl(
              issueUrl,
              project,
              'https://github.com/owner/repo/issues/51',
            ),
          ).rejects.toBe(error);
        } else {
          graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue(
            undefined,
          );
          await expect(
            repository.updateProjectTextField(
              project,
              'depended-field-id',
              issue,
              'value',
            ),
          ).resolves.toBeUndefined();
          await expect(
            repository.setDependedIssueUrl(
              issueUrl,
              project,
              'https://github.com/owner/repo/issues/51',
            ),
          ).resolves.toBeUndefined();
        }
      },
    );
  });

  describe('getPullRequestChangedFilePaths', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should fetch a single page of changed files and return their paths', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              { filename: 'src/domain/Foo.ts' },
              { filename: 'src/domain/Bar.ts' },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestChangedFilePaths(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toEqual(['src/domain/Foo.ts', 'src/domain/Bar.ts']);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/files?per_page=100&page=1',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should paginate when a page returns exactly 100 entries and stop when fewer are returned', async () => {
      const firstPage: { filename: string }[] = [];
      for (let i = 0; i < 100; i += 1) {
        firstPage.push({ filename: `src/domain/file${i}.ts` });
      }
      const secondPage = [
        { filename: 'src/domain/extra-a.ts' },
        { filename: 'src/domain/extra-b.ts' },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(firstPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(secondPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestChangedFilePaths(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toHaveLength(102);
      expect(result[0]).toBe('src/domain/file0.ts');
      expect(result[99]).toBe('src/domain/file99.ts');
      expect(result[100]).toBe('src/domain/extra-a.ts');
      expect(result[101]).toBe('src/domain/extra-b.ts');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/files?per_page=100&page=1',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/files?per_page=100&page=2',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should throw when the API responds with a non-2xx status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getPullRequestChangedFilePaths(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow('404');
    });

    it('throws a plain Error, not GitHubRateLimitError, when the API responds with a non-2xx non-rate-limited status', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Not Found', { status: 404, statusText: 'Not Found' }),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getPullRequestChangedFilePaths(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.getPullRequestChangedFilePaths(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('getAuthenticatedUserLogin', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should return the login of the authenticated user', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ login: 'octocat' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const login = await repository.getAuthenticatedUserLogin();

      expect(login).toBe('octocat');
    });

    it('should throw a plain Error, not GitHubRateLimitError, when the API responds with a non-rate-limited failing status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Bad credentials' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.getAuthenticatedUserLogin();

      await expect(result).rejects.toThrow(
        /Failed to fetch authenticated user/,
      );
      await expect(result).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(repository.getAuthenticatedUserLogin()).rejects.toThrow(
        GitHubRateLimitError,
      );
    });

    const buildAuthenticatedUserResponse = (login: string): Response =>
      new Response(JSON.stringify({ login }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    it('requests GET /user once and returns the same login when one instance is asked for the login twice', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async () =>
          buildAuthenticatedUserResponse('octocat'),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();

      const firstLogin = await repository.getAuthenticatedUserLogin();
      const secondLogin = await repository.getAuthenticatedUserLogin();

      expect(firstLogin).toBe('octocat');
      expect(secondLogin).toBe('octocat');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/user',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('requests GET /user once when one instance is asked for the login by two concurrent callers', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async () =>
          buildAuthenticatedUserResponse('octocat'),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();

      const logins = await Promise.all([
        repository.getAuthenticatedUserLogin(),
        repository.getAuthenticatedUserLogin(),
      ]);

      expect(logins).toEqual(['octocat', 'octocat']);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('requests GET /user again after a failed call and returns the login of the later successful call', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'Bad credentials' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockImplementation(async () =>
          buildAuthenticatedUserResponse('octocat'),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(repository.getAuthenticatedUserLogin()).rejects.toThrow(
        /Failed to fetch authenticated user/,
      );
      const loginAfterFailure = await repository.getAuthenticatedUserLogin();

      expect(loginAfterFailure).toBe('octocat');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('sends the instance token as a Bearer Authorization header and the GitHub JSON Accept header to GET /user', async () => {
      const requestHeaders: Headers[] = [];
      jest.spyOn(global, 'fetch').mockImplementation(async (_input, init) => {
        requestHeaders.push(new Headers(init?.headers));
        return buildAuthenticatedUserResponse('octocat');
      });
      const { repository } = createApiV3CheerioRestIssueRepository();

      await repository.getAuthenticatedUserLogin();

      expect(
        requestHeaders.map((headers) => ({
          authorization: headers.get('Authorization'),
          accept: headers.get('Accept'),
        })),
      ).toEqual([
        {
          authorization: 'Bearer dummy',
          accept: 'application/vnd.github+json',
        },
      ]);
    });

    it('rejects with the unexpected response shape error when GET /user answers without a login', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(repository.getAuthenticatedUserLogin()).rejects.toThrow(
        'Unexpected response shape when fetching authenticated user',
      );
    });
  });

  describe('approvePullRequest', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should POST an APPROVE review to the GitHub API for the PR', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1, state: 'APPROVED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.approvePullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/reviews',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ event: 'APPROVE' }),
        }),
      );
    });

    it('should include the owner-seen head SHA in the APPROVE review request', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1, state: 'APPROVED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.approvePullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'seen-head-sha',
      );

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/reviews',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            event: 'APPROVE',
            commit_id: 'seen-head-sha',
          }),
        }),
      );
    });

    it('should omit commit_id when the owner-seen head SHA is null', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1, state: 'APPROVED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.approvePullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        null,
      );

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/reviews',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ event: 'APPROVE' }),
        }),
      );
    });

    it('should throw when the API responds with a non-2xx status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Unprocessable Entity', {
          status: 422,
          statusText: 'Unprocessable Entity',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.approvePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow('422');
    });

    it('throws a plain Error, not GitHubRateLimitError, when the API responds with a non-2xx non-rate-limited status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Unprocessable Entity', {
          status: 422,
          statusText: 'Unprocessable Entity',
        }),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.approvePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it("should surface GitHub's reason together with the status when the API rejects the approval", async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Review Can not approve your own pull request',
          }),
          {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.approvePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(
        'Failed to approve PR https://github.com/HiromiShikata/test-repository/pull/42: HTTP 422 Review Can not approve your own pull request',
      );
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.approvePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('closePullRequest', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("should surface GitHub's reason together with the status when the close fails", async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.closePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(
        'Failed to close PR https://github.com/HiromiShikata/test-repository/pull/42: HTTP 404 Not Found',
      );
    });

    it('throws a plain Error, not GitHubRateLimitError, when the close fails with a non-rate-limited status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.closePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('should fall back to the status alone when the error body is not JSON', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Internal Server Error', {
          status: 500,
          statusText: 'Internal Server Error',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.closePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(
        'Failed to close PR https://github.com/HiromiShikata/test-repository/pull/42: HTTP 500',
      );
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.closePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('mergePullRequest', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should PUT to the GitHub merge API with no merge_method when the repository allows merge commits', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.mergePullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/merge',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({}),
        }),
      );
    });

    it('includes the expected head SHA in the merge API body when one is supplied', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await Reflect.apply(repository.mergePullRequest, repository, [
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'expected-head-sha',
      ]);

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/merge',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ sha: 'expected-head-sha' }),
        }),
      );
    });

    it('omits the head SHA from the merge API body when none is supplied', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.mergePullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      const request = fetchSpy.mock.calls[0]?.[1];
      expect(request?.body).toBe(JSON.stringify({}));
      const requestBody = request?.body;
      if (typeof requestBody !== 'string') {
        throw new Error('merge API request body is not a string');
      }
      expect(JSON.parse(requestBody)).not.toHaveProperty('sha');
    });

    it('should fall back to squash merge when the repository disallows merge commits (HTTP 405)', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Merge commits are not allowed on this repository.',
            }),
            { status: 405, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              allow_squash_merge: true,
              allow_rebase_merge: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.mergePullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        3,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/merge',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ merge_method: 'squash' }),
        }),
      );
    });

    it('should fall back to rebase merge when squash merge is also disallowed', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Merge commits are not allowed on this repository.',
            }),
            { status: 405, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              allow_squash_merge: false,
              allow_rebase_merge: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.mergePullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        3,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/merge',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ merge_method: 'rebase' }),
        }),
      );
    });

    it('should throw with the original error when no alternative merge method is available after HTTP 405', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Merge commits are not allowed on this repository.',
            }),
            { status: 405, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              allow_squash_merge: false,
              allow_rebase_merge: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.mergePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(
        'Failed to merge PR https://github.com/HiromiShikata/test-repository/pull/42: HTTP 405 Merge commits are not allowed on this repository.',
      );
    });

    it('should throw when the merge API responds with a non-405 error', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.mergePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(
        'Failed to merge PR https://github.com/HiromiShikata/test-repository/pull/42: HTTP 404 Not Found',
      );
    });

    it('throws a plain Error, not GitHubRateLimitError, when the merge API responds with a non-405 non-rate-limited error', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.mergePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when the initial merge attempt is rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 429,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.mergePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });

    const mergeRetryAfterFallbackFailureCases: {
      name: string;
      retryResponse: Response;
      expectRateLimitError: boolean;
    }[] = [
      {
        name: 'the retry with a fallback merge method is rate-limited with a future reset',
        retryResponse: new Response(
          JSON.stringify({ message: 'API rate limit exceeded' }),
          {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
            },
          },
        ),
        expectRateLimitError: true,
      },
      {
        name: 'the retry with a fallback merge method fails with a non-rate-limited status',
        retryResponse: new Response(
          JSON.stringify({ message: 'Unprocessable Entity' }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        ),
        expectRateLimitError: false,
      },
    ];

    it.each(mergeRetryAfterFallbackFailureCases)(
      'classifies the merge-retry error correctly when $name',
      async (testCase) => {
        jest
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                message: 'Merge commits are not allowed on this repository.',
              }),
              { status: 405, headers: { 'Content-Type': 'application/json' } },
            ),
          )
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                allow_squash_merge: true,
                allow_rebase_merge: true,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          )
          .mockResolvedValueOnce(testCase.retryResponse);

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = repository.mergePullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        );

        if (testCase.expectRateLimitError) {
          await expect(result).rejects.toThrow(GitHubRateLimitError);
        } else {
          await expect(result).rejects.toThrow(/Failed to merge PR/);
          await expect(result).rejects.not.toBeInstanceOf(GitHubRateLimitError);
        }
      },
    );
  });

  describe('rate-limit-aware retry on console operations', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('retries a transient 403 rate-limit response and resolves the operation after a success', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ state: 'closed' }), { status: 200 }),
        );

      const { repository, sleep } = createApiV3CheerioRestIssueRepository();
      await repository.closeIssueByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/42',
        'completed',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledTimes(1);
    });

    it('retries a transient 429 secondary-rate-limit response and resolves the operation after a success', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'You have exceeded a secondary rate limit',
            }),
            { status: 429, headers: { 'retry-after': '1' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              state: 'open',
              merged: false,
              title: 'Issue title',
            }),
            {
              status: 200,
            },
          ),
        );

      const { repository, sleep } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestState(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result.state).toBe('open');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledTimes(1);
    });

    it('does not retry a genuine permission 403 and surfaces a clear permission message', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            message: 'Resource not accessible by integration',
          }),
          { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
        ),
      );

      const { repository, sleep } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.closeIssueByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
          'completed',
        ),
      ).rejects.toThrow(
        'Failed to close issue https://github.com/HiromiShikata/test-repository/issues/42: HTTP 403 permission denied, the token cannot perform this operation Resource not accessible by integration',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('throws a plain Error, not GitHubRateLimitError, when it does not retry a genuine permission 403', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            message: 'Resource not accessible by integration',
          }),
          { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
        ),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.closeIssueByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
          'completed',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('surfaces a clear rate-limit message including the reset time after the bounded retries are exhausted', async () => {
      const resetEpochSeconds = 1700000000;
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(resetEpochSeconds),
          },
        }),
      );

      const { repository, sleep } = createApiV3CheerioRestIssueRepository();
      const expectedResetIso = new Date(resetEpochSeconds * 1000).toISOString();
      await expect(
        repository.closeIssueByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
          'completed',
        ),
      ).rejects.toThrow(
        `Failed to close issue https://github.com/HiromiShikata/test-repository/issues/42: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at ${expectedResetIso})`,
      );

      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(sleep).toHaveBeenCalledTimes(3);
    });

    it('closeIssueByUrl throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.closeIssueByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
          'completed',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });

    it('reopenIssueByUrl sends PATCH with state open and resolves on success', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ state: 'open' }), { status: 200 }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.reopenIssueByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ state: 'open' }),
        }),
      );
    });

    it('reopenIssueByUrl throws with a clear message when the API responds with an error', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Resource not accessible by integration',
          }),
          { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.reopenIssueByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow(
        'Failed to reopen issue https://github.com/HiromiShikata/test-repository/issues/42:',
      );
    });

    it('throws a plain Error, not GitHubRateLimitError, when the API responds with a non-rate-limited 403', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Resource not accessible by integration',
          }),
          { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
        ),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.reopenIssueByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('reopenIssueByUrl throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.reopenIssueByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('getIssueBodyEditHistory', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const bodyEditHistoryIssueUrl =
      'https://github.com/HiromiShikata/test-repository/issues/42';
    const bodyEditHistoryGraphqlApiUrl = 'https://api.github.com/graphql';

    const buildUserContentEditsResponse = (
      nodes: { diff: string | null }[],
      pageInfo: { hasNextPage: boolean; endCursor: string | null },
    ): Response =>
      new Response(
        JSON.stringify({
          data: {
            repository: {
              issue: { userContentEdits: { pageInfo, nodes } },
            },
          },
        }),
        { status: 200 },
      );

    it('returns the body text of every edit across all pages, requesting each page after the previous cursor', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          buildUserContentEditsResponse([{ diff: 'first body' }], {
            hasNextPage: true,
            endCursor: 'cursor-1',
          }),
        )
        .mockResolvedValueOnce(
          buildUserContentEditsResponse([{ diff: '' }], {
            hasNextPage: false,
            endCursor: null,
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueBodyEditHistory(
        bodyEditHistoryIssueUrl,
      );

      expect(result).toEqual(['first body', '']);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy.mock.calls[0][0]).toBe(bodyEditHistoryGraphqlApiUrl);
      const readRequestBody = (init: RequestInit | undefined): string => {
        if (typeof init?.body !== 'string') {
          throw new Error('Expected a string GraphQL request body');
        }
        return init.body;
      };
      const firstRequestBody = readRequestBody(fetchSpy.mock.calls[0][1]);
      expect(firstRequestBody).toContain('userContentEdits');
      const firstRequest: unknown = JSON.parse(firstRequestBody);
      expect(firstRequest).toMatchObject({
        variables: {
          owner: 'HiromiShikata',
          repo: 'test-repository',
          issueNumber: 42,
          after: null,
        },
      });
      const secondRequest: unknown = JSON.parse(
        readRequestBody(fetchSpy.mock.calls[1][1]),
      );
      expect(secondRequest).toMatchObject({ variables: { after: 'cursor-1' } });
    });

    it('returns an empty list when the issue has no recorded edits', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        buildUserContentEditsResponse([], {
          hasNextPage: false,
          endCursor: null,
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueBodyEditHistory(
        bodyEditHistoryIssueUrl,
      );

      expect(result).toEqual([]);
    });

    it('maps an edit with a null diff to an empty body version, because GitHub returns a null diff when an edit leaves the body empty', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          buildUserContentEditsResponse(
            [{ diff: null }, { diff: 'earlier text' }],
            { hasNextPage: false, endCursor: null },
          ),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueBodyEditHistory(
        bodyEditHistoryIssueUrl,
      );

      expect(result).toEqual(['', 'earlier text']);
    });

    it.each([
      {
        name: 'an HTTP error status',
        response: new Response('server error', { status: 500 }),
      },
      {
        name: 'a GraphQL errors array',
        response: new Response(
          JSON.stringify({ errors: [{ message: 'Something failed' }] }),
          { status: 200 },
        ),
      },
      {
        name: 'a missing issue',
        response: new Response(
          JSON.stringify({ data: { repository: { issue: null } } }),
          { status: 200 },
        ),
      },
      {
        name: 'an unexpected response shape',
        response: new Response(JSON.stringify({}), { status: 200 }),
      },
    ])(
      'throws so the caller cannot treat the history as readable when the response has $name',
      async (testCase) => {
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(testCase.response);

        const { repository } = createApiV3CheerioRestIssueRepository();

        await expect(
          repository.getIssueBodyEditHistory(bodyEditHistoryIssueUrl),
        ).rejects.toThrow(/body edit history/);
      },
    );
  });

  describe('getLatestReopenedEventAt', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const buildReopenedEventTestIssue = (): Issue => ({
      nameWithOwner: 'HiromiShikata/test-repository',
      url: 'https://github.com/HiromiShikata/test-repository/issues/42',
      title: 'issue',
      number: 42,
      state: 'OPEN',
      labels: [],
      assignees: [],
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      dependedIssueUrls: [],
      completionDate50PercentConfidence: null,
      status: null,
      story: null,
      org: 'HiromiShikata',
      repo: 'test-repository',
      body: '',
      itemId: 'item-42',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-01-01'),
      author: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      isRepoArchived: false,
      stateReason: null,
    });

    it('returns the most recent created_at among reopened events, ignoring closed/labeled events and an unrelated updated_at field', async () => {
      const events = [
        {
          event: 'reopened',
          created_at: '2024-01-05T00:00:00Z',
          updated_at: '2099-01-01T00:00:00Z',
        },
        { event: 'closed', created_at: '2024-01-06T00:00:00Z' },
        { event: 'reopened', created_at: '2024-01-03T00:00:00Z' },
        { event: 'labeled', created_at: '2024-01-07T00:00:00Z' },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(events), { status: 200 }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getLatestReopenedEventAt(
        buildReopenedEventTestIssue(),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][0]).toContain(
        '/repos/HiromiShikata/test-repository/issues/42/events',
      );
      expect(result).toEqual(new Date('2024-01-05T00:00:00Z'));
    });

    it('follows the rel="next" Link header across pages and returns the overall most recent reopened created_at', async () => {
      const page1Events = [
        { event: 'closed', created_at: '2024-02-01T00:00:00Z' },
        { event: 'reopened', created_at: '2024-02-05T00:00:00Z' },
      ];
      const page2Events = [
        { event: 'reopened', created_at: '2024-02-03T00:00:00Z' },
        { event: 'labeled', created_at: '2024-02-06T00:00:00Z' },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(page1Events), {
            status: 200,
            headers: {
              Link: '<https://api.github.com/repos/HiromiShikata/test-repository/issues/42/events?page=2>; rel="next"',
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(page2Events), { status: 200 }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getLatestReopenedEventAt(
        buildReopenedEventTestIssue(),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy.mock.calls[0][0]).toContain(
        '/repos/HiromiShikata/test-repository/issues/42/events',
      );
      expect(result).toEqual(new Date('2024-02-05T00:00:00Z'));
    });

    it('returns null when the issue has no events at all', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify([]), { status: 200 }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getLatestReopenedEventAt(
        buildReopenedEventTestIssue(),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(result).toBeNull();
    });

    it('returns null when the issue has events but none of them are reopened', async () => {
      const events = [
        { event: 'closed', created_at: '2024-01-06T00:00:00Z' },
        { event: 'labeled', created_at: '2024-01-07T00:00:00Z' },
      ];
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(events), { status: 200 }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getLatestReopenedEventAt(
        buildReopenedEventTestIssue(),
      );

      expect(result).toBeNull();
    });

    const issueEventListingFetchFailureCases: {
      name: string;
      response: Response;
      expectRateLimitError: boolean;
    }[] = [
      {
        name: 'a rate-limited status with a future reset',
        response: new Response(
          JSON.stringify({ message: 'API rate limit exceeded' }),
          {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
            },
          },
        ),
        expectRateLimitError: true,
      },
      {
        name: 'a non-rate-limited status',
        response: new Response(
          JSON.stringify({
            message: 'Resource not accessible by integration',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
        expectRateLimitError: false,
      },
    ];

    it.each(issueEventListingFetchFailureCases)(
      'classifies a failure fetching issue events correctly when the response has $name',
      async (testCase) => {
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(testCase.response);

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        if (testCase.expectRateLimitError) {
          await expect(result).rejects.toThrow(GitHubRateLimitError);
        } else {
          await expect(result).rejects.toThrow(
            /Failed to fetch events for issue/,
          );
          await expect(result).rejects.not.toBeInstanceOf(GitHubRateLimitError);
        }
      },
    );

    const reopenedEventTestIssueUrl =
      'https://github.com/HiromiShikata/test-repository/issues/42';
    const issueEventListingApiUrl =
      'https://api.github.com/repos/HiromiShikata/test-repository/issues/42/events';
    const repositoryIssueEventFeedApiUrl =
      'https://api.github.com/repos/HiromiShikata/test-repository/issues/events';
    const githubGraphqlApiUrl = 'https://api.github.com/graphql';

    type IssueEventListingEvent = {
      id: number;
      event: string;
      created_at: string;
    };

    type ReopenedTimelineGraphqlResponse = {
      httpStatus: number;
      body: unknown;
    };

    type RecordedGraphqlRequest = {
      readsLatestReopenedTimelineItem: boolean;
      variables: unknown;
    };

    type RecordedGraphqlRequestWithReopenedTimelineItemSelection =
      RecordedGraphqlRequest & {
        readsTotalCountOfReopenedTimelineItems: boolean;
        readsCreatedAtOfLatestReopenedTimelineItem: boolean;
      };

    type RecordedRequests = {
      requestUrls: string[];
      graphqlRequests: RecordedGraphqlRequestWithReopenedTimelineItemSelection[];
    };

    type RepositoryIssueEventFeedEvent = {
      event: string;
      created_at: string;
      issue: { number: number };
    };

    type RepositoryIssueEventFeedPageResponse = {
      httpStatus: number;
      body: unknown;
    };

    const expectedReopenedTimelineGraphqlRequest: RecordedGraphqlRequest = {
      readsLatestReopenedTimelineItem: true,
      variables: {
        owner: 'HiromiShikata',
        repo: 'test-repository',
        issueNumber: 42,
      },
    };

    const expectedReopenedTimelineGraphqlRequestReadingTotalCountAndCreatedAt: RecordedGraphqlRequestWithReopenedTimelineItemSelection =
      {
        ...expectedReopenedTimelineGraphqlRequest,
        readsTotalCountOfReopenedTimelineItems: true,
        readsCreatedAtOfLatestReopenedTimelineItem: true,
      };

    const buildReopenedTimelineGraphqlResponse = (
      reopenedNodes: { createdAt: string }[],
      reopenedTimelineItemTotalCount: number,
    ): ReopenedTimelineGraphqlResponse => ({
      httpStatus: 200,
      body: {
        data: {
          repository: {
            issue: {
              timelineItems: {
                totalCount: reopenedTimelineItemTotalCount,
                nodes: reopenedNodes,
              },
            },
          },
        },
      },
    });

    const buildPagedApiUrl = (apiUrl: string, page: number): string =>
      `${apiUrl}?per_page=100&page=${page}`;

    const buildPaginationLinkHeader = (
      apiUrl: string,
      page: number,
      pageCount: number,
    ): Record<string, string> => {
      const linkParts = [
        ...(page > 1
          ? [`<${buildPagedApiUrl(apiUrl, page - 1)}>; rel="prev"`]
          : []),
        ...(page < pageCount
          ? [
              `<${buildPagedApiUrl(apiUrl, page + 1)}>; rel="next"`,
              `<${buildPagedApiUrl(apiUrl, pageCount)}>; rel="last"`,
            ]
          : []),
        ...(page > 1 ? [`<${buildPagedApiUrl(apiUrl, 1)}>; rel="first"`] : []),
      ];
      return linkParts.length === 0 ? {} : { Link: linkParts.join(', ') };
    };

    const buildIssueEventListingCreatedAt = (position: number): string =>
      new Date(Date.parse('2026-09-30T00:00:00Z') + position * 60 * 1000)
        .toISOString()
        .replace('.000Z', 'Z');

    const buildIssueEventListingOldestFirst = (
      eventCount: number,
      reopenedEventPositions: number[],
    ): IssueEventListingEvent[] =>
      Array.from({ length: eventCount }, (_, position) => ({
        id: position + 1,
        event: reopenedEventPositions.includes(position)
          ? 'reopened'
          : 'labeled',
        created_at: buildIssueEventListingCreatedAt(position),
      }));

    const splitIntoPagesOfOneHundred = <PageItem>(
      items: PageItem[],
    ): PageItem[][] =>
      items.length === 0
        ? [[]]
        : Array.from(
            { length: Math.ceil(items.length / 100) },
            (_, pageIndex) =>
              items.slice(pageIndex * 100, (pageIndex + 1) * 100),
          );

    const latestReopenedTimelineItemConnectionInCompactQuery =
      'timelineItems(last:1,itemTypes:[REOPENED_EVENT])';

    const parseGraphqlRequest = (
      init: RequestInit | undefined,
    ): RecordedGraphqlRequestWithReopenedTimelineItemSelection => {
      const parsedBody: unknown =
        typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const query =
        typeof parsedBody === 'object' &&
        parsedBody !== null &&
        'query' in parsedBody &&
        typeof parsedBody.query === 'string'
          ? parsedBody.query
          : '';
      const variables: unknown =
        typeof parsedBody === 'object' &&
        parsedBody !== null &&
        'variables' in parsedBody
          ? parsedBody.variables
          : null;
      const compactQuery = query.replace(/\s+/g, '');
      const connectionIndex = compactQuery.indexOf(
        latestReopenedTimelineItemConnectionInCompactQuery,
      );
      const connectionSelectionSet =
        connectionIndex === -1
          ? ''
          : compactQuery.slice(
              connectionIndex +
                latestReopenedTimelineItemConnectionInCompactQuery.length,
            );
      return {
        readsLatestReopenedTimelineItem: connectionIndex !== -1,
        readsTotalCountOfReopenedTimelineItems:
          connectionSelectionSet.startsWith('{') &&
          connectionSelectionSet.includes('totalCount'),
        readsCreatedAtOfLatestReopenedTimelineItem:
          connectionSelectionSet.startsWith('{') &&
          connectionSelectionSet.includes('createdAt'),
        variables,
      };
    };

    const mockIssueEventListingAndGraphqlAndRecordRequests = (
      issueEventListing: IssueEventListingEvent[],
      reopenedTimelineGraphqlResponse: ReopenedTimelineGraphqlResponse,
      repositoryIssueEventFeedPageResponses: RepositoryIssueEventFeedPageResponse[] = [],
    ): RecordedRequests => {
      const recordedRequests: RecordedRequests = {
        requestUrls: [],
        graphqlRequests: [],
      };
      const responseBuilderByRequestUrl = new Map<string, () => Response>();
      const issueEventListingPages =
        splitIntoPagesOfOneHundred(issueEventListing);
      issueEventListingPages.forEach((pageEvents, pageIndex) => {
        const page = pageIndex + 1;
        responseBuilderByRequestUrl.set(
          buildPagedApiUrl(issueEventListingApiUrl, page),
          () =>
            new Response(JSON.stringify(pageEvents), {
              status: 200,
              headers: buildPaginationLinkHeader(
                issueEventListingApiUrl,
                page,
                issueEventListingPages.length,
              ),
            }),
        );
      });
      repositoryIssueEventFeedPageResponses.forEach(
        (pageResponse, pageIndex) => {
          const page = pageIndex + 1;
          responseBuilderByRequestUrl.set(
            buildPagedApiUrl(repositoryIssueEventFeedApiUrl, page),
            () =>
              new Response(JSON.stringify(pageResponse.body), {
                status: pageResponse.httpStatus,
                headers: buildPaginationLinkHeader(
                  repositoryIssueEventFeedApiUrl,
                  page,
                  repositoryIssueEventFeedPageResponses.length,
                ),
              }),
          );
        },
      );
      jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
        const requestUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        recordedRequests.requestUrls.push(requestUrl);
        if (requestUrl === githubGraphqlApiUrl) {
          recordedRequests.graphqlRequests.push(parseGraphqlRequest(init));
          return new Response(
            JSON.stringify(reopenedTimelineGraphqlResponse.body),
            { status: reopenedTimelineGraphqlResponse.httpStatus },
          );
        }
        const buildResponse = responseBuilderByRequestUrl.get(requestUrl);
        if (buildResponse === undefined) {
          throw new Error(`unexpected request in test: ${requestUrl}`);
        }
        return buildResponse();
      });
      return recordedRequests;
    };

    const findPagedApiUrlPageNumber = (
      apiUrl: string,
      requestUrl: string,
    ): number | null => {
      const pagedApiUrlPrefix = `${apiUrl}?per_page=100&page=`;
      const pageNumberMatch = requestUrl.startsWith(pagedApiUrlPrefix)
        ? /^\d+$/.exec(requestUrl.slice(pagedApiUrlPrefix.length))
        : null;
      return pageNumberMatch === null ? null : Number(pageNumberMatch[0]);
    };

    const findIssueEventListingPageNumber = (
      requestUrl: string,
    ): number | null =>
      findPagedApiUrlPageNumber(issueEventListingApiUrl, requestUrl);

    const findRepositoryIssueEventFeedPageNumber = (
      requestUrl: string,
    ): number | null =>
      findPagedApiUrlPageNumber(repositoryIssueEventFeedApiUrl, requestUrl);

    const listDistinctRequestedPages = (
      requestUrls: string[],
      findPageNumber: (requestUrl: string) => number | null,
    ): number[] => [
      ...new Set(
        requestUrls.flatMap((requestUrl) => {
          const page = findPageNumber(requestUrl);
          return page === null ? [] : [page];
        }),
      ),
    ];

    const summarizeRecordedRequests = (
      recordedRequests: RecordedRequests,
    ): {
      issueEventListingPages: number[];
      repositoryIssueEventFeedRequestUrls: string[];
      graphqlRequests: RecordedGraphqlRequest[];
      unrecognizedRequestUrls: string[];
    } => ({
      issueEventListingPages: [
        ...new Set(
          recordedRequests.requestUrls.flatMap((requestUrl) => {
            const page = findIssueEventListingPageNumber(requestUrl);
            return page === null ? [] : [page];
          }),
        ),
      ],
      repositoryIssueEventFeedRequestUrls: recordedRequests.requestUrls.filter(
        (requestUrl) => requestUrl.startsWith(repositoryIssueEventFeedApiUrl),
      ),
      graphqlRequests: recordedRequests.graphqlRequests.map(
        (graphqlRequest) => ({
          readsLatestReopenedTimelineItem:
            graphqlRequest.readsLatestReopenedTimelineItem,
          variables: graphqlRequest.variables,
        }),
      ),
      unrecognizedRequestUrls: recordedRequests.requestUrls.filter(
        (requestUrl) =>
          requestUrl !== githubGraphqlApiUrl &&
          findIssueEventListingPageNumber(requestUrl) === null &&
          !requestUrl.startsWith(repositoryIssueEventFeedApiUrl),
      ),
    });

    const summarizeRecordedRequestsWithRepositoryIssueEventFeedPages = (
      recordedRequests: RecordedRequests,
    ): {
      issueEventListingPages: number[];
      repositoryIssueEventFeedPages: number[];
      graphqlRequests: RecordedGraphqlRequestWithReopenedTimelineItemSelection[];
      unrecognizedRequestUrls: string[];
    } => ({
      issueEventListingPages: listDistinctRequestedPages(
        recordedRequests.requestUrls,
        findIssueEventListingPageNumber,
      ),
      repositoryIssueEventFeedPages: listDistinctRequestedPages(
        recordedRequests.requestUrls,
        findRepositoryIssueEventFeedPageNumber,
      ),
      graphqlRequests: recordedRequests.graphqlRequests,
      unrecognizedRequestUrls: recordedRequests.requestUrls.filter(
        (requestUrl) =>
          requestUrl !== githubGraphqlApiUrl &&
          findIssueEventListingPageNumber(requestUrl) === null &&
          findRepositoryIssueEventFeedPageNumber(requestUrl) === null,
      ),
    });

    const reopenedTimelineItemCreatedAtAtListingLimit = '2026-10-01T03:15:10Z';

    const shiftIsoTimestampBySeconds = (
      isoTimestamp: string,
      seconds: number,
    ): string =>
      new Date(Date.parse(isoTimestamp) + seconds * 1000)
        .toISOString()
        .replace('.000Z', 'Z');

    const buildRepositoryIssueEventFeedEvent = (
      event: string,
      createdAt: string,
      issueNumber: number,
    ): RepositoryIssueEventFeedEvent => ({
      event,
      created_at: createdAt,
      issue: { number: issueNumber },
    });

    const otherIssueFeedEventCycle: { event: string; issueNumber: number }[] = [
      { event: 'labeled', issueNumber: 43 },
      { event: 'reopened', issueNumber: 4 },
      { event: 'closed', issueNumber: 420 },
      { event: 'reopened', issueNumber: 142 },
      { event: 'assigned', issueNumber: 7 },
    ];

    const buildOtherIssueFeedEventsNewestFirst = (
      eventCount: number,
      newestCreatedAt: string,
    ): RepositoryIssueEventFeedEvent[] =>
      Array.from({ length: eventCount }, (_, position) => {
        const otherIssueFeedEvent =
          otherIssueFeedEventCycle[position % otherIssueFeedEventCycle.length];
        return buildRepositoryIssueEventFeedEvent(
          otherIssueFeedEvent.event,
          shiftIsoTimestampBySeconds(newestCreatedAt, -10 * position),
          otherIssueFeedEvent.issueNumber,
        );
      });

    const buildRepositoryIssueEventFeedPageResponses = (
      feedPages: unknown[][],
    ): RepositoryIssueEventFeedPageResponse[] =>
      feedPages.map((pageEvents) => ({ httpStatus: 200, body: pageEvents }));

    const issueEventListingBelowThresholdCases: {
      name: string;
      eventCount: number;
      reopenedEventPositions: number[];
      expectedLatestReopenedAt: Date | null;
      expectedIssueEventListingPages: number[];
    }[] = [
      {
        name: '309 events whose newest reopened event is on the last page',
        eventCount: 309,
        reopenedEventPositions: [10, 305],
        expectedLatestReopenedAt: new Date('2026-09-30T05:05:00Z'),
        expectedIssueEventListingPages: [1, 2, 3, 4],
      },
      {
        name: '309 events without a reopened event',
        eventCount: 309,
        reopenedEventPositions: [],
        expectedLatestReopenedAt: null,
        expectedIssueEventListingPages: [1, 2, 3, 4],
      },
      {
        name: '3 events on a single page',
        eventCount: 3,
        reopenedEventPositions: [0, 1],
        expectedLatestReopenedAt: new Date('2026-09-30T00:01:00Z'),
        expectedIssueEventListingPages: [1],
      },
    ];

    it.each(issueEventListingBelowThresholdCases)(
      'returns the newest reopened created_at of an issue event listing below 310 events without sending a GraphQL request: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(
              testCase.eventCount,
              testCase.reopenedEventPositions,
            ),
            buildReopenedTimelineGraphqlResponse(
              [{ createdAt: '2026-09-30T06:00:00Z' }],
              1,
            ),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        expect(result).toEqual(testCase.expectedLatestReopenedAt);
        expect(summarizeRecordedRequests(recordedRequests)).toEqual({
          issueEventListingPages: testCase.expectedIssueEventListingPages,
          repositoryIssueEventFeedRequestUrls: [],
          graphqlRequests: [],
          unrecognizedRequestUrls: [],
        });
      },
    );

    const reopenedTimelineItemFoundCases: {
      name: string;
      eventCount: number;
      reopenedEventPositions: number[];
      reopenedTimelineItemCreatedAt: string;
      reopenedTimelineItemTotalCount: number;
    }[] = [
      {
        name: 'the reopened item is later than every event of a 310-event listing',
        eventCount: 310,
        reopenedEventPositions: [100, 305],
        reopenedTimelineItemCreatedAt: '2026-09-30T07:09:52Z',
        reopenedTimelineItemTotalCount: 3,
      },
      {
        name: 'the reopened item is later than every event of a 310-event listing without a reopened event',
        eventCount: 310,
        reopenedEventPositions: [],
        reopenedTimelineItemCreatedAt: '2026-09-30T07:09:52Z',
        reopenedTimelineItemTotalCount: 1,
      },
      {
        name: 'the reopened item is the newest reopened event of a 310-event listing',
        eventCount: 310,
        reopenedEventPositions: [100, 305],
        reopenedTimelineItemCreatedAt: '2026-09-30T05:05:00Z',
        reopenedTimelineItemTotalCount: 2,
      },
      {
        name: 'the reopened item is the newest reopened event of a 400-event listing',
        eventCount: 400,
        reopenedEventPositions: [100, 399],
        reopenedTimelineItemCreatedAt: '2026-09-30T06:39:00Z',
        reopenedTimelineItemTotalCount: 2,
      },
      {
        name: 'the timeline reports 309 reopened items, one below the GraphQL listing limit of 310',
        eventCount: 310,
        reopenedEventPositions: [100, 305],
        reopenedTimelineItemCreatedAt: '2026-09-30T07:09:52Z',
        reopenedTimelineItemTotalCount: 309,
      },
    ];

    it.each(reopenedTimelineItemFoundCases)(
      'returns the createdAt of the latest reopened timeline item read by one GraphQL request when the issue event listing holds 310 or more events: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(
              testCase.eventCount,
              testCase.reopenedEventPositions,
            ),
            buildReopenedTimelineGraphqlResponse(
              [{ createdAt: testCase.reopenedTimelineItemCreatedAt }],
              testCase.reopenedTimelineItemTotalCount,
            ),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        expect(result).toEqual(
          new Date(testCase.reopenedTimelineItemCreatedAt),
        );
        expect(summarizeRecordedRequests(recordedRequests)).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedRequestUrls: [],
          graphqlRequests: [expectedReopenedTimelineGraphqlRequest],
          unrecognizedRequestUrls: [],
        });
      },
    );

    const reopenedTimelineItemAbsentCases: {
      name: string;
      reopenedEventPositions: number[];
    }[] = [
      {
        name: 'the 310-event listing has reopened events',
        reopenedEventPositions: [100, 305],
      },
      {
        name: 'the 310-event listing has no reopened event',
        reopenedEventPositions: [],
      },
    ];

    it.each(reopenedTimelineItemAbsentCases)(
      'returns null when the issue event listing holds 310 or more events and the GraphQL timeline holds no reopened item: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(
              310,
              testCase.reopenedEventPositions,
            ),
            buildReopenedTimelineGraphqlResponse([], 0),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        expect(result).toBeNull();
        expect(summarizeRecordedRequests(recordedRequests)).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedRequestUrls: [],
          graphqlRequests: [expectedReopenedTimelineGraphqlRequest],
          unrecognizedRequestUrls: [],
        });
      },
    );

    const reopenedTimelineGraphqlFailureCases: {
      name: string;
      reopenedTimelineGraphqlResponse: ReopenedTimelineGraphqlResponse;
    }[] = [
      {
        name: 'the GraphQL request responds with HTTP 502',
        reopenedTimelineGraphqlResponse: {
          httpStatus: 502,
          body: { message: 'Bad Gateway' },
        },
      },
      {
        name: 'the GraphQL response carries errors alongside a reopened item',
        reopenedTimelineGraphqlResponse: {
          httpStatus: 200,
          body: {
            data: {
              repository: {
                issue: {
                  timelineItems: {
                    totalCount: 1,
                    nodes: [{ createdAt: '2026-09-30T07:09:52Z' }],
                  },
                },
              },
            },
            errors: [
              {
                type: 'FORBIDDEN',
                message: 'Resource not accessible by integration',
              },
            ],
          },
        },
      },
      {
        name: 'the GraphQL response has a null issue',
        reopenedTimelineGraphqlResponse: {
          httpStatus: 200,
          body: { data: { repository: { issue: null } } },
        },
      },
      {
        name: 'the GraphQL response has a null repository',
        reopenedTimelineGraphqlResponse: {
          httpStatus: 200,
          body: { data: { repository: null } },
        },
      },
      {
        name: 'the GraphQL response has an issue without timelineItems',
        reopenedTimelineGraphqlResponse: {
          httpStatus: 200,
          body: { data: { repository: { issue: {} } } },
        },
      },
    ];

    it.each(reopenedTimelineGraphqlFailureCases)(
      'throws an error naming the issue URL when the GraphQL request for the latest reopened timeline item fails or lacks the timeline: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(310, [100, 305]),
            testCase.reopenedTimelineGraphqlResponse,
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const latestReopenedEventAt = repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        await expect(latestReopenedEventAt).rejects.toBeInstanceOf(Error);
        await expect(latestReopenedEventAt).rejects.toThrow(
          reopenedEventTestIssueUrl,
        );
        await expect(latestReopenedEventAt).rejects.not.toBeInstanceOf(
          GitHubRateLimitError,
        );
        expect(summarizeRecordedRequests(recordedRequests)).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedRequestUrls: [],
          graphqlRequests: [expectedReopenedTimelineGraphqlRequest],
          unrecognizedRequestUrls: [],
        });
      },
    );

    it('throws GitHubRateLimitError, not a generic Error, when the GraphQL request for the latest reopened timeline item fails with a rate-limited status', async () => {
      mockIssueEventListingAndGraphqlAndRecordRequests(
        buildIssueEventListingOldestFirst(310, [100, 305]),
        {
          httpStatus: 429,
          body: { message: 'API rate limit exceeded for installation ID 1.' },
        },
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.getLatestReopenedEventAt(buildReopenedEventTestIssue()),
      ).rejects.toThrow(GitHubRateLimitError);
    });

    const reopenedTimelineGraphqlResponseAtListingLimit =
      buildReopenedTimelineGraphqlResponse(
        [{ createdAt: reopenedTimelineItemCreatedAtAtListingLimit }],
        310,
      );

    const laterOtherIssueFeedPage = buildOtherIssueFeedEventsNewestFirst(
      100,
      '2026-10-01T04:49:37Z',
    );

    const reopenedTimelineGraphqlRequestCases: {
      name: string;
      reopenedTimelineGraphqlResponse: ReopenedTimelineGraphqlResponse;
      repositoryIssueEventFeedPageResponses: RepositoryIssueEventFeedPageResponse[];
      expectedRepositoryIssueEventFeedPages: number[];
    }[] = [
      {
        name: 'the timeline reports 5 reopened items',
        reopenedTimelineGraphqlResponse: buildReopenedTimelineGraphqlResponse(
          [{ createdAt: '2026-09-30T07:09:52Z' }],
          5,
        ),
        repositoryIssueEventFeedPageResponses: [],
        expectedRepositoryIssueEventFeedPages: [],
      },
      {
        name: 'the timeline reports no reopened item',
        reopenedTimelineGraphqlResponse: buildReopenedTimelineGraphqlResponse(
          [],
          0,
        ),
        repositoryIssueEventFeedPageResponses: [],
        expectedRepositoryIssueEventFeedPages: [],
      },
      {
        name: 'the timeline reports 310 reopened items and feed page 1 lists a later reopened event of the issue',
        reopenedTimelineGraphqlResponse:
          reopenedTimelineGraphqlResponseAtListingLimit,
        repositoryIssueEventFeedPageResponses:
          buildRepositoryIssueEventFeedPageResponses([
            [
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:49:37Z',
                42,
              ),
              ...buildOtherIssueFeedEventsNewestFirst(
                99,
                '2026-10-01T04:49:27Z',
              ),
            ],
          ]),
        expectedRepositoryIssueEventFeedPages: [1],
      },
    ];

    it.each(reopenedTimelineGraphqlRequestCases)(
      'sends exactly one GraphQL request reading totalCount and the createdAt of the latest reopened timeline item of the issue when the issue event listing holds 310 or more events: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(310, [100, 305]),
            testCase.reopenedTimelineGraphqlResponse,
            testCase.repositoryIssueEventFeedPageResponses,
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        await repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        expect(
          summarizeRecordedRequestsWithRepositoryIssueEventFeedPages(
            recordedRequests,
          ),
        ).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedPages:
            testCase.expectedRepositoryIssueEventFeedPages,
          graphqlRequests: [
            expectedReopenedTimelineGraphqlRequestReadingTotalCountAndCreatedAt,
          ],
          unrecognizedRequestUrls: [],
        });
      },
    );

    const reopenedEventOfIssueInRepositoryIssueEventFeedCases: {
      name: string;
      repositoryIssueEventFeedPages: RepositoryIssueEventFeedEvent[][];
      expectedLatestReopenedAt: Date;
      expectedRepositoryIssueEventFeedPages: number[];
    }[] = [
      {
        name: 'a reopened event of the issue is the newest event on feed page 1 of 2',
        repositoryIssueEventFeedPages: [
          [
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T04:49:37Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(99, '2026-10-01T04:49:27Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T04:32:00Z'),
        ],
        expectedLatestReopenedAt: new Date('2026-10-01T04:49:37Z'),
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a reopened event of the issue on feed page 1 follows reopened events of issues 420 and 4 and a closed event of the issue',
        repositoryIssueEventFeedPages: [
          [
            buildRepositoryIssueEventFeedEvent(
              'labeled',
              '2026-10-01T04:49:50Z',
              43,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T04:49:45Z',
              420,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T04:49:40Z',
              4,
            ),
            buildRepositoryIssueEventFeedEvent(
              'closed',
              '2026-10-01T04:49:38Z',
              42,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T04:48:04Z',
              42,
            ),
            buildRepositoryIssueEventFeedEvent(
              'labeled',
              '2026-10-01T04:47:00Z',
              42,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T04:45:09Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(93, '2026-10-01T04:45:00Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T04:29:00Z'),
        ],
        expectedLatestReopenedAt: new Date('2026-10-01T04:48:04Z'),
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a reopened event of the issue is on feed page 2 after a full page of events of other issues, with a third page available',
        repositoryIssueEventFeedPages: [
          laterOtherIssueFeedPage,
          [
            ...buildOtherIssueFeedEventsNewestFirst(30, '2026-10-01T04:32:00Z'),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T04:27:00Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(69, '2026-10-01T04:26:50Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T04:15:00Z'),
        ],
        expectedLatestReopenedAt: new Date('2026-10-01T04:27:00Z'),
        expectedRepositoryIssueEventFeedPages: [1, 2],
      },
      {
        name: 'the first reopened event of the issue in the feed is the latest reopened timeline item itself on feed page 2, with a third page available',
        repositoryIssueEventFeedPages: [
          laterOtherIssueFeedPage,
          [
            ...buildOtherIssueFeedEventsNewestFirst(20, '2026-10-01T03:20:00Z'),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              reopenedTimelineItemCreatedAtAtListingLimit,
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(79, '2026-10-01T03:15:00Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T03:01:00Z'),
        ],
        expectedLatestReopenedAt: new Date(
          reopenedTimelineItemCreatedAtAtListingLimit,
        ),
        expectedRepositoryIssueEventFeedPages: [1, 2],
      },
    ];

    it.each(reopenedEventOfIssueInRepositoryIssueEventFeedCases)(
      'returns the created_at of the first reopened event of the issue listed by the repository-wide issue event feed when the GraphQL timeline reports 310 reopened items: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(310, [100, 305]),
            reopenedTimelineGraphqlResponseAtListingLimit,
            buildRepositoryIssueEventFeedPageResponses(
              testCase.repositoryIssueEventFeedPages,
            ),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        expect(result).toEqual(testCase.expectedLatestReopenedAt);
        expect(
          summarizeRecordedRequestsWithRepositoryIssueEventFeedPages(
            recordedRequests,
          ),
        ).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedPages:
            testCase.expectedRepositoryIssueEventFeedPages,
          graphqlRequests: [
            expectedReopenedTimelineGraphqlRequestReadingTotalCountAndCreatedAt,
          ],
          unrecognizedRequestUrls: [],
        });
      },
    );

    const eventEarlierThanReopenedTimelineItemInRepositoryIssueEventFeedCases: {
      name: string;
      repositoryIssueEventFeedPages: RepositoryIssueEventFeedEvent[][];
      expectedRepositoryIssueEventFeedPages: number[];
    }[] = [
      {
        name: 'the newest event on feed page 1 is an event of another issue earlier than the latest reopened timeline item, followed by an older reopened event of the issue',
        repositoryIssueEventFeedPages: [
          [
            buildRepositoryIssueEventFeedEvent(
              'labeled',
              '2026-10-01T03:15:00Z',
              43,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:10:00Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(98, '2026-10-01T03:09:50Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T02:53:00Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a closed event of another issue one second earlier than the latest reopened timeline item follows later events on feed page 1',
        repositoryIssueEventFeedPages: [
          [
            ...buildOtherIssueFeedEventsNewestFirst(50, '2026-10-01T04:49:37Z'),
            buildRepositoryIssueEventFeedEvent(
              'closed',
              '2026-10-01T03:15:09Z',
              43,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:14:00Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(48, '2026-10-01T03:13:50Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T03:05:00Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'the newest event on feed page 2 is earlier than the latest reopened timeline item after a full page of later events, with a third page available',
        repositoryIssueEventFeedPages: [
          laterOtherIssueFeedPage,
          [
            ...buildOtherIssueFeedEventsNewestFirst(10, '2026-10-01T03:15:00Z'),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:13:00Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(89, '2026-10-01T03:12:50Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T02:58:00Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1, 2],
      },
      {
        name: 'the event earlier than the latest reopened timeline item is a labeled event of the issue itself',
        repositoryIssueEventFeedPages: [
          [
            ...buildOtherIssueFeedEventsNewestFirst(10, '2026-10-01T04:49:37Z'),
            buildRepositoryIssueEventFeedEvent(
              'labeled',
              '2026-10-01T03:14:59Z',
              42,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:00:00Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(88, '2026-10-01T02:59:50Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T02:45:00Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'the event earlier than the latest reopened timeline item is a reopened event of issue 4',
        repositoryIssueEventFeedPages: [
          [
            ...buildOtherIssueFeedEventsNewestFirst(10, '2026-10-01T04:49:37Z'),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:15:00Z',
              4,
            ),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:05:00Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(88, '2026-10-01T03:04:50Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T02:50:00Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'the event earlier than the latest reopened timeline item is a reopened event of the issue itself sixty seconds earlier, following later events of other issues on feed page 1',
        repositoryIssueEventFeedPages: [
          [
            ...buildOtherIssueFeedEventsNewestFirst(50, '2026-10-01T04:49:37Z'),
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:14:10Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(49, '2026-10-01T03:14:00Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T03:05:00Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'the newest event on feed page 1 is a reopened event of the issue itself sixty seconds earlier than the latest reopened timeline item',
        repositoryIssueEventFeedPages: [
          [
            buildRepositoryIssueEventFeedEvent(
              'reopened',
              '2026-10-01T03:14:10Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(99, '2026-10-01T03:14:00Z'),
          ],
          buildOtherIssueFeedEventsNewestFirst(100, '2026-10-01T02:57:00Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
    ];

    it.each(
      eventEarlierThanReopenedTimelineItemInRepositoryIssueEventFeedCases,
    )(
      'returns the createdAt of the latest reopened timeline item and stops reading the repository-wide issue event feed once it lists an event earlier than that item before any reopened event of the issue: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(310, [100, 305]),
            reopenedTimelineGraphqlResponseAtListingLimit,
            buildRepositoryIssueEventFeedPageResponses(
              testCase.repositoryIssueEventFeedPages,
            ),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        expect(result).toEqual(
          new Date(reopenedTimelineItemCreatedAtAtListingLimit),
        );
        expect(
          summarizeRecordedRequestsWithRepositoryIssueEventFeedPages(
            recordedRequests,
          ),
        ).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedPages:
            testCase.expectedRepositoryIssueEventFeedPages,
          graphqlRequests: [
            expectedReopenedTimelineGraphqlRequestReadingTotalCountAndCreatedAt,
          ],
          unrecognizedRequestUrls: [],
        });
      },
    );

    const repositoryIssueEventFeedEndingWithoutDecidingEventCases: {
      name: string;
      repositoryIssueEventFeedPages: RepositoryIssueEventFeedEvent[][];
      expectedRepositoryIssueEventFeedPages: number[];
    }[] = [
      {
        name: 'the only feed page holds events of other issues later than the latest reopened timeline item',
        repositoryIssueEventFeedPages: [
          buildOtherIssueFeedEventsNewestFirst(40, '2026-10-01T04:49:37Z'),
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'the last of two feed pages ends with later closed and labeled events of the issue and later events of other issues',
        repositoryIssueEventFeedPages: [
          laterOtherIssueFeedPage,
          [
            buildRepositoryIssueEventFeedEvent(
              'closed',
              '2026-10-01T04:20:00Z',
              42,
            ),
            buildRepositoryIssueEventFeedEvent(
              'labeled',
              '2026-10-01T04:19:00Z',
              42,
            ),
            ...buildOtherIssueFeedEventsNewestFirst(20, '2026-10-01T04:18:00Z'),
          ],
        ],
        expectedRepositoryIssueEventFeedPages: [1, 2],
      },
      {
        name: 'the feed holds no event',
        repositoryIssueEventFeedPages: [[]],
        expectedRepositoryIssueEventFeedPages: [1],
      },
    ];

    it.each(repositoryIssueEventFeedEndingWithoutDecidingEventCases)(
      'throws an error naming the issue URL when the last page of the repository-wide issue event feed ends before a reopened event of the issue and before an event earlier than the latest reopened timeline item: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(310, [100, 305]),
            reopenedTimelineGraphqlResponseAtListingLimit,
            buildRepositoryIssueEventFeedPageResponses(
              testCase.repositoryIssueEventFeedPages,
            ),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const latestReopenedEventAt = repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        await expect(latestReopenedEventAt).rejects.toBeInstanceOf(Error);
        await expect(latestReopenedEventAt).rejects.toThrow(
          reopenedEventTestIssueUrl,
        );
        expect(
          summarizeRecordedRequestsWithRepositoryIssueEventFeedPages(
            recordedRequests,
          ),
        ).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedPages:
            testCase.expectedRepositoryIssueEventFeedPages,
          graphqlRequests: [
            expectedReopenedTimelineGraphqlRequestReadingTotalCountAndCreatedAt,
          ],
          unrecognizedRequestUrls: [],
        });
      },
    );

    const repositoryIssueEventFeedFailureCases: {
      name: string;
      repositoryIssueEventFeedPageResponses: RepositoryIssueEventFeedPageResponse[];
      expectedRepositoryIssueEventFeedPages: number[];
    }[] = [
      {
        name: 'feed page 1 responds with HTTP 502',
        repositoryIssueEventFeedPageResponses: [
          { httpStatus: 502, body: { message: 'Server Error' } },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'feed page 2 responds with HTTP 502 whose body would list a reopened event of the issue',
        repositoryIssueEventFeedPageResponses: [
          { httpStatus: 200, body: laterOtherIssueFeedPage },
          {
            httpStatus: 502,
            body: [
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:20:00Z',
                42,
              ),
            ],
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1, 2],
      },
      {
        name: 'the feed page body is an object instead of a list of events',
        repositoryIssueEventFeedPageResponses: [
          {
            httpStatus: 200,
            body: {
              message: 'Not Found',
              documentation_url:
                'https://docs.github.com/rest/issues/events#list-issue-events-for-a-repository',
            },
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a feed item listed before a reopened event of the issue carries an issue without a number',
        repositoryIssueEventFeedPageResponses: [
          {
            httpStatus: 200,
            body: [
              {
                event: 'labeled',
                created_at: '2026-10-01T04:49:37Z',
                issue: {},
              },
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:48:04Z',
                42,
              ),
            ],
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a feed item listed before a reopened event of the issue carries a string issue number',
        repositoryIssueEventFeedPageResponses: [
          {
            httpStatus: 200,
            body: [
              {
                event: 'reopened',
                created_at: '2026-10-01T04:49:37Z',
                issue: { number: '42' },
              },
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:48:04Z',
                42,
              ),
            ],
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a feed item listed before a reopened event of the issue carries a null issue',
        repositoryIssueEventFeedPageResponses: [
          {
            httpStatus: 200,
            body: [
              {
                event: 'labeled',
                created_at: '2026-10-01T04:49:37Z',
                issue: null,
              },
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:48:04Z',
                42,
              ),
            ],
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a feed item listed before a reopened event of the issue has no created_at',
        repositoryIssueEventFeedPageResponses: [
          {
            httpStatus: 200,
            body: [
              { event: 'labeled', issue: { number: 43 } },
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:48:04Z',
                42,
              ),
            ],
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a feed item listed before a reopened event of the issue has no event',
        repositoryIssueEventFeedPageResponses: [
          {
            httpStatus: 200,
            body: [
              { created_at: '2026-10-01T04:49:37Z', issue: { number: 43 } },
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:48:04Z',
                42,
              ),
            ],
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
      {
        name: 'a feed item listed after the reopened event of the issue on the same page has no issue',
        repositoryIssueEventFeedPageResponses: [
          {
            httpStatus: 200,
            body: [
              buildRepositoryIssueEventFeedEvent(
                'reopened',
                '2026-10-01T04:49:37Z',
                42,
              ),
              { event: 'labeled', created_at: '2026-10-01T04:48:04Z' },
            ],
          },
        ],
        expectedRepositoryIssueEventFeedPages: [1],
      },
    ];

    it.each(repositoryIssueEventFeedFailureCases)(
      'throws an error naming the issue URL when a repository-wide issue event feed page responds with a non-OK status or a body that is not a list of issue events: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(310, [100, 305]),
            reopenedTimelineGraphqlResponseAtListingLimit,
            testCase.repositoryIssueEventFeedPageResponses,
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const latestReopenedEventAt = repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        await expect(latestReopenedEventAt).rejects.toBeInstanceOf(Error);
        await expect(latestReopenedEventAt).rejects.toThrow(
          reopenedEventTestIssueUrl,
        );
        await expect(latestReopenedEventAt).rejects.not.toBeInstanceOf(
          GitHubRateLimitError,
        );
        expect(
          summarizeRecordedRequestsWithRepositoryIssueEventFeedPages(
            recordedRequests,
          ),
        ).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedPages:
            testCase.expectedRepositoryIssueEventFeedPages,
          graphqlRequests: [
            expectedReopenedTimelineGraphqlRequestReadingTotalCountAndCreatedAt,
          ],
          unrecognizedRequestUrls: [],
        });
      },
    );

    it('throws GitHubRateLimitError, not a generic Error, when a repository-wide issue event feed page responds with a rate-limited status', async () => {
      mockIssueEventListingAndGraphqlAndRecordRequests(
        buildIssueEventListingOldestFirst(310, [100, 305]),
        reopenedTimelineGraphqlResponseAtListingLimit,
        [
          {
            httpStatus: 429,
            body: { message: 'API rate limit exceeded for installation ID 1.' },
          },
        ],
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.getLatestReopenedEventAt(buildReopenedEventTestIssue()),
      ).rejects.toThrow(GitHubRateLimitError);
    });

    const reopenedTimelineGraphqlResponseWithoutTotalCountOrWithoutNodeAtListingLimitCases: {
      name: string;
      reopenedTimelineGraphqlResponse: ReopenedTimelineGraphqlResponse;
    }[] = [
      {
        name: 'the timeline holds a reopened item but no totalCount',
        reopenedTimelineGraphqlResponse: {
          httpStatus: 200,
          body: {
            data: {
              repository: {
                issue: {
                  timelineItems: {
                    nodes: [
                      {
                        createdAt: reopenedTimelineItemCreatedAtAtListingLimit,
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
      {
        name: 'the timeline holds neither a reopened item nor a totalCount',
        reopenedTimelineGraphqlResponse: {
          httpStatus: 200,
          body: {
            data: { repository: { issue: { timelineItems: { nodes: [] } } } },
          },
        },
      },
      {
        name: 'the timeline reports 310 reopened items but holds no reopened item',
        reopenedTimelineGraphqlResponse: buildReopenedTimelineGraphqlResponse(
          [],
          310,
        ),
      },
      {
        name: 'the timeline reports 311 reopened items but holds no reopened item',
        reopenedTimelineGraphqlResponse: buildReopenedTimelineGraphqlResponse(
          [],
          311,
        ),
      },
    ];

    it.each(
      reopenedTimelineGraphqlResponseWithoutTotalCountOrWithoutNodeAtListingLimitCases,
    )(
      'throws an error naming the issue URL without reading the repository-wide issue event feed when the GraphQL timeline of reopened items carries no totalCount, or a totalCount of 310 or more without a reopened item: $name',
      async (testCase) => {
        const recordedRequests =
          mockIssueEventListingAndGraphqlAndRecordRequests(
            buildIssueEventListingOldestFirst(310, [100, 305]),
            testCase.reopenedTimelineGraphqlResponse,
            buildRepositoryIssueEventFeedPageResponses([
              [
                buildRepositoryIssueEventFeedEvent(
                  'reopened',
                  '2026-10-01T04:49:37Z',
                  42,
                ),
                ...buildOtherIssueFeedEventsNewestFirst(
                  99,
                  '2026-10-01T04:49:27Z',
                ),
              ],
            ]),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const latestReopenedEventAt = repository.getLatestReopenedEventAt(
          buildReopenedEventTestIssue(),
        );

        await expect(latestReopenedEventAt).rejects.toBeInstanceOf(Error);
        await expect(latestReopenedEventAt).rejects.toThrow(
          reopenedEventTestIssueUrl,
        );
        expect(
          summarizeRecordedRequestsWithRepositoryIssueEventFeedPages(
            recordedRequests,
          ),
        ).toEqual({
          issueEventListingPages: [1, 2, 3, 4],
          repositoryIssueEventFeedPages: [],
          graphqlRequests: [
            expectedReopenedTimelineGraphqlRequestReadingTotalCountAndCreatedAt,
          ],
          unrecognizedRequestUrls: [],
        });
      },
    );
  });

  describe('updateIssueBody', () => {
    it('delegates to the underlying REST issue repository with the same issue and body', async () => {
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepository();
      restIssueRepository.updateIssueBody.mockResolvedValue(undefined);
      const issueToUpdate = {
        org: 'HiromiShikata',
        repo: 'test-repository',
        number: 40,
      };

      await repository.updateIssueBody(issueToUpdate, 'rewritten body');

      expect(restIssueRepository.updateIssueBody).toHaveBeenCalledWith(
        issueToUpdate,
        'rewritten body',
      );
    });
  });

  describe('getIssueSummariesByLabelAndState', () => {
    const issueSummariesNewestFirst = [
      {
        url: 'https://github.com/HiromiShikata/test-repository/issues/52',
        title: 'story newest',
      },
      {
        url: 'https://github.com/HiromiShikata/test-repository/issues/41',
        title: 'story oldest',
      },
    ];

    it.each([
      { label: 'story', state: 'open' as const },
      { label: 'story', state: 'closed' as const },
      { label: 'bug', state: 'open' as const },
    ])(
      'delegates to the underlying REST issue repository with the same owner, repository, label $label and state $state and returns its list in the same order',
      async ({ label, state }) => {
        const { repository, restIssueRepository } =
          createApiV3CheerioRestIssueRepository();
        restIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
          issueSummariesNewestFirst,
        );

        const result = await repository.getIssueSummariesByLabelAndState({
          owner: 'HiromiShikata',
          repositoryName: 'test-repository',
          label,
          state,
        });

        expect(
          restIssueRepository.getIssueSummariesByLabelAndState,
        ).toHaveBeenCalledTimes(1);
        expect(
          restIssueRepository.getIssueSummariesByLabelAndState,
        ).toHaveBeenCalledWith({
          owner: 'HiromiShikata',
          repositoryName: 'test-repository',
          label,
          state,
        });
        expect(result).toEqual(issueSummariesNewestFirst);
      },
    );

    it('rejects with the same error when the underlying REST issue repository rejects', async () => {
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepository();
      const listFailure = new Error('list request failed');
      restIssueRepository.getIssueSummariesByLabelAndState.mockRejectedValue(
        listFailure,
      );

      await expect(
        repository.getIssueSummariesByLabelAndState({
          owner: 'HiromiShikata',
          repositoryName: 'test-repository',
          label: 'story',
          state: 'open',
        }),
      ).rejects.toBe(listFailure);
    });
  });

  describe('updateIssueCommentBody', () => {
    it('delegates to the underlying REST issue repository with the same comment target and body, the same way updateIssueBody delegates', async () => {
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepository();
      restIssueRepository.updateIssueCommentBody.mockResolvedValue({
        commentedIssueNumber: 42,
      });
      const commentTarget = {
        org: 'HiromiShikata',
        repo: 'test-repository',
        commentId: 777,
      };

      await repository.updateIssueCommentBody(
        commentTarget,
        'rewritten comment body',
      );

      expect(restIssueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
        commentTarget,
        'rewritten comment body',
      );
    });
  });

  describe('createCommentByUrl', () => {
    it('returns the created comment data from the repository', async () => {
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepository();
      const commentData = {
        id: 999,
        author: 'HiromiShikata',
        body: 'test comment',
        createdAt: new Date('2026-08-30T09:00:00Z'),
        url: 'https://github.com/HiromiShikata/test-repository/issues/40#issuecomment-999',
      };
      restIssueRepository.createComment.mockResolvedValue(commentData);

      const result = await repository.createCommentByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/40',
        'test comment',
      );

      expect(restIssueRepository.createComment).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/test-repository/issues/40',
        'test comment',
      );
      expect(result).toEqual(commentData);
    });
  });

  describe('requestChangesWithInlineComment', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('submits a REQUEST_CHANGES review with a non-empty body and a line-anchored comment', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 7 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.requestChangesWithInlineComment(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'src/index.ts',
        'Please address this.',
        { line: 17, side: 'RIGHT' },
      );

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/reviews',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            event: 'REQUEST_CHANGES',
            body: 'Please address this.',
            comments: [
              {
                path: 'src/index.ts',
                line: 17,
                side: 'RIGHT',
                body: 'Please address this.',
              },
            ],
          }),
        }),
      );
    });

    it('falls back to a positional comment but still sends a non-empty body when no line anchor is provided', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 8 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.requestChangesWithInlineComment(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'src/index.ts',
        'Please address this.',
      );

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/reviews',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            event: 'REQUEST_CHANGES',
            body: 'Please address this.',
            comments: [
              {
                path: 'src/index.ts',
                position: 1,
                body: 'Please address this.',
              },
            ],
          }),
        }),
      );
    });

    it('records the requested changes as a review comment when GitHub refuses a review by the pull request author', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Unprocessable Entity',
              errors: [
                {
                  message:
                    'Review Can not request changes on your own pull request',
                },
              ],
            }),
            {
              status: 422,
              headers: { 'Content-Type': 'application/json' },
            },
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ head: { sha: 'head-sha' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 11 }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.requestChangesWithInlineComment(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'src/index.ts',
        'Please address this.',
        { line: 17, side: 'RIGHT' },
      );

      expect(fetchSpy).toHaveBeenLastCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/comments',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            body: 'Please address this.',
            commit_id: 'head-sha',
            path: 'src/index.ts',
            line: 17,
            side: 'RIGHT',
          }),
        }),
      );
    });

    it('records the requested changes as a pull request comment when GitHub refuses the review and no line anchor was entered', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Unprocessable Entity',
            errors: [
              {
                message:
                  'Review Can not request changes on your own pull request',
              },
            ],
          }),
          {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepository();
      await repository.requestChangesWithInlineComment(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'src/index.ts',
        'Please address this.',
      );

      expect(restIssueRepository.createComment).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'Please address this.',
      );
    });

    it("should surface GitHub's validation reason together with the status when the review POST fails", async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [{ message: 'path must be part of the diff' }],
          }),
          {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.requestChangesWithInlineComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          'Please address this.',
        ),
      ).rejects.toThrow(
        'Failed to request changes on PR https://github.com/HiromiShikata/test-repository/pull/42: HTTP 422 Validation Failed: path must be part of the diff',
      );
    });

    it('throws a plain Error, not GitHubRateLimitError, when the review POST fails with a non-rate-limited status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [{ message: 'path must be part of the diff' }],
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.requestChangesWithInlineComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          'Please address this.',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('should surface string entries in the GitHub errors array', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Validation Failed',
            errors: ['position is required'],
          }),
          {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.requestChangesWithInlineComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          'Please address this.',
        ),
      ).rejects.toThrow(
        'Failed to request changes on PR https://github.com/HiromiShikata/test-repository/pull/42: HTTP 422 Validation Failed: position is required',
      );
    });

    it('throws GitHubRateLimitError, not a generic Error, when the review POST is rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 429,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.requestChangesWithInlineComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          'Please address this.',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('createPullRequestReviewComment', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should fetch the head commit and POST a line-anchored review comment', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ head: { sha: 'abc123' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 5 }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.createPullRequestReviewComment(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'src/index.ts',
        17,
        'RIGHT',
        'Please rename this variable.',
      );

      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/comments',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            body: 'Please rename this variable.',
            commit_id: 'abc123',
            path: 'src/index.ts',
            line: 17,
            side: 'RIGHT',
          }),
        }),
      );
    });

    it('should surface the GitHub error message when the comment POST fails', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ head: { sha: 'abc123' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Validation Failed',
              errors: [{ message: 'line must be part of the diff' }],
            }),
            {
              status: 422,
              headers: { 'Content-Type': 'application/json' },
            },
          ),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.createPullRequestReviewComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          17,
          'RIGHT',
          'Please rename this variable.',
        ),
      ).rejects.toThrow(
        'HTTP 422 Validation Failed: line must be part of the diff',
      );
    });

    it('throws a plain Error, not GitHubRateLimitError, when the comment POST fails with a non-rate-limited status', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ head: { sha: 'abc123' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Validation Failed',
              errors: [{ message: 'line must be part of the diff' }],
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.createPullRequestReviewComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          17,
          'RIGHT',
          'Please rename this variable.',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('should throw when the head commit cannot be fetched', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.createPullRequestReviewComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          17,
          'RIGHT',
          'Please rename this variable.',
        ),
      ).rejects.toThrow('404');
    });

    it('throws a plain Error, not GitHubRateLimitError, when the head commit cannot be fetched with a non-rate-limited status', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Not Found', { status: 404, statusText: 'Not Found' }),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.createPullRequestReviewComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          17,
          'RIGHT',
          'Please rename this variable.',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when fetching the head commit is rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 429,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.createPullRequestReviewComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          17,
          'RIGHT',
          'Please rename this variable.',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when the comment POST is rate-limited with a future reset', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ head: { sha: 'abc123' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
            },
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.createPullRequestReviewComment(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'src/index.ts',
          17,
          'RIGHT',
          'Please rename this variable.',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('getIssueOrPullRequestBody', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should fetch and return the issue body', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ body: 'issue body content' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestBody(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toBe('issue body content');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should map a null body to an empty string', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ body: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestBody(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toBe('');
    });

    it('should throw when the API responds with a non-2xx status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getIssueOrPullRequestBody(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow('404');
    });

    it('throws a plain Error, not GitHubRateLimitError, when the API responds with a non-2xx non-rate-limited status', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Not Found', { status: 404, statusText: 'Not Found' }),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getIssueOrPullRequestBody(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('populates GitHubRateLimitError.rateLimitResetAt from the x-ratelimit-reset header when present', async () => {
      const resetEpochSeconds = Math.floor(Date.now() / 1000) + 60;
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(resetEpochSeconds),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.getIssueOrPullRequestBody(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      await expect(result).rejects.toThrow(GitHubRateLimitError);
      await expect(result).rejects.toMatchObject({
        rateLimitResetAt: new Date(resetEpochSeconds * 1000).toISOString(),
      });
    });

    it('leaves GitHubRateLimitError.rateLimitResetAt null when the x-ratelimit-reset header is absent', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0' },
        }),
      );

      const { repository, sleep } = createApiV3CheerioRestIssueRepository();
      const result = repository.getIssueOrPullRequestBody(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      await expect(result).rejects.toThrow(GitHubRateLimitError);
      await expect(result).rejects.toMatchObject({ rateLimitResetAt: null });
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(sleep).toHaveBeenCalledTimes(3);
    });
  });

  describe('getIssueBodyByUrl', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('reads the body over the REST issue endpoint', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ body: 'story issue body' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueBodyByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toBe('story issue body');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('returns null when the issue no longer exists', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueBodyByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toBeNull();
    });

    it('throws when the API fails for a reason other than the issue being absent', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('Bad Gateway', {
          status: 502,
          statusText: 'Bad Gateway',
        }),
      );

      const { repository, sleep } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getIssueBodyByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow('502');

      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(sleep).toHaveBeenCalledTimes(3);
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.getIssueBodyByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('getIssueOrPullRequestComments', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should fetch a single page of comments ordered oldest-first, carrying each comment id through from the mocked REST response', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: 71001,
              user: { login: 'alice' },
              body: 'first comment',
              created_at: '2024-01-01T00:00:00Z',
              html_url:
                'https://github.com/HiromiShikata/test-repository/issues/42#issuecomment-1',
            },
            {
              id: 71002,
              user: { login: 'bob' },
              body: 'second comment',
              created_at: '2024-01-02T00:00:00Z',
              html_url:
                'https://github.com/HiromiShikata/test-repository/issues/42#issuecomment-2',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestComments(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toEqual([
        {
          id: 71001,
          author: 'alice',
          body: 'first comment',
          createdAt: new Date('2024-01-01T00:00:00Z'),
        },
        {
          id: 71002,
          author: 'bob',
          body: 'second comment',
          createdAt: new Date('2024-01-02T00:00:00Z'),
        },
      ]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42/comments?per_page=100&page=1',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should paginate when a page returns exactly 100 entries', async () => {
      const firstPage: {
        id: number;
        user: { login: string };
        body: string;
        created_at: string;
        html_url: string;
      }[] = [];
      for (let i = 0; i < 100; i += 1) {
        firstPage.push({
          id: i + 1,
          user: { login: `user${i}` },
          body: `comment ${i}`,
          created_at: '2024-01-01T00:00:00Z',
          html_url: `https://github.com/HiromiShikata/test-repository/issues/42#issuecomment-${i}`,
        });
      }
      const secondPage = [
        {
          id: 101,
          user: { login: 'last' },
          body: 'last comment',
          created_at: '2024-02-01T00:00:00Z',
          html_url:
            'https://github.com/HiromiShikata/test-repository/issues/42#issuecomment-100',
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(firstPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(secondPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestComments(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toHaveLength(101);
      expect(result[100].author).toBe('last');
      expect(result[100].id).toBe(101);
      expect(result.map((comment) => comment.id)).toEqual(
        Array.from({ length: 101 }, (_, i) => i + 1),
      );
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42/comments?per_page=100&page=2',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should throw when the API responds with a non-2xx status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getIssueOrPullRequestComments(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow('404');
    });

    it('sends the instance token as a Bearer Authorization header and the GitHub JSON Accept header, without If-None-Match, when no comment list is stored', async () => {
      const requestHeaders: Headers[] = [];
      jest.spyOn(global, 'fetch').mockImplementation(async (_input, init) => {
        requestHeaders.push(new Headers(init?.headers));
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      const { repository } = createApiV3CheerioRestIssueRepository();

      await repository.getIssueOrPullRequestComments(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(
        requestHeaders.map((headers) => ({
          authorization: headers.get('Authorization'),
          accept: headers.get('Accept'),
          ifNoneMatch: headers.get('If-None-Match'),
        })),
      ).toEqual([
        {
          authorization: 'Bearer dummy',
          accept: 'application/vnd.github+json',
          ifNoneMatch: null,
        },
      ]);
    });

    it('rejects with the unexpected response shape error naming the URL when the comments endpoint answers with a non-array body', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'not a list' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.getIssueOrPullRequestComments(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow(
        'Unexpected response shape when fetching comments for https://github.com/HiromiShikata/test-repository/issues/42',
      );
    });

    it('maps a comment whose user and body are null to an empty author and an empty body', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: 71003,
              user: null,
              body: null,
              created_at: '2024-01-03T00:00:00Z',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      const { repository } = createApiV3CheerioRestIssueRepository();

      const result = await repository.getIssueOrPullRequestComments(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toEqual([
        {
          id: 71003,
          author: '',
          body: '',
          createdAt: new Date('2024-01-03T00:00:00Z'),
        },
      ]);
    });
  });

  describe('getIssueOrPullRequestComments reuse of the stored comment list', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const issueUrl =
      'https://github.com/HiromiShikata/test-repository/issues/42';
    const firstPageUrl =
      'https://api.github.com/repos/HiromiShikata/test-repository/issues/42/comments?per_page=100&page=1';
    const secondPageUrl =
      'https://api.github.com/repos/HiromiShikata/test-repository/issues/42/comments?per_page=100&page=2';
    type CommentResponseItem = {
      id: number;
      user: { login: string } | null;
      body: string | null;
      created_at: string;
    };
    type RecordedCommentRequest = {
      url: string;
      ifNoneMatch: string | null;
    };
    const firstCommentResponseItem: CommentResponseItem = {
      id: 81001,
      user: { login: 'alice' },
      body: 'first comment',
      created_at: '2026-07-01T00:00:00Z',
    };
    const secondCommentResponseItem: CommentResponseItem = {
      id: 81002,
      user: { login: 'bob' },
      body: 'second comment',
      created_at: '2026-07-02T00:00:00Z',
    };
    const firstIssueComment = {
      id: 81001,
      author: 'alice',
      body: 'first comment',
      createdAt: new Date('2026-07-01T00:00:00Z'),
    };
    const secondIssueComment = {
      id: 81002,
      author: 'bob',
      body: 'second comment',
      createdAt: new Date('2026-07-02T00:00:00Z'),
    };
    const buildCommentsPageResponse = (
      comments: CommentResponseItem[],
      etag: string,
    ): Response =>
      new Response(JSON.stringify(comments), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: etag },
      });
    const spyOnFetchWithResponses = (responsesInRequestOrder: Response[]) => {
      const recordedRequests: RecordedCommentRequest[] = [];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async (input, init) => {
          recordedRequests.push({
            url: input instanceof Request ? input.url : input.toString(),
            ifNoneMatch: new Headers(init?.headers).get('If-None-Match'),
          });
          return (
            responsesInRequestOrder.shift() ??
            new Response(JSON.stringify([]), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        });
      return { fetchSpy, recordedRequests };
    };

    it('requests the comment list once when two repository instances sharing the stored records read the same issue with the same issueUpdatedAt, and the later read returns the stored list with createdAt as a Date', async () => {
      const storedRecordsByKey = new Map<string, string>();
      const { fetchSpy } = spyOnFetchWithResponses([
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"etag-1"',
        ),
      ]);
      const earlierProcess =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );
      const laterProcess =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );

      const earlierResult =
        await earlierProcess.repository.getIssueOrPullRequestComments(
          issueUrl,
          { issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z') },
        );
      const laterResult =
        await laterProcess.repository.getIssueOrPullRequestComments(issueUrl, {
          issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z'),
        });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(earlierResult).toEqual([firstIssueComment, secondIssueComment]);
      expect(laterResult).toEqual([firstIssueComment, secondIssueComment]);
      expect([...storedRecordsByKey.keys()]).toContain(
        'issueOrPullRequestComments/HiromiShikata/test-repository/42',
      );
    });

    it('sends the stored ETag as If-None-Match when issueUpdatedAt changed, returns the stored list on 304, and stores the new list and ETag on 200', async () => {
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"etag-1"'),
        new Response(null, { status: 304 }),
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"etag-2"',
        ),
        new Response(null, { status: 304 }),
      ]);
      const { repository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );

      const resultOnFirstRequest =
        await repository.getIssueOrPullRequestComments(issueUrl, {
          issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z'),
        });
      const resultOnNotModified =
        await repository.getIssueOrPullRequestComments(issueUrl, {
          issueUpdatedAt: new Date('2026-07-06T01:00:00.000Z'),
        });
      const resultOnModified = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: new Date('2026-07-06T02:00:00.000Z') },
      );
      const resultAfterModified =
        await repository.getIssueOrPullRequestComments(issueUrl, {
          issueUpdatedAt: new Date('2026-07-06T03:00:00.000Z'),
        });

      expect(recordedRequests).toEqual([
        { url: firstPageUrl, ifNoneMatch: null },
        { url: firstPageUrl, ifNoneMatch: '"etag-1"' },
        { url: firstPageUrl, ifNoneMatch: '"etag-1"' },
        { url: firstPageUrl, ifNoneMatch: '"etag-2"' },
      ]);
      expect(resultOnFirstRequest).toEqual([firstIssueComment]);
      expect(resultOnNotModified).toEqual([firstIssueComment]);
      expect(resultOnModified).toEqual([firstIssueComment, secondIssueComment]);
      expect(resultAfterModified).toEqual([
        firstIssueComment,
        secondIssueComment,
      ]);
    });

    it('sends each stored page its own ETag as If-None-Match and returns every stored page when both pages answer 304', async () => {
      const fullFirstPage: CommentResponseItem[] = Array.from(
        { length: 100 },
        (_, index) => ({
          id: index + 1,
          user: { login: `user${index}` },
          body: `comment ${index}`,
          created_at: '2026-07-01T00:00:00Z',
        }),
      );
      const secondPage: CommentResponseItem[] = [
        {
          id: 101,
          user: { login: 'last' },
          body: 'last comment',
          created_at: '2026-07-02T00:00:00Z',
        },
      ];
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse(fullFirstPage, '"page-1-etag"'),
        buildCommentsPageResponse(secondPage, '"page-2-etag"'),
        new Response(null, { status: 304 }),
        new Response(null, { status: 304 }),
      ]);
      const { repository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );

      const resultOnFirstRequest =
        await repository.getIssueOrPullRequestComments(issueUrl, {
          issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z'),
        });
      const resultOnNotModified =
        await repository.getIssueOrPullRequestComments(issueUrl, {
          issueUpdatedAt: new Date('2026-07-06T01:00:00.000Z'),
        });

      expect(recordedRequests).toEqual([
        { url: firstPageUrl, ifNoneMatch: null },
        { url: secondPageUrl, ifNoneMatch: null },
        { url: firstPageUrl, ifNoneMatch: '"page-1-etag"' },
        { url: secondPageUrl, ifNoneMatch: '"page-2-etag"' },
      ]);
      expect(resultOnFirstRequest.map((comment) => comment.id)).toEqual(
        Array.from({ length: 101 }, (_, index) => index + 1),
      );
      expect(resultOnNotModified).toEqual(resultOnFirstRequest);
    });

    it('requests the comment list on every call made without issueUpdatedAt even when a comment list is stored', async () => {
      const { fetchSpy } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"etag-1"'),
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"etag-2"',
        ),
      ]);
      const { repository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );

      const firstResult =
        await repository.getIssueOrPullRequestComments(issueUrl);
      const secondResult =
        await repository.getIssueOrPullRequestComments(issueUrl);

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(firstResult).toEqual([firstIssueComment]);
      expect(secondResult).toEqual([firstIssueComment, secondIssueComment]);
    });

    const buildCommentTargetIssue = (
      targetIssueUrl: string,
      targetIssueNumber: number,
    ): Issue => ({
      ...buildStaleItemTestIssue(`item-${targetIssueNumber}`, targetIssueUrl),
      nameWithOwner: 'HiromiShikata/test-repository',
      org: 'HiromiShikata',
      repo: 'test-repository',
      number: targetIssueNumber,
    });

    const commentPostedAfterFirstReadTestCases: {
      name: string;
      commentedIssueUrl: string;
      commentedIssueNumber: number;
      expectedRequestedUrls: string[];
      expectedSecondResult: (typeof firstIssueComment)[];
    }[] = [
      {
        name: 'requests the comment list again and returns the new list when createComment posted on the same issue after the stored list, even with the same issueUpdatedAt',
        commentedIssueUrl: issueUrl,
        commentedIssueNumber: 42,
        expectedRequestedUrls: [firstPageUrl, firstPageUrl],
        expectedSecondResult: [firstIssueComment, secondIssueComment],
      },
      {
        name: 'keeps returning the stored comment list without a request when createComment posted on a different issue and issueUpdatedAt is the same',
        commentedIssueUrl:
          'https://github.com/HiromiShikata/test-repository/issues/43',
        commentedIssueNumber: 43,
        expectedRequestedUrls: [firstPageUrl],
        expectedSecondResult: [firstIssueComment],
      },
    ];

    test.each(commentPostedAfterFirstReadTestCases)('$name', async (tc) => {
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"e2"',
        ),
      ]);
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );
      restIssueRepository.createComment.mockResolvedValue({
        id: 81002,
        author: 'bob',
        body: 'second comment',
        createdAt: new Date('2026-07-02T00:00:00Z'),
        url: `${tc.commentedIssueUrl}#issuecomment-81002`,
      });

      const firstResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z') },
      );
      await repository.createComment(
        buildCommentTargetIssue(tc.commentedIssueUrl, tc.commentedIssueNumber),
        'second comment',
      );
      const secondResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z') },
      );

      expect(restIssueRepository.createComment).toHaveBeenCalledWith(
        tc.commentedIssueUrl,
        'second comment',
      );
      expect(firstResult).toEqual([firstIssueComment]);
      expect(recordedRequests.map((request) => request.url)).toEqual(
        tc.expectedRequestedUrls,
      );
      expect(secondResult).toEqual(tc.expectedSecondResult);
    });

    it('resolves createComment after posting the comment exactly once when updating the stored comment list record of the issue fails', async () => {
      spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
      ]);
      jest.spyOn(console, 'error').mockImplementation();
      jest.spyOn(console, 'warn').mockImplementation();
      const storedRecordsByKey = new Map<string, string>();
      const { repository, restIssueRepository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );
      const commentedIssueKeyFragment = 'HiromiShikata/test-repository/42';
      let commentPostSucceeded = false;
      const cacheOperationsRejectedAfterCommentPost: string[] = [];
      const rejectWhenCommentedIssueKeyAfterCommentPost = (
        operationName: string,
        key: string,
      ): void => {
        if (commentPostSucceeded && key.includes(commentedIssueKeyFragment)) {
          cacheOperationsRejectedAfterCommentPost.push(operationName);
          throw new Error(`${operationName} failed for ${key}`);
        }
      };
      localStorageCacheRepository.withLock.mockImplementation(
        async (key, fn) => {
          rejectWhenCommentedIssueKeyAfterCommentPost('withLock', key);
          return fn();
        },
      );
      localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          rejectWhenCommentedIssueKeyAfterCommentPost('getSingle', key);
          const stored = storedRecordsByKey.get(key);
          if (stored === undefined) {
            return null;
          }
          const parsed: unknown = JSON.parse(stored);
          return parsed;
        },
      );
      localStorageCacheRepository.setSingle.mockImplementation(
        async (key: string, value: unknown) => {
          rejectWhenCommentedIssueKeyAfterCommentPost('setSingle', key);
          storedRecordsByKey.set(key, JSON.stringify(value));
        },
      );
      restIssueRepository.createComment.mockImplementation(
        async (commentedIssueUrl: string, comment: string) => {
          commentPostSucceeded = true;
          return {
            id: 81002,
            author: 'bob',
            body: comment,
            createdAt: new Date('2026-07-02T00:00:00Z'),
            url: `${commentedIssueUrl}#issuecomment-81002`,
          };
        },
      );

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z'),
      });

      await expect(
        repository.createComment(
          buildCommentTargetIssue(issueUrl, 42),
          'second comment',
        ),
      ).resolves.toBeUndefined();
      expect(restIssueRepository.createComment).toHaveBeenCalledTimes(1);
      expect(restIssueRepository.createComment).toHaveBeenCalledWith(
        issueUrl,
        'second comment',
      );
      expect(cacheOperationsRejectedAfterCommentPost.length).toBeGreaterThan(0);
    });

    it('requests the comment list again on the next read with the same issueUpdatedAt when createComment posted on the issue while an earlier read was waiting for its response', async () => {
      let answerFirstCommentListRequest: (response: Response) => void = () =>
        undefined;
      const firstCommentListResponse = new Promise<Response>((resolve) => {
        answerFirstCommentListRequest = resolve;
      });
      let markFirstCommentListRequestSent: () => void = () => undefined;
      const firstCommentListRequestSent = new Promise<void>((resolve) => {
        markFirstCommentListRequestSent = resolve;
      });
      const responsesInRequestOrder: Promise<Response>[] = [
        firstCommentListResponse,
        Promise.resolve(
          buildCommentsPageResponse(
            [firstCommentResponseItem, secondCommentResponseItem],
            '"e2"',
          ),
        ),
      ];
      const requestedUrls: string[] = [];
      jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
        requestedUrls.push(
          input instanceof Request ? input.url : input.toString(),
        );
        markFirstCommentListRequestSent();
        return (
          responsesInRequestOrder.shift() ??
          new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      });
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );
      restIssueRepository.createComment.mockResolvedValue({
        id: 81002,
        author: 'bob',
        body: 'second comment',
        createdAt: new Date('2026-07-02T00:00:00Z'),
        url: `${issueUrl}#issuecomment-81002`,
      });

      const earlierRead = repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z'),
      });
      await firstCommentListRequestSent;
      await repository.createComment(
        buildCommentTargetIssue(issueUrl, 42),
        'second comment',
      );
      answerFirstCommentListRequest(
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
      );
      const earlierResult = await earlierRead;
      const laterResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z') },
      );

      expect(earlierResult).toEqual([firstIssueComment]);
      expect(requestedUrls).toEqual([firstPageUrl, firstPageUrl]);
      expect(laterResult).toEqual([firstIssueComment, secondIssueComment]);
    });

    it('sends the stored ETag as If-None-Match on the next read with the same issueUpdatedAt and returns the new list when createCommentByUrl posted on the same issue after the stored list', async () => {
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"e2"',
        ),
      ]);
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );
      const createdComment = {
        id: 81002,
        author: 'bob',
        body: 'second comment',
        createdAt: new Date('2026-07-02T00:00:00Z'),
        url: `${issueUrl}#issuecomment-81002`,
      };
      restIssueRepository.createComment.mockResolvedValue(createdComment);

      const firstResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z') },
      );
      const postedComment = await repository.createCommentByUrl(
        issueUrl,
        'second comment',
      );
      const secondResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z') },
      );

      expect(restIssueRepository.createComment).toHaveBeenCalledWith(
        issueUrl,
        'second comment',
      );
      expect(postedComment).toEqual(createdComment);
      expect(firstResult).toEqual([firstIssueComment]);
      expect(recordedRequests).toEqual([
        { url: firstPageUrl, ifNoneMatch: null },
        { url: firstPageUrl, ifNoneMatch: '"e1"' },
      ]);
      expect(secondResult).toEqual([firstIssueComment, secondIssueComment]);
    });

    const commentTargetOfStoredIssue = {
      org: 'HiromiShikata',
      repo: 'test-repository',
      commentId: 81001,
    };
    const editedFirstCommentResponseItem: CommentResponseItem = {
      ...firstCommentResponseItem,
      body: 'edited first comment',
    };
    const editedFirstIssueComment = {
      ...firstIssueComment,
      body: 'edited first comment',
    };
    const sameIssueUpdatedAt = new Date('2026-07-06T00:00:00.000Z');

    const updateIssueCommentBodyRevalidationTestCases: {
      name: string;
      commentedIssueNumber: number;
      expectedRequests: RecordedCommentRequest[];
      expectedSecondResult: (typeof firstIssueComment)[];
    }[] = [
      {
        name: 'sends the stored ETag as If-None-Match on the next read with the same issueUpdatedAt and returns the edited list when updateIssueCommentBody edited a comment of the same issue after the stored list',
        commentedIssueNumber: 42,
        expectedRequests: [
          { url: firstPageUrl, ifNoneMatch: null },
          { url: firstPageUrl, ifNoneMatch: '"e1"' },
        ],
        expectedSecondResult: [editedFirstIssueComment],
      },
      {
        name: 'keeps returning the stored comment list without a request when updateIssueCommentBody edited a comment of a different issue and issueUpdatedAt is the same',
        commentedIssueNumber: 43,
        expectedRequests: [{ url: firstPageUrl, ifNoneMatch: null }],
        expectedSecondResult: [firstIssueComment],
      },
    ];

    test.each(updateIssueCommentBodyRevalidationTestCases)(
      '$name',
      async (tc) => {
        const { recordedRequests } = spyOnFetchWithResponses([
          buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
          buildCommentsPageResponse([editedFirstCommentResponseItem], '"e2"'),
        ]);
        const { repository, restIssueRepository } =
          createApiV3CheerioRestIssueRepositoryWithStoredRecords(
            new Map<string, string>(),
          );
        restIssueRepository.updateIssueCommentBody.mockResolvedValue({
          commentedIssueNumber: tc.commentedIssueNumber,
        });

        const firstResult = await repository.getIssueOrPullRequestComments(
          issueUrl,
          { issueUpdatedAt: sameIssueUpdatedAt },
        );
        await repository.updateIssueCommentBody(
          commentTargetOfStoredIssue,
          'edited first comment',
        );
        const secondResult = await repository.getIssueOrPullRequestComments(
          issueUrl,
          { issueUpdatedAt: sameIssueUpdatedAt },
        );

        expect(
          restIssueRepository.updateIssueCommentBody,
        ).toHaveBeenCalledTimes(1);
        expect(restIssueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          commentTargetOfStoredIssue,
          'edited first comment',
        );
        expect(firstResult).toEqual([firstIssueComment]);
        expect(recordedRequests).toEqual(tc.expectedRequests);
        expect(secondResult).toEqual(tc.expectedSecondResult);
      },
    );

    it('warns and keeps returning the stored comment list without a request when updateIssueCommentBody cannot tell which issue the edited comment belongs to', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
      ]);
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );
      restIssueRepository.updateIssueCommentBody.mockResolvedValue({
        commentedIssueNumber: null,
      });

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: sameIssueUpdatedAt,
      });
      await expect(
        repository.updateIssueCommentBody(
          commentTargetOfStoredIssue,
          'edited first comment',
        ),
      ).resolves.toBeUndefined();
      const secondResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: sameIssueUpdatedAt },
      );

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'Stored comment list revalidation marking skipped: the commented issue of comment 81001 in HiromiShikata/test-repository is unknown',
      );
      expect(recordedRequests).toEqual([
        { url: firstPageUrl, ifNoneMatch: null },
      ]);
      expect(secondResult).toEqual([firstIssueComment]);
    });

    it('rejects with the error of the comment update and keeps returning the stored comment list without a request when updateIssueCommentBody fails', async () => {
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
      ]);
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );
      const updateError = new Error('HTTP 403 Forbidden');
      restIssueRepository.updateIssueCommentBody.mockRejectedValue(updateError);

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: sameIssueUpdatedAt,
      });
      await expect(
        repository.updateIssueCommentBody(
          commentTargetOfStoredIssue,
          'edited first comment',
        ),
      ).rejects.toBe(updateError);
      const secondResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: sameIssueUpdatedAt },
      );

      expect(recordedRequests).toEqual([
        { url: firstPageUrl, ifNoneMatch: null },
      ]);
      expect(secondResult).toEqual([firstIssueComment]);
    });

    it('resolves updateIssueCommentBody after editing the comment exactly once when updating the stored comment list record of the issue fails', async () => {
      spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
      ]);
      jest.spyOn(console, 'error').mockImplementation();
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const { repository, restIssueRepository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );
      restIssueRepository.updateIssueCommentBody.mockResolvedValue({
        commentedIssueNumber: 42,
      });

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: sameIssueUpdatedAt,
      });
      localStorageCacheRepository.withLock.mockRejectedValue(
        new Error('lock unavailable'),
      );

      await expect(
        repository.updateIssueCommentBody(
          commentTargetOfStoredIssue,
          'edited first comment',
        ),
      ).resolves.toBeUndefined();
      expect(restIssueRepository.updateIssueCommentBody).toHaveBeenCalledTimes(
        1,
      );
      expect(warnSpy).toHaveBeenCalledWith(
        `Stored comment list revalidation marking failed: issueUrl=${issueUrl} error=Error: lock unavailable`,
      );
    });

    const deleteCommentUrlOf = (commentId: number): string =>
      `https://api.github.com/repos/HiromiShikata/test-repository/issues/comments/${commentId}`;
    const noContentResponse = (): Response =>
      new Response(null, { status: 204 });

    it('sends the stored ETag as If-None-Match on the next read with the same issueUpdatedAt and returns the server list when deleteAllCommentsByUrl deleted the comments of the same issue after the stored list', async () => {
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"e1"',
        ),
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"unused-listing-etag"',
        ),
        noContentResponse(),
        noContentResponse(),
        buildCommentsPageResponse([], '"e2"'),
      ]);
      const { repository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );

      const firstResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: sameIssueUpdatedAt },
      );
      await repository.deleteAllCommentsByUrl(issueUrl);
      const secondResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: sameIssueUpdatedAt },
      );

      expect(firstResult).toEqual([firstIssueComment, secondIssueComment]);
      expect(recordedRequests).toEqual([
        { url: firstPageUrl, ifNoneMatch: null },
        { url: firstPageUrl, ifNoneMatch: null },
        { url: deleteCommentUrlOf(81001), ifNoneMatch: null },
        { url: deleteCommentUrlOf(81002), ifNoneMatch: null },
        { url: firstPageUrl, ifNoneMatch: '"e1"' },
      ]);
      expect(secondResult).toEqual([]);
    });

    it('keeps returning the stored comment list without a request when deleteAllCommentsByUrl deleted the comments of a different issue and issueUpdatedAt is the same', async () => {
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
        buildCommentsPageResponse([firstCommentResponseItem], '"unused"'),
        noContentResponse(),
      ]);
      const { repository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: sameIssueUpdatedAt,
      });
      await repository.deleteAllCommentsByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/43',
      );
      const secondResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: sameIssueUpdatedAt },
      );

      expect(recordedRequests.map((request) => request.url)).toEqual([
        firstPageUrl,
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/43/comments?per_page=100&page=1',
        deleteCommentUrlOf(81001),
      ]);
      expect(secondResult).toEqual([firstIssueComment]);
    });

    it('sends the stored ETag as If-None-Match on the next read and rejects with the delete error when deleteAllCommentsByUrl deleted one comment and failed on the next', async () => {
      const { recordedRequests } = spyOnFetchWithResponses([
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"e1"',
        ),
        buildCommentsPageResponse(
          [firstCommentResponseItem, secondCommentResponseItem],
          '"unused-listing-etag"',
        ),
        noContentResponse(),
        new Response('Server Error', {
          status: 500,
          statusText: 'Internal Server Error',
        }),
        buildCommentsPageResponse([secondCommentResponseItem], '"e2"'),
      ]);
      const { repository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: sameIssueUpdatedAt,
      });
      await expect(repository.deleteAllCommentsByUrl(issueUrl)).rejects.toThrow(
        '500',
      );
      const secondResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: sameIssueUpdatedAt },
      );

      expect(recordedRequests.map((request) => request.ifNoneMatch)).toEqual([
        null,
        null,
        null,
        null,
        '"e1"',
      ]);
      expect(secondResult).toEqual([secondIssueComment]);
    });

    const deleteAllWithoutAnyDeletedCommentTestCases: {
      name: string;
      responsesAfterStoredList: Response[];
      expectedError: string | null;
    }[] = [
      {
        name: 'keeps returning the stored comment list without a request when deleteAllCommentsByUrl found no comment to delete on the same issue',
        responsesAfterStoredList: [buildCommentsPageResponse([], '"empty"')],
        expectedError: null,
      },
      {
        name: 'keeps returning the stored comment list without a request when deleteAllCommentsByUrl failed to list the comments of the same issue',
        responsesAfterStoredList: [
          new Response('Forbidden', { status: 403, statusText: 'Forbidden' }),
        ],
        expectedError: '403',
      },
      {
        name: 'keeps returning the stored comment list without a request when deleteAllCommentsByUrl failed on its first delete on the same issue',
        responsesAfterStoredList: [
          buildCommentsPageResponse([firstCommentResponseItem], '"listing"'),
          new Response('Unauthorized', {
            status: 401,
            statusText: 'Unauthorized',
          }),
        ],
        expectedError: '401',
      },
    ];

    test.each(deleteAllWithoutAnyDeletedCommentTestCases)(
      '$name',
      async (tc) => {
        const { fetchSpy } = spyOnFetchWithResponses([
          buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
          ...tc.responsesAfterStoredList,
        ]);
        const { repository } =
          createApiV3CheerioRestIssueRepositoryWithStoredRecords(
            new Map<string, string>(),
          );

        await repository.getIssueOrPullRequestComments(issueUrl, {
          issueUpdatedAt: sameIssueUpdatedAt,
        });
        const deletion = repository.deleteAllCommentsByUrl(issueUrl);
        if (tc.expectedError === null) {
          await expect(deletion).resolves.toBeUndefined();
        } else {
          await expect(deletion).rejects.toThrow(tc.expectedError);
        }
        const callCountBeforeSecondRead = fetchSpy.mock.calls.length;
        const secondResult = await repository.getIssueOrPullRequestComments(
          issueUrl,
          { issueUpdatedAt: sameIssueUpdatedAt },
        );

        expect(fetchSpy).toHaveBeenCalledTimes(callCountBeforeSecondRead);
        expect(callCountBeforeSecondRead).toBe(
          1 + tc.responsesAfterStoredList.length,
        );
        expect(secondResult).toEqual([firstIssueComment]);
      },
    );

    it('resolves deleteAllCommentsByUrl after deleting the comments exactly once each when updating the stored comment list record of the issue fails', async () => {
      const { fetchSpy } = spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
        buildCommentsPageResponse([firstCommentResponseItem], '"listing"'),
        noContentResponse(),
      ]);
      jest.spyOn(console, 'error').mockImplementation();
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: sameIssueUpdatedAt,
      });
      localStorageCacheRepository.withLock.mockRejectedValue(
        new Error('lock unavailable'),
      );

      await expect(
        repository.deleteAllCommentsByUrl(issueUrl),
      ).resolves.toBeUndefined();
      expect(
        fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE'),
      ).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledWith(
        `Stored comment list revalidation marking failed: issueUrl=${issueUrl} error=Error: lock unavailable`,
      );
    });

    it('resolves createCommentByUrl with the posted comment after posting it exactly once when updating the stored comment list record of the issue fails', async () => {
      spyOnFetchWithResponses([
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
      ]);
      jest.spyOn(console, 'error').mockImplementation();
      jest.spyOn(console, 'warn').mockImplementation();
      const storedRecordsByKey = new Map<string, string>();
      const { repository, restIssueRepository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );
      const commentedIssueKeyFragment = 'HiromiShikata/test-repository/42';
      let commentPostSucceeded = false;
      const cacheOperationsRejectedAfterCommentPost: string[] = [];
      const rejectWhenCommentedIssueKeyAfterCommentPost = (
        operationName: string,
        key: string,
      ): void => {
        if (commentPostSucceeded && key.includes(commentedIssueKeyFragment)) {
          cacheOperationsRejectedAfterCommentPost.push(operationName);
          throw new Error(`${operationName} failed for ${key}`);
        }
      };
      localStorageCacheRepository.withLock.mockImplementation(
        async (key, fn) => {
          rejectWhenCommentedIssueKeyAfterCommentPost('withLock', key);
          return fn();
        },
      );
      localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          rejectWhenCommentedIssueKeyAfterCommentPost('getSingle', key);
          const stored = storedRecordsByKey.get(key);
          if (stored === undefined) {
            return null;
          }
          const parsed: unknown = JSON.parse(stored);
          return parsed;
        },
      );
      localStorageCacheRepository.setSingle.mockImplementation(
        async (key: string, value: unknown) => {
          rejectWhenCommentedIssueKeyAfterCommentPost('setSingle', key);
          storedRecordsByKey.set(key, JSON.stringify(value));
        },
      );
      restIssueRepository.createComment.mockImplementation(
        async (commentedIssueUrl: string, comment: string) => {
          commentPostSucceeded = true;
          return {
            id: 81002,
            author: 'bob',
            body: comment,
            createdAt: new Date('2026-07-02T00:00:00Z'),
            url: `${commentedIssueUrl}#issuecomment-81002`,
          };
        },
      );

      await repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z'),
      });

      await expect(
        repository.createCommentByUrl(issueUrl, 'second comment'),
      ).resolves.toEqual({
        id: 81002,
        author: 'bob',
        body: 'second comment',
        createdAt: new Date('2026-07-02T00:00:00Z'),
        url: `${issueUrl}#issuecomment-81002`,
      });
      expect(restIssueRepository.createComment).toHaveBeenCalledTimes(1);
      expect(restIssueRepository.createComment).toHaveBeenCalledWith(
        issueUrl,
        'second comment',
      );
      expect(cacheOperationsRejectedAfterCommentPost.length).toBeGreaterThan(0);
    });

    it('requests the comment list again on the next read with the same issueUpdatedAt when createCommentByUrl posted on the issue while an earlier read was waiting for its response', async () => {
      let answerFirstCommentListRequest: (response: Response) => void = () =>
        undefined;
      const firstCommentListResponse = new Promise<Response>((resolve) => {
        answerFirstCommentListRequest = resolve;
      });
      let markFirstCommentListRequestSent: () => void = () => undefined;
      const firstCommentListRequestSent = new Promise<void>((resolve) => {
        markFirstCommentListRequestSent = resolve;
      });
      const responsesInRequestOrder: Promise<Response>[] = [
        firstCommentListResponse,
        Promise.resolve(
          buildCommentsPageResponse(
            [firstCommentResponseItem, secondCommentResponseItem],
            '"e2"',
          ),
        ),
      ];
      const requestedUrls: string[] = [];
      jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
        requestedUrls.push(
          input instanceof Request ? input.url : input.toString(),
        );
        markFirstCommentListRequestSent();
        return (
          responsesInRequestOrder.shift() ??
          new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      });
      const { repository, restIssueRepository } =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          new Map<string, string>(),
        );
      restIssueRepository.createComment.mockResolvedValue({
        id: 81002,
        author: 'bob',
        body: 'second comment',
        createdAt: new Date('2026-07-02T00:00:00Z'),
        url: `${issueUrl}#issuecomment-81002`,
      });

      const earlierRead = repository.getIssueOrPullRequestComments(issueUrl, {
        issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z'),
      });
      await firstCommentListRequestSent;
      await repository.createCommentByUrl(issueUrl, 'second comment');
      answerFirstCommentListRequest(
        buildCommentsPageResponse([firstCommentResponseItem], '"e1"'),
      );
      const earlierResult = await earlierRead;
      const laterResult = await repository.getIssueOrPullRequestComments(
        issueUrl,
        { issueUpdatedAt: new Date('2026-07-06T00:00:00.000Z') },
      );

      expect(earlierResult).toEqual([firstIssueComment]);
      expect(requestedUrls).toEqual([firstPageUrl, firstPageUrl]);
      expect(laterResult).toEqual([firstIssueComment, secondIssueComment]);
    });
  });

  describe('getAllIssues issue updatedAt', () => {
    it('carries the project item issue updatedAt as a Date on the issue a full fetch returns and on the same issue a later process reads back from the stored project cache', async () => {
      const storedRecordsByKey = new Map<string, string>();
      const project = buildTestProject('updated-at-project');
      const issueUrl = 'https://github.com/o/r/issues/1';
      const earlierProcess =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );
      earlierProcess.dateRepository.now.mockResolvedValue(
        new Date('2026-07-10T00:00:00.000Z'),
      );
      earlierProcess.projectRepository.getProject.mockResolvedValue(project);
      earlierProcess.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
        {
          issues: [buildProjectItem(issueUrl, 'Updated at issue')],
          inconsistencyMessage: null,
        },
      );
      const laterProcess =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );
      laterProcess.dateRepository.now.mockResolvedValue(
        new Date('2026-07-10T00:15:00.000Z'),
      );
      laterProcess.projectRepository.getProject.mockResolvedValue(project);
      laterProcess.graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue(
        {
          lightItems: [],
          inconsistencyMessage: null,
        },
      );

      const fullFetchResult =
        await earlierProcess.repository.getAllIssues('updated-at-project');
      const cachedResult =
        await laterProcess.repository.getAllIssues('updated-at-project');

      expect(fullFetchResult.issues).toEqual([
        expect.objectContaining({
          url: issueUrl,
          updatedAt: new Date('2026-07-06T00:00:00.000Z'),
        }),
      ]);
      expect(cachedResult.issues).toEqual([
        expect.objectContaining({
          url: issueUrl,
          updatedAt: new Date('2026-07-06T00:00:00.000Z'),
        }),
      ]);
      expect(
        laterProcess.graphqlProjectItemRepository.fetchProjectItems,
      ).not.toHaveBeenCalled();
      expect(
        laterProcess.graphqlProjectItemRepository.fetchProjectItemsLight,
      ).toHaveBeenCalled();
    });

    it('escalates to full fetch when a cached issue was stored without updatedAt', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const cachedProject = buildTestProject('cached-project');
      const freshProject = buildTestProject('cached-project');
      const issueStoredWithoutUpdatedAt: unknown = JSON.parse(
        JSON.stringify({
          ...buildCachedIssueRecord(
            'https://github.com/o/r/issues/1',
            'Issue stored before updatedAt was cached',
          ),
          updatedAt: undefined,
        }),
      );
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: cachedProject,
        issues: [issueStoredWithoutUpdatedAt],
      });
      projectRepository.getProject.mockResolvedValue(freshProject);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue();

      const result = await repository.getAllIssues('cached-project');

      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledWith('cached-project');
      expect(
        graphqlProjectItemRepository.fetchProjectItemsLight,
      ).not.toHaveBeenCalled();
      expect(result.cacheUsed).toBe(false);
    });
  });

  describe('deleteAllCommentsByUrl', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fetches comment ids and deletes each comment', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              {
                id: 101,
                user: { login: 'alice' },
                body: 'a',
                created_at: '2024-01-01T00:00:00Z',
              },
              {
                id: 102,
                user: { login: 'bob' },
                body: 'b',
                created_at: '2024-01-02T00:00:00Z',
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.deleteAllCommentsByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42/comments?per_page=100&page=1',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/comments/101',
        expect.objectContaining({ method: 'DELETE' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        3,
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/comments/102',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });

    it('continues deleting captured comment ids when an earlier comment is already absent', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Not Found', { status: 404, statusText: 'Not Found' }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.deleteAllCommentsByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
          ['c1', 'c2', 'c3'],
        ),
      ).resolves.toBeUndefined();

      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/comments/c2',
        expect.objectContaining({ method: 'DELETE' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        3,
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/comments/c3',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });

    it('paginates when a page returns exactly 100 comments', async () => {
      const firstPage = Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        user: { login: 'user' },
        body: 'text',
        created_at: '2024-01-01T00:00:00Z',
      }));
      const secondPage = [
        {
          id: 200,
          user: { login: 'user' },
          body: 'last',
          created_at: '2024-02-01T00:00:00Z',
        },
      ];
      const fetchSpy = jest.spyOn(global, 'fetch');
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(firstPage), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      for (let i = 0; i < 100; i += 1) {
        fetchSpy.mockResolvedValueOnce(new Response(null, { status: 204 }));
      }
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(secondPage), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      fetchSpy.mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.deleteAllCommentsByUrl(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      const getCalls = fetchSpy.mock.calls.filter(
        ([, opts]) => opts?.method === 'GET',
      );
      expect(getCalls).toHaveLength(2);
      expect(getCalls[0]?.[0]).toContain('page=1');
      expect(getCalls[1]?.[0]).toContain('page=1');
      const deleteCallCount = fetchSpy.mock.calls.filter(
        ([, opts]) => opts?.method === 'DELETE',
      ).length;
      expect(deleteCallCount).toBe(101);
    });

    it('throws when the API responds with a non-2xx status on the GET', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Forbidden', { status: 403, statusText: 'Forbidden' }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.deleteAllCommentsByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow('403');
    });

    it('throws when a DELETE request fails', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              {
                id: 99,
                user: null,
                body: 'x',
                created_at: '2024-01-01T00:00:00Z',
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response('Unauthorized', {
            status: 401,
            statusText: 'Unauthorized',
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.deleteAllCommentsByUrl(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).rejects.toThrow('401');
    });
  });

  describe('getPullRequestDetail', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const detailResponse = {
      title: 'PR title',
      state: 'open',
      merged: false,
      draft: true,
      additions: 10,
      deletions: 3,
      changed_files: 2,
      head: { ref: 'feature/foo' },
      base: { ref: 'main' },
      user: { login: 'alice' },
      body: 'pr body',
    };

    it('should fetch detail and paginated files for a pull request', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(detailResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              {
                filename: 'src/Foo.ts',
                status: 'modified',
                additions: 7,
                deletions: 2,
                patch: '@@ -1 +1 @@',
                raw_url:
                  'https://github.com/HiromiShikata/test-repository/raw/abcdef1/src/Foo.ts',
              },
              {
                filename: 'src/Bar.ts',
                status: 'added',
                additions: 3,
                deletions: 1,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestDetail(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toEqual({
        title: 'PR title',
        state: 'open',
        merged: false,
        isDraft: true,
        additions: 10,
        deletions: 3,
        changedFiles: 2,
        headRefName: 'feature/foo',
        baseRefName: 'main',
        author: 'alice',
        files: [
          {
            filename: 'src/Foo.ts',
            status: 'modified',
            additions: 7,
            deletions: 2,
            patch: '@@ -1 +1 @@',
            rawUrl:
              'https://raw.githubusercontent.com/HiromiShikata/test-repository/abcdef1/src/Foo.ts',
          },
          {
            filename: 'src/Bar.ts',
            status: 'added',
            additions: 3,
            deletions: 1,
            patch: null,
            rawUrl: null,
          },
        ],
      });
      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/files?per_page=100&page=1',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should paginate the files list across two pages', async () => {
      const firstPage: {
        filename: string;
        status: string;
        additions: number;
        deletions: number;
      }[] = [];
      for (let i = 0; i < 100; i += 1) {
        firstPage.push({
          filename: `src/file${i}.ts`,
          status: 'modified',
          additions: 1,
          deletions: 0,
        });
      }
      const secondPage = [
        {
          filename: 'src/extra.ts',
          status: 'added',
          additions: 2,
          deletions: 0,
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(detailResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(firstPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(secondPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestDetail(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result?.files).toHaveLength(101);
      expect(result?.files[100].filename).toBe('src/extra.ts');
      expect(fetchSpy).toHaveBeenNthCalledWith(
        3,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/files?per_page=100&page=2',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should return null when the URL is not a pull request', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch');

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestDetail(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should throw when the API responds with a non-2xx status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getPullRequestDetail(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow('404');
    });
  });

  describe('getPullRequestCommits', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should fetch a single page of commits', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              sha: 'abc123',
              commit: {
                message: 'first commit',
                author: { name: 'Alice', date: '2024-01-01T00:00:00Z' },
              },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestCommits(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toEqual([
        {
          sha: 'abc123',
          message: 'first commit',
          author: 'Alice',
          authoredAt: new Date('2024-01-01T00:00:00Z'),
        },
      ]);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/commits?per_page=100&page=1',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should paginate when a page returns exactly 100 entries', async () => {
      const firstPage: {
        sha: string;
        commit: { message: string; author: { name: string; date: string } };
      }[] = [];
      for (let i = 0; i < 100; i += 1) {
        firstPage.push({
          sha: `sha${i}`,
          commit: {
            message: `commit ${i}`,
            author: { name: 'Alice', date: '2024-01-01T00:00:00Z' },
          },
        });
      }
      const secondPage = [
        {
          sha: 'last-sha',
          commit: {
            message: 'last commit',
            author: { name: 'Bob', date: '2024-02-01T00:00:00Z' },
          },
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(firstPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(secondPage), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestCommits(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toHaveLength(101);
      expect(result[100].sha).toBe('last-sha');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42/commits?per_page=100&page=2',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should return an empty list when the URL is not a pull request', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch');

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestCommits(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should throw when the API responds with a non-2xx status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getPullRequestCommits(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow('404');
    });
  });

  describe('getIssueOrPullRequestState', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should fetch pull-request state and merged flag for a PR URL', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            title: 'PR title',
            state: 'closed',
            merged: true,
            draft: false,
            additions: 1,
            deletions: 1,
            changed_files: 1,
            head: { ref: 'feature/foo' },
            base: { ref: 'main' },
            user: { login: 'alice' },
            body: 'pr body',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestState(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toEqual({
        state: 'closed',
        merged: true,
        isPullRequest: true,
        title: 'PR title',
        stateReason: '',
      });
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should fetch issue state with merged always false for an issue URL', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ state: 'open', title: 'Issue title' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestState(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toEqual({
        state: 'open',
        merged: false,
        isPullRequest: false,
        title: 'Issue title',
        stateReason: '',
      });
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should return the issue title carried by the same REST payload', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ state: 'closed', title: 'Issue title from REST' }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestState(
        'https://github.com/HiromiShikata/other-repository/issues/656',
      );

      expect(result).toEqual({
        state: 'closed',
        merged: false,
        isPullRequest: false,
        title: 'Issue title from REST',
        stateReason: '',
      });
    });

    it('should return the pull request title carried by the same REST payload', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            title: 'PR title from REST',
            state: 'open',
            merged: false,
            draft: false,
            additions: 1,
            deletions: 1,
            changed_files: 1,
            head: { ref: 'feature/foo' },
            base: { ref: 'main' },
            user: { login: 'alice' },
            body: 'pr body',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getIssueOrPullRequestState(
        'https://github.com/HiromiShikata/other-repository/pull/42',
      );

      expect(result).toEqual({
        state: 'open',
        merged: false,
        isPullRequest: true,
        title: 'PR title from REST',
        stateReason: '',
      });
    });

    it('should throw rather than report an empty title when the payload carries no title', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ state: 'open' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.getIssueOrPullRequestState(
          'https://github.com/HiromiShikata/other-repository/issues/656',
        ),
      ).rejects.toThrow('Unexpected response shape when fetching state for');
    });

    const confirmedNotFoundVsTransientErrorCases: {
      name: string;
      url: string;
      status: number;
      statusText: string;
      expectConfirmedNotFound: boolean;
    }[] = [
      {
        name: 'an issue URL with a 404 response',
        url: 'https://github.com/HiromiShikata/test-repository/issues/42',
        status: 404,
        statusText: 'Not Found',
        expectConfirmedNotFound: true,
      },
      {
        name: 'an issue URL with a 500 response',
        url: 'https://github.com/HiromiShikata/test-repository/issues/43',
        status: 500,
        statusText: 'Internal Server Error',
        expectConfirmedNotFound: false,
      },
      {
        name: 'a pull request URL with a 404 response',
        url: 'https://github.com/HiromiShikata/test-repository/pull/42',
        status: 404,
        statusText: 'Not Found',
        expectConfirmedNotFound: true,
      },
      {
        name: 'a pull request URL with a 500 response',
        url: 'https://github.com/HiromiShikata/test-repository/pull/43',
        status: 500,
        statusText: 'Internal Server Error',
        expectConfirmedNotFound: false,
      },
    ];
    it.each(confirmedNotFoundVsTransientErrorCases)(
      'should reject with GitHubConfirmedNotFoundError only when the API responds with a 404, for $name',
      async ({ url, status, statusText, expectConfirmedNotFound }) => {
        jest
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(
            new Response(statusText, { status, statusText }),
          );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const promise = repository.getIssueOrPullRequestState(url);

        await expect(promise).rejects.toThrow(Error);
        if (expectConfirmedNotFound) {
          await expect(promise).rejects.toThrow(GitHubConfirmedNotFoundError);
        } else {
          await expect(promise).rejects.not.toBeInstanceOf(
            GitHubConfirmedNotFoundError,
          );
        }
      },
    );

    const issueStateReasonCases: {
      name: string;
      mockBody: Record<string, unknown>;
      expectedStateReason: string;
    }[] = [
      {
        name: 'a state_reason of not_planned',
        mockBody: {
          state: 'closed',
          title: 'Issue title',
          state_reason: 'not_planned',
        },
        expectedStateReason: 'not_planned',
      },
      {
        name: 'a state_reason of completed',
        mockBody: {
          state: 'closed',
          title: 'Issue title',
          state_reason: 'completed',
        },
        expectedStateReason: 'completed',
      },
      {
        name: 'a null state_reason',
        mockBody: {
          state: 'closed',
          title: 'Issue title',
          state_reason: null,
        },
        expectedStateReason: '',
      },
      {
        name: 'a payload with no state_reason key at all',
        mockBody: { state: 'closed', title: 'Issue title' },
        expectedStateReason: '',
      },
    ];
    it.each(issueStateReasonCases)(
      'should map the issue REST payload state_reason field to stateReason for $name',
      async ({ mockBody, expectedStateReason }) => {
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response(JSON.stringify(mockBody), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.getIssueOrPullRequestState(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        );

        expect(result).toEqual({
          state: 'closed',
          merged: false,
          isPullRequest: false,
          title: 'Issue title',
          stateReason: expectedStateReason,
        });
      },
    );
  });

  describe('getPullRequestSummary', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should fetch the title, body, and changed-line counts for a PR', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            title: 'PR title',
            state: 'open',
            merged: false,
            draft: false,
            additions: 12,
            deletions: 4,
            changed_files: 3,
            head: { ref: 'feature/foo' },
            base: { ref: 'main' },
            user: { login: 'alice' },
            body: 'pr body',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestSummary(
        'https://github.com/HiromiShikata/test-repository/pull/42',
      );

      expect(result).toEqual({
        title: 'PR title',
        body: 'pr body',
        additions: 12,
        deletions: 4,
        changedFiles: 3,
      });
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('should return null when the URL is not a pull request', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch');

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getPullRequestSummary(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      expect(result).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should throw when the API responds with a non-2xx status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getPullRequestSummary(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow('404');
    });

    it('throws a plain Error, not GitHubRateLimitError, when the API responds with a non-2xx non-rate-limited status', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Not Found', { status: 404, statusText: 'Not Found' }),
        );
      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getPullRequestSummary(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 429,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.getPullRequestSummary(
          'https://github.com/HiromiShikata/test-repository/pull/42',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  const jsonResponse = (body: object): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  const toResponse = (value: Response | object): Response =>
    value instanceof Response ? value : jsonResponse(value);

  type FetchRoutes = {
    timeline?: (variables: Record<string, unknown>) => Response | object;
    mergeability?: () => Response | object;
    slimPullRequest?: (variables: {
      owner?: string;
      repo?: string;
      prNumber: number;
      reviewThreadsAfter: string | null;
    }) => Response | object;
    slimPullRequestBatch?: (
      variables: Record<string, unknown>,
    ) => Response | object;
    relatedOpenPullRequestUrlsBatch?: (
      variables: Record<string, unknown>,
    ) => Response | object;
    recordedPullRequestComments?: (
      variables: Record<string, unknown>,
    ) => Response | object;
    branchRules?: (url: string) => Response | object;
    branchDetail?: (url: string) => Response | object;
    checkRuns?: (url: string) => Response | object;
    checkSuites?: (url: string) => Response | object;
    combinedStatus?: (url: string) => Response | object;
    workflowList?: { path: string; state?: string }[] | Response | object;
    workflowFiles?: { path: string; content: string }[];
    changedFiles?: unknown[] | Response;
  };

  const requestUrlOf = (input: RequestInfo | URL): string =>
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

  const requestBodyOf = (init?: RequestInit): string =>
    typeof init?.body === 'string' ? init.body : '';

  type GraphqlRequestBody = {
    query: string;
    variables: {
      owner?: string;
      repo?: string;
      prNumber: number;
      reviewThreadsAfter: string | null;
    };
    rawVariables: Record<string, unknown>;
  };

  const parseGraphqlRequestBody = (init?: RequestInit): GraphqlRequestBody => {
    const parsed: unknown = JSON.parse(requestBodyOf(init));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('query' in parsed) ||
      typeof parsed.query !== 'string'
    ) {
      throw new Error('Unexpected GraphQL request body in test');
    }
    const rawVariables: unknown =
      'variables' in parsed ? parsed.variables : null;
    const variables =
      typeof rawVariables === 'object' && rawVariables !== null
        ? rawVariables
        : {};
    const owner =
      'owner' in variables && typeof variables.owner === 'string'
        ? variables.owner
        : undefined;
    const repo =
      'repo' in variables && typeof variables.repo === 'string'
        ? variables.repo
        : undefined;
    const prNumber =
      'prNumber' in variables && typeof variables.prNumber === 'number'
        ? variables.prNumber
        : 0;
    const reviewThreadsAfter =
      'reviewThreadsAfter' in variables &&
      typeof variables.reviewThreadsAfter === 'string'
        ? variables.reviewThreadsAfter
        : null;
    return {
      query: parsed.query,
      variables: { owner, repo, prNumber, reviewThreadsAfter },
      rawVariables: Object.fromEntries(Object.entries(variables)),
    };
  };

  const mockFetchRoutes = (routes: FetchRoutes) =>
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = requestUrlOf(input);
          if (url === 'https://api.github.com/graphql') {
            const body = parseGraphqlRequestBody(init);
            if (
              body.query.includes('IssueRelatedOpenPullRequestUrlsBatch') &&
              routes.relatedOpenPullRequestUrlsBatch
            ) {
              return toResponse(
                routes.relatedOpenPullRequestUrlsBatch(body.rawVariables),
              );
            }
            if (
              body.query.includes('IssueRecordedPullRequestComments') &&
              routes.recordedPullRequestComments
            ) {
              return toResponse(
                routes.recordedPullRequestComments(body.rawVariables),
              );
            }
            if (body.query.includes('timelineItems') && routes.timeline) {
              return toResponse(routes.timeline(body.rawVariables));
            }
            if (
              body.query.includes('PullRequestSlimStatusBatch') &&
              routes.slimPullRequestBatch
            ) {
              return toResponse(routes.slimPullRequestBatch(body.rawVariables));
            }
            if (body.query.includes('query PullRequestMergeability')) {
              return toResponse(
                routes.mergeability?.() ?? {
                  data: {
                    repository: {
                      pullRequest: {
                        mergeable: 'MERGEABLE',
                        mergeStateStatus: 'CLEAN',
                      },
                    },
                  },
                },
              );
            }
            if (
              body.query.includes('PullRequestSlimStatusBatch') &&
              routes.slimPullRequest
            ) {
              const batchData: Record<string, unknown> = {};
              const indexes = Object.keys(body.rawVariables)
                .filter((key) => /^prNumber\d+$/.test(key))
                .map((key) => key.slice('prNumber'.length))
                .filter(
                  (index) =>
                    `owner${index}` in body.rawVariables &&
                    `repo${index}` in body.rawVariables,
                )
                .sort((left, right) => Number(left) - Number(right));
              for (const index of indexes) {
                const owner = body.rawVariables[`owner${index}`];
                const repo = body.rawVariables[`repo${index}`];
                const prNumber = body.rawVariables[`prNumber${index}`];
                const singleResponse = toResponse(
                  routes.slimPullRequest({
                    owner: typeof owner === 'string' ? owner : undefined,
                    repo: typeof repo === 'string' ? repo : undefined,
                    prNumber: typeof prNumber === 'number' ? prNumber : 0,
                    reviewThreadsAfter: null,
                  }),
                );
                if (!singleResponse.ok) {
                  return singleResponse;
                }
                const singleResponseBody: unknown = await singleResponse.json();
                const pullRequest =
                  typeof singleResponseBody === 'object' &&
                  singleResponseBody !== null &&
                  'data' in singleResponseBody &&
                  typeof singleResponseBody.data === 'object' &&
                  singleResponseBody.data !== null &&
                  'repository' in singleResponseBody.data &&
                  typeof singleResponseBody.data.repository === 'object' &&
                  singleResponseBody.data.repository !== null &&
                  'pullRequest' in singleResponseBody.data.repository
                    ? singleResponseBody.data.repository.pullRequest
                    : null;
                batchData[`pullRequest${index}`] = { pullRequest };
              }
              return jsonResponse({ data: batchData });
            }
            if (body.query.includes('headRefOid') && routes.slimPullRequest) {
              return toResponse(routes.slimPullRequest(body.variables));
            }
            throw new Error(`Unexpected GraphQL query in test: ${body.query}`);
          }
          if (url.includes('/rules/branches/')) {
            return toResponse(
              routes.branchRules ? routes.branchRules(url) : [],
            );
          }
          if (/\/branches\/[^/?]+$/.test(url)) {
            return toResponse(
              routes.branchDetail ? routes.branchDetail(url) : {},
            );
          }
          if (url.includes('/check-suites') && !url.includes('/check-runs')) {
            return toResponse(
              routes.checkSuites
                ? routes.checkSuites(url)
                : { total_count: 0, check_suites: [] },
            );
          }
          if (url.includes('/check-runs')) {
            return toResponse(
              routes.checkRuns
                ? routes.checkRuns(url)
                : { total_count: 0, check_runs: [] },
            );
          }
          if (url.includes('/status?')) {
            return toResponse(
              routes.combinedStatus
                ? routes.combinedStatus(url)
                : { statuses: [] },
            );
          }
          if (url.includes('/actions/workflows')) {
            if (routes.workflowList instanceof Response) {
              return routes.workflowList;
            }
            if (routes.workflowList && !Array.isArray(routes.workflowList)) {
              return jsonResponse(routes.workflowList);
            }
            return jsonResponse({ workflows: routes.workflowList ?? [] });
          }
          if (url.includes('/contents/.github/workflows')) {
            const workflowFile = (routes.workflowFiles ?? []).find((entry) =>
              url.includes(entry.path),
            );
            if (/\/contents\/.github\/workflows\/[^?]+/.test(url)) {
              if (!workflowFile)
                return new Response('Not Found', { status: 404 });
              return jsonResponse({
                path: workflowFile.path,
                content: Buffer.from(workflowFile.content).toString('base64'),
                encoding: 'base64',
              });
            }
            return jsonResponse(
              (routes.workflowFiles ?? []).map((workflow) => ({
                name: workflow.path.split('/').pop(),
                path: workflow.path,
                type: 'file',
              })),
            );
          }
          if (url.includes('/pulls/31/files')) {
            return routes.changedFiles instanceof Response
              ? routes.changedFiles
              : jsonResponse(routes.changedFiles ?? []);
          }
          throw new Error(`Unexpected fetch URL in test: ${url}`);
        },
      );

  type FetchSpy = ReturnType<typeof mockFetchRoutes>;

  const countCallsMatching = (
    fetchSpy: FetchSpy,
    predicate: (url: string, body: string) => boolean,
  ): number =>
    fetchSpy.mock.calls.filter(([input, init]: Parameters<typeof fetch>) =>
      predicate(requestUrlOf(input), requestBodyOf(init)),
    ).length;

  const countMergeabilityQueries = (fetchSpy: FetchSpy): number =>
    countCallsMatching(
      fetchSpy,
      (url, body) =>
        url === 'https://api.github.com/graphql' &&
        body.includes('query PullRequestMergeability') &&
        !body.includes('PullRequestSlimStatusBatch'),
    );

  const countSlimPullRequestBatchQueries = (fetchSpy: FetchSpy): number =>
    countCallsMatching(
      fetchSpy,
      (url, body) =>
        url === 'https://api.github.com/graphql' &&
        body.includes('PullRequestSlimStatusBatch'),
    );

  const countSlimPullRequestQueries = (fetchSpy: FetchSpy): number =>
    countCallsMatching(
      fetchSpy,
      (url, body) =>
        url === 'https://api.github.com/graphql' &&
        body.includes('headRefOid') &&
        !body.includes('PullRequestSlimStatusBatch'),
    );

  const countRelatedOpenPrUrlsBatchQueries = (fetchSpy: FetchSpy): number =>
    countCallsMatching(
      fetchSpy,
      (url, body) =>
        url === 'https://api.github.com/graphql' &&
        body.includes('IssueRelatedOpenPullRequestUrlsBatch'),
    );

  const buildSlimPullRequestResponse = (
    overrides: {
      url?: string;
      state?: string;
      isDraft?: boolean;
      headRefName?: string;
      baseRefName?: string;
      mergeable?: string;
      headRefOid?: string;
      reviewThreads?: {
        pageInfo: { endCursor: string | null; hasNextPage: boolean };
        nodes: Array<{ isResolved: boolean }>;
      };
    } = {},
  ) => ({
    data: {
      repository: {
        pullRequest: {
          url:
            overrides.url ??
            'https://github.com/HiromiShikata/test-repository/pull/31',
          state: overrides.state ?? 'OPEN',
          isDraft: overrides.isDraft ?? false,
          headRefName: overrides.headRefName ?? 'feature-branch',
          baseRefName: overrides.baseRefName ?? 'main',
          mergeable: overrides.mergeable ?? 'MERGEABLE',
          headRefOid: overrides.headRefOid ?? 'headsha123',
          reviewThreads: overrides.reviewThreads ?? {
            pageInfo: { endCursor: null, hasNextPage: false },
            nodes: [],
          },
        },
      },
    },
  });

  const buildSlimPullRequestNode = (
    overrides: Parameters<typeof buildSlimPullRequestResponse>[0] = {},
  ) => buildSlimPullRequestResponse(overrides).data.repository.pullRequest;

  describe('getOpenPullRequests batched resolution', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const prUrlOf = (prNumber: number): string =>
      `https://github.com/HiromiShikata/test-repository/pull/${prNumber}`;

    it('resolves every pull request state in one GraphQL request', async () => {
      const prNumbers = [31, 32, 33];
      const capturedVariables: Record<string, unknown>[] = [];
      const fetchSpy = mockFetchRoutes({
        slimPullRequestBatch: (variables) => {
          capturedVariables.push(variables);
          return {
            data: Object.fromEntries(
              prNumbers.map((prNumber, index) => [
                `pullRequest${index}`,
                {
                  pullRequest: buildSlimPullRequestNode({
                    url: prUrlOf(prNumber),
                    headRefName: `feature-${prNumber}`,
                  }),
                },
              ]),
            ),
          };
        },
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests(
        prNumbers.map(prUrlOf),
      );

      expect(countSlimPullRequestBatchQueries(fetchSpy)).toBe(1);
      expect(capturedVariables).toHaveLength(1);
      expect(capturedVariables[0].prNumber0).toBe(31);
      expect(capturedVariables[0].prNumber2).toBe(33);
      expect(Array.from(resolved.keys())).toEqual(prNumbers.map(prUrlOf));
      for (const prNumber of prNumbers) {
        expect(resolved.get(prUrlOf(prNumber))?.branchName).toBe(
          `feature-${prNumber}`,
        );
      }
    });

    it('passes a pull request with one successful check run in the batch when branch rules and branch detail answer HTTP 403', async () => {
      mockFetchRoutes({
        slimPullRequestBatch: () => ({
          data: {
            pullRequest0: {
              pullRequest: buildSlimPullRequestNode({
                url: prUrlOf(31),
                headRefName: 'feature-31',
              }),
            },
          },
        }),
        branchRules: () => new Response('{}', { status: 403 }),
        branchDetail: () => new Response('{}', { status: 403 }),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests([prUrlOf(31)]);

      expect(resolved.get(prUrlOf(31))?.isCiStateSuccess).toBe(true);
      expect(resolved.get(prUrlOf(31))?.isPassedAllCiJob).toBe(true);
    });

    it('resolves a pull request the batch reports as not found to an absent pull request', async () => {
      mockFetchRoutes({
        slimPullRequestBatch: () => ({
          data: { pullRequest0: null },
          errors: [
            {
              message: 'Could not resolve to a PullRequest',
              type: 'NOT_FOUND',
              path: ['pullRequest0', 'pullRequest'],
            },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests([prUrlOf(31)]);

      expect(resolved.has(prUrlOf(31))).toBe(true);
      expect(resolved.get(prUrlOf(31))).toBeNull();
    });

    it('omits a pull request whose alias failed for a reason other than not found so an unknown state is not read as absent', async () => {
      mockFetchRoutes({
        slimPullRequestBatch: () => ({
          data: { pullRequest0: null },
          errors: [
            {
              message: 'Something went wrong while executing your query',
              type: 'SERVICE_UNAVAILABLE',
              path: ['pullRequest0', 'pullRequest'],
            },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests([prUrlOf(31)]);

      expect(resolved.has(prUrlOf(31))).toBe(false);
    });

    it('omits a pull request whose review threads do not fit one page so it is resolved by the paginating path', async () => {
      mockFetchRoutes({
        slimPullRequestBatch: () => ({
          data: {
            pullRequest0: {
              pullRequest: buildSlimPullRequestNode({
                reviewThreads: {
                  pageInfo: { endCursor: 'cursor-1', hasNextPage: true },
                  nodes: [{ isResolved: true }],
                },
              }),
            },
          },
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests([prUrlOf(31)]);

      expect(resolved.has(prUrlOf(31))).toBe(false);
    });

    it('leaves every url of a failed batch unresolved so the caller falls back to the single query', async () => {
      mockFetchRoutes({
        slimPullRequestBatch: () => ({
          data: null,
          errors: [
            { message: 'Something went wrong while executing your query' },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests([
        prUrlOf(31),
        prUrlOf(32),
      ]);

      expect(resolved.size).toBe(0);
    });

    it('resolves an issue url to an absent pull request without issuing any request', async () => {
      const fetchSpy = mockFetchRoutes({});
      const issueUrl =
        'https://github.com/HiromiShikata/test-repository/issues/31';

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests([issueUrl]);

      expect(resolved.get(issueUrl)).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('splits more pull requests than one batch holds into separate GraphQL requests', async () => {
      const prNumbers = Array.from({ length: 101 }, (_, index) => 1000 + index);
      const fetchSpy = mockFetchRoutes({
        slimPullRequestBatch: (variables) => ({
          data: Object.fromEntries(
            Object.keys(variables)
              .filter((name) => name.startsWith('prNumber'))
              .map((name) => [
                `pullRequest${name.slice('prNumber'.length)}`,
                { pullRequest: buildSlimPullRequestNode() },
              ]),
          ),
        }),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.getOpenPullRequests(
        prNumbers.map(prUrlOf),
      );

      expect(countSlimPullRequestBatchQueries(fetchSpy)).toBe(2);
      expect(resolved.size).toBe(prNumbers.length);
    });
  });

  describe('findRelatedOpenPrUrls batched resolution', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const issueUrlOf = (issueNumber: number): string =>
      `https://github.com/HiromiShikata/test-repository/issues/${issueNumber}`;
    const relatedPrUrlOf = (prNumber: number): string =>
      `https://github.com/HiromiShikata/test-repository/pull/${prNumber}`;

    const buildCrossReferencedPullRequestNode = (overrides: {
      prUrl: string;
      prState?: string;
      willCloseTarget?: boolean;
      prBody?: string | null;
    }) => ({
      __typename: 'CrossReferencedEvent',
      willCloseTarget: overrides.willCloseTarget ?? true,
      source: {
        __typename: 'PullRequest',
        url: overrides.prUrl,
        state: overrides.prState ?? 'OPEN',
        body: overrides.prBody ?? null,
      },
    });

    const buildBatchData = (
      aliasEntries: {
        nodes: unknown[];
        hasNextPage?: boolean;
        comments?: {
          nodes: { body: string }[];
          endCursor?: string | null;
          hasNextPage?: boolean;
        };
      }[],
    ) =>
      Object.fromEntries(
        aliasEntries.map((entry, index) => [
          `issue${index}`,
          {
            issue: {
              ...(entry.comments
                ? {
                    comments: {
                      nodes: entry.comments.nodes,
                      pageInfo: {
                        endCursor: entry.comments.endCursor ?? null,
                        hasNextPage: entry.comments.hasNextPage ?? false,
                      },
                    },
                  }
                : {}),
              timelineItems: {
                pageInfo: {
                  endCursor: null,
                  hasNextPage: entry.hasNextPage ?? false,
                },
                nodes: entry.nodes,
              },
            },
          },
        ]),
      );

    it('includes an open pull request recorded in a task comment', async () => {
      const recordedPrUrl = relatedPrUrlOf(300);
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [],
              comments: {
                nodes: [
                  {
                    body: `From: :robot: developer (model)\n\`\`\`json\n{"pullRequestUrl":"${recordedPrUrl}"}\n\`\`\``,
                  },
                ],
              },
            },
          ]),
        }),
        slimPullRequest: (variables) =>
          buildSlimPullRequestResponse({
            url: recordedPrUrl,
            state: variables.prNumber === 300 ? 'OPEN' : 'CLOSED',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([recordedPrUrl]);
    });

    it('leaves recorded pull requests unresolved when timeline pagination is incomplete', async () => {
      const recordedPrUrl = relatedPrUrlOf(302);
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: relatedPrUrlOf(303),
                }),
              ],
              hasNextPage: true,
              comments: {
                nodes: [
                  {
                    body:
                      'From: :robot: developer (model)\n```json\n' +
                      `{"pullRequestUrl":"${recordedPrUrl}"}\n` +
                      '```',
                  },
                ],
              },
            },
          ]),
        }),
        slimPullRequest: (variables) =>
          buildSlimPullRequestResponse({
            url: recordedPrUrl,
            state: variables.prNumber === 302 ? 'OPEN' : 'CLOSED',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.has(issueUrlOf(1))).toBe(false);
    });

    it('reads every comment page and excludes a recorded pull request that is no longer open', async () => {
      const recordedPrUrl = relatedPrUrlOf(301);
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [],
              comments: {
                nodes: [],
                endCursor: 'comments-page-2',
                hasNextPage: true,
              },
            },
          ]),
        }),
        recordedPullRequestComments: () => ({
          data: {
            repository: {
              issue: {
                comments: {
                  nodes: [
                    {
                      body: `\`\`\`json\n{"pullRequestUrl":"${recordedPrUrl}"}\n\`\`\``,
                    },
                  ],
                  pageInfo: { endCursor: null, hasNextPage: false },
                },
              },
            },
          },
        }),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: recordedPrUrl,
            state: 'MERGED',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });

    it('resolves the related open pull request urls of every issue in one GraphQL request', async () => {
      const capturedVariables: Record<string, unknown>[] = [];
      const fetchSpy = mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: (variables) => {
          capturedVariables.push(variables);
          return {
            data: buildBatchData([
              {
                nodes: [
                  buildCrossReferencedPullRequestNode({
                    prUrl: relatedPrUrlOf(100),
                  }),
                ],
              },
              {
                nodes: [
                  buildCrossReferencedPullRequestNode({
                    prUrl: relatedPrUrlOf(200),
                  }),
                ],
              },
              { nodes: [] },
            ]),
          };
        },
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([
        issueUrlOf(1),
        issueUrlOf(2),
        issueUrlOf(3),
      ]);

      expect(countRelatedOpenPrUrlsBatchQueries(fetchSpy)).toBe(1);
      expect(capturedVariables).toHaveLength(1);
      expect(capturedVariables[0].issueNumber0).toBe(1);
      expect(capturedVariables[0].issueNumber2).toBe(3);
      expect(resolved.get(issueUrlOf(1))).toEqual([relatedPrUrlOf(100)]);
      expect(resolved.get(issueUrlOf(2))).toEqual([relatedPrUrlOf(200)]);
      expect(resolved.get(issueUrlOf(3))).toEqual([]);
    });

    it('excludes a cross-referenced pull request that is not open', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: relatedPrUrlOf(100),
                  prState: 'CLOSED',
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });

    it('includes a cross-repo pull request whose body carries the closing keyword for the issue and excludes one that only mentions it', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: 'https://github.com/HiromiShikata/other-repo/pull/5',
                  willCloseTarget: false,
                  prBody: `Closes ${issueUrlOf(1)}`,
                }),
                buildCrossReferencedPullRequestNode({
                  prUrl: 'https://github.com/HiromiShikata/other-repo/pull/6',
                  willCloseTarget: false,
                  prBody: 'Mentions the issue without a closing keyword',
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([
        'https://github.com/HiromiShikata/other-repo/pull/5',
      ]);
    });

    it('excludes a cross-repo pull request whose body only mentions the issue in a bullet list', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: 'https://github.com/other-owner/other-repo/pull/6',
                  willCloseTarget: false,
                  prBody: `- ${issueUrlOf(1)}`,
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });

    it('excludes a cross-repo pull request whose body only names the issue on a Relates to line', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: 'https://github.com/other-owner/other-repo/pull/6',
                  willCloseTarget: false,
                  prBody: `Relates to ${issueUrlOf(1)}`,
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });

    it('includes a cross-repo pull request whose Ref line names the issue', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: 'https://github.com/other-owner/other-repo/pull/6',
                  willCloseTarget: false,
                  prBody: `Ref ${issueUrlOf(1)}`,
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([
        'https://github.com/other-owner/other-repo/pull/6',
      ]);
    });

    it('omits an issue whose timeline does not fit one page so it is resolved by the paginating path', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: relatedPrUrlOf(100),
                }),
              ],
              hasNextPage: true,
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.has(issueUrlOf(1))).toBe(false);
    });

    it('omits an issue whose alias failed for a reason other than not found so an unknown state is not read as absent', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: { issue0: null },
          errors: [
            {
              message: 'Something went wrong while executing your query',
              type: 'SERVICE_UNAVAILABLE',
              path: ['issue0', 'issue'],
            },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.has(issueUrlOf(1))).toBe(false);
    });

    it('resolves an issue the batch reports as not found to no related open pull request', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: { issue0: null },
          errors: [
            {
              message: 'Could not resolve to an Issue',
              type: 'NOT_FOUND',
              path: ['issue0', 'issue'],
            },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });

    it('leaves every issue of a failed batch unresolved so the caller falls back to the per-issue lookup', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: null,
          errors: [
            { message: 'Something went wrong while executing your query' },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([
        issueUrlOf(1),
        issueUrlOf(2),
      ]);

      expect(resolved.size).toBe(0);
    });

    it('omits a pull request url without issuing any request because it has no related-issue timeline', async () => {
      const fetchSpy = mockFetchRoutes({});

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([
        relatedPrUrlOf(31),
      ]);

      expect(resolved.size).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('splits more issues than one batch holds into separate GraphQL requests', async () => {
      const issueNumbers = Array.from({ length: 101 }, (_, index) => index + 1);
      const fetchSpy = mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: (variables) => ({
          data: buildBatchData(
            Object.keys(variables)
              .filter((name) => name.startsWith('issueNumber'))
              .map(() => ({ nodes: [] })),
          ),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls(
        issueNumbers.map(issueUrlOf),
      );

      expect(countRelatedOpenPrUrlsBatchQueries(fetchSpy)).toBe(2);
      expect(resolved.size).toBe(issueNumbers.length);
    });

    it('includes a cross-referenced pull request whose source is open and marked to close the target issue', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: relatedPrUrlOf(100),
                  willCloseTarget: true,
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([relatedPrUrlOf(100)]);
    });

    it('includes a cross-repo pull request marked to close the target issue even when its body has no keyword', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: 'https://github.com/other-owner/other-repo/pull/21',
                  willCloseTarget: true,
                  prBody: 'No closing keyword in this body',
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([
        'https://github.com/other-owner/other-repo/pull/21',
      ]);
    });

    it('excludes a timeline item that is not a CrossReferencedEvent', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [{ __typename: 'IssueComment' }],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });

    it('resolves an issue whose timeline nodes include a null entry from the GitHub GraphQL API without discarding the rest of the batch', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                null,
                buildCrossReferencedPullRequestNode({
                  prUrl: relatedPrUrlOf(100),
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([relatedPrUrlOf(100)]);
    });

    const issueNumbersFromRequestVariables = (
      variables: Record<string, unknown>,
    ): number[] =>
      Object.entries(variables)
        .filter(([key]) => key.startsWith('issueNumber'))
        .sort(
          ([a], [b]) =>
            Number(a.replace('issueNumber', '')) -
            Number(b.replace('issueNumber', '')),
        )
        .map(([, value]) => Number(value));

    const poisonedIssueResolvablePrUrlsByIssueNumber: Record<number, string[]> =
      {
        1: [relatedPrUrlOf(101)],
        2: [relatedPrUrlOf(102)],
        4: [relatedPrUrlOf(104)],
      };
    const poisonIssueNumber = 3;

    const buildPoisonedBatchRoute =
      () =>
      (variables: Record<string, unknown>): Response | object => {
        const issueNumbers = issueNumbersFromRequestVariables(variables);
        if (issueNumbers.includes(poisonIssueNumber)) {
          return {
            data: null,
            errors: [
              {
                message:
                  'Something went wrong while executing your query on 2026-09-30T11:10:05Z.',
                type: 'INTERNAL',
              },
            ],
          };
        }
        return {
          data: buildBatchData(
            issueNumbers.map((issueNumber) => ({
              nodes: (
                poisonedIssueResolvablePrUrlsByIssueNumber[issueNumber] ?? []
              ).map((prUrl) => buildCrossReferencedPullRequestNode({ prUrl })),
            })),
          ),
        };
      };

    it('resolves every other issue of a batch by bisecting around the one issue whose request keeps failing', async () => {
      const fetchSpy = mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: buildPoisonedBatchRoute(),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([
        issueUrlOf(1),
        issueUrlOf(2),
        issueUrlOf(3),
        issueUrlOf(4),
      ]);

      expect(resolved.get(issueUrlOf(1))).toEqual([relatedPrUrlOf(101)]);
      expect(resolved.get(issueUrlOf(2))).toEqual([relatedPrUrlOf(102)]);
      expect(resolved.get(issueUrlOf(4))).toEqual([relatedPrUrlOf(104)]);
      expect(resolved.has(issueUrlOf(3))).toBe(false);
      expect(countRelatedOpenPrUrlsBatchQueries(fetchSpy)).toBeGreaterThan(1);
    });

    it('logs the specific unresolved issue url of the issue whose request keeps failing, instead of a generic batch-skipped message naming no issue', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: buildPoisonedBatchRoute(),
      });
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.findRelatedOpenPrUrls([
        issueUrlOf(1),
        issueUrlOf(2),
        issueUrlOf(3),
        issueUrlOf(4),
      ]);

      expect(
        consoleWarnSpy.mock.calls.some(([message]) =>
          String(message).includes(issueUrlOf(poisonIssueNumber)),
        ),
      ).toBe(true);
    });

    it('includes a same-repo pull request whose body carries the plain shorthand closing keyword for an issue that is already closed', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: relatedPrUrlOf(1),
                  willCloseTarget: false,
                  prBody: 'Closes #1',
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([relatedPrUrlOf(1)]);
    });

    it('excludes a same-repo pull request whose closing keyword names a different issue', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl: relatedPrUrlOf(10),
                  willCloseTarget: false,
                  prBody: 'Closes #10',
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });

    it('excludes a cross-repo pull request that uses the same-repo shorthand closing keyword', async () => {
      mockFetchRoutes({
        relatedOpenPullRequestUrlsBatch: () => ({
          data: buildBatchData([
            {
              nodes: [
                buildCrossReferencedPullRequestNode({
                  prUrl:
                    'https://github.com/HiromiShikata/another-repository/pull/55',
                  willCloseTarget: false,
                  prBody: 'Closes #1',
                }),
              ],
            },
          ]),
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const resolved = await repository.findRelatedOpenPrUrls([issueUrlOf(1)]);

      expect(resolved.get(issueUrlOf(1))).toEqual([]);
    });
  });

  describe('getOpenPullRequest CI state computation', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('returns isCiStateSuccess true when the latest check run per name is success even though an older run has failure', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 2,
          check_runs: [
            {
              id: 100,
              name: 'check_pull_requests_to_link_issues',
              conclusion: 'failure',
            },
            {
              id: 200,
              name: 'check_pull_requests_to_link_issues',
              conclusion: 'success',
            },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(true);
      expect(result?.isPassedAllCiJob).toBe(true);
    });

    it('returns isCiStateSuccess false when the latest check run per name has failure conclusion', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 2,
          check_runs: [
            { id: 100, name: 'ci', conclusion: 'success' },
            { id: 200, name: 'ci', conclusion: 'failure' },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(false);
      expect(result?.isPassedAllCiJob).toBe(false);
      expect(result?.isCiFailing).toBe(true);
    });

    it('returns isCiStateSuccess false when the latest check run per name has null conclusion (still running)', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 2,
          check_runs: [
            { id: 100, name: 'ci', conclusion: 'failure' },
            { id: 200, name: 'ci', conclusion: null },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(false);
      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('returns isCiStateSuccess false when a commit status context has failure state', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        combinedStatus: () => ({
          statuses: [{ context: 'external-ci', state: 'failure' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(false);
    });

    it('returns isCiStateSuccess false when the head commit has no check runs and no commit statuses', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(false);
      expect(result?.isPassedAllCiJob).toBe(true);
    });

    it('T6: reports the same passing no-CI decision for the pull-request item path', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () => ({ statuses: [] }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(true);
    });

    it('T6: reports a pull-request item as failing when a workflow triggers for changed files', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () => ({ statuses: [] }),
        workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
        workflowFiles: [
          { path: '.github/workflows/ci.yml', content: 'on: pull_request\n' },
        ],
        changedFiles: [{ filename: 'src/index.ts' }],
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('T7: rejects a pull-request item when branch rules are forbidden', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () =>
          new Response(JSON.stringify({ message: 'Forbidden' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () => ({ statuses: [] }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('T8a: rejects a pull-request item when the base branch detail is forbidden', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () => [],
        branchDetail: () =>
          new Response(JSON.stringify({ message: 'Forbidden' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () => ({ statuses: [] }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('T8b: rejects a pull-request item when branch rules are missing', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () =>
          new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
        branchDetail: () => ({}),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () => ({ statuses: [] }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('T8c: rejects a pull-request item when check runs and check suites are missing', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () => [],
        branchDetail: () => ({}),
        checkRuns: () =>
          new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
        checkSuites: () =>
          new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
        combinedStatus: () => ({ statuses: [] }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('returns cached check-run results without additional REST calls for the same commit SHA', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const prUrl = 'https://github.com/HiromiShikata/test-repository/pull/31';
      const result1 = await repository.getOpenPullRequest(prUrl);
      const result2 = await repository.getOpenPullRequest(prUrl);

      const checkRunsCalls = fetchSpy.mock.calls.filter(([input]) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        return url.includes('/check-runs');
      });
      expect(checkRunsCalls).toHaveLength(1);
      expect(result1?.isCiStateSuccess).toBe(true);
      expect(result2?.isCiStateSuccess).toBe(true);
    });

    it('combines REST check runs and commit statuses into one CI success evaluation', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'unit-test', conclusion: 'success' }],
        }),
        combinedStatus: () => ({
          statuses: [{ context: 'external-ci', state: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(true);
      expect(result?.isPassedAllCiJob).toBe(true);
    });

    it('returns isCiStateSuccess true when check run conclusions are neutral or skipped', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 2,
          check_runs: [
            { id: 100, name: 'lint', conclusion: 'neutral' },
            { id: 200, name: 'docs', conclusion: 'skipped' },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(true);
      expect(result?.isPassedAllCiJob).toBe(true);
    });
  });

  describe('getCommitCiContexts rate limit resetAt propagation', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const prUrl = 'https://github.com/HiromiShikata/test-repository/pull/31';

    it('populates rateLimitResetAt when the check-runs page-1 fetch is rate-limited with a future reset', async () => {
      const resetEpochSeconds = Math.floor(Date.now() / 1000) + 60;
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () =>
          new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.getOpenPullRequest(prUrl);

      await expect(result).rejects.toThrow(GitHubRateLimitError);
      await expect(result).rejects.toMatchObject({
        rateLimitResetAt: new Date(resetEpochSeconds * 1000).toISOString(),
      });
    });

    it('populates rateLimitResetAt when the check-runs page-2 fetch is rate-limited with a future reset', async () => {
      const resetEpochSeconds = Math.floor(Date.now() / 1000) + 60;
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: (url) => {
          if (url.includes('page=2')) {
            return new Response(
              JSON.stringify({ message: 'API rate limit exceeded' }),
              {
                status: 403,
                headers: {
                  'x-ratelimit-remaining': '0',
                  'x-ratelimit-reset': String(resetEpochSeconds),
                },
              },
            );
          }
          return {
            total_count: 150,
            check_runs: Array.from({ length: 100 }, (_, index) => ({
              id: index,
              name: `check-${index}`,
              conclusion: 'success',
            })),
          };
        },
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.getOpenPullRequest(prUrl);

      await expect(result).rejects.toThrow(GitHubRateLimitError);
      await expect(result).rejects.toMatchObject({
        rateLimitResetAt: new Date(resetEpochSeconds * 1000).toISOString(),
      });
    });

    it('populates rateLimitResetAt when the combined-status fetch is rate-limited with a future reset', async () => {
      const resetEpochSeconds = Math.floor(Date.now() / 1000) + 60;
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () =>
          new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.getOpenPullRequest(prUrl);

      await expect(result).rejects.toThrow(GitHubRateLimitError);
      await expect(result).rejects.toMatchObject({
        rateLimitResetAt: new Date(resetEpochSeconds * 1000).toISOString(),
      });
    });
  });

  describe('getOpenPullRequest required check resolution via REST', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('reports missing required checks merged from branch rules and classic branch protection', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () => [
          {
            type: 'required_status_checks',
            parameters: {
              required_status_checks: [{ context: 'ruleset-check' }],
            },
          },
          { type: 'deletion' },
        ],
        branchDetail: () => ({
          protection: {
            required_status_checks: { contexts: ['classic-check'] },
          },
        }),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ruleset-check', conclusion: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.missingRequiredCheckNames).toEqual(['classic-check']);
      expect(result?.isCiStateSuccess).toBe(true);
      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('passes all required checks when every required check name has reported on the head commit', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () => [
          {
            type: 'required_status_checks',
            parameters: {
              required_status_checks: [{ context: 'ruleset-check' }],
            },
          },
        ],
        branchDetail: () => ({
          protection: {
            required_status_checks: { contexts: ['classic-check'] },
          },
        }),
        checkRuns: () => ({
          total_count: 2,
          check_runs: [
            { id: 1, name: 'ruleset-check', conclusion: 'success' },
            { id: 2, name: 'classic-check', conclusion: 'success' },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.missingRequiredCheckNames).toEqual([]);
      expect(result?.isPassedAllCiJob).toBe(true);
    });

    it('treats HTTP 403 from branch rules and branch detail as no required checks and keeps evaluating the PR', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const planLimitationMessage =
        'Upgrade to GitHub Pro or make this repository public to enable this feature.';
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () =>
          new Response(JSON.stringify({ message: planLimitationMessage }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
        branchDetail: () =>
          new Response(JSON.stringify({ message: planLimitationMessage }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'unit-test', conclusion: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.missingRequiredCheckNames).toEqual([]);
      expect(result?.isCiStateSuccess).toBe(true);
      expect(result?.isPassedAllCiJob).toBe(true);
      const warnMessages = warnSpy.mock.calls.map((call) => String(call[0]));
      expect(
        warnMessages.some(
          (message) =>
            message.includes('branch rules are not accessible') &&
            message.includes(planLimitationMessage),
        ),
      ).toBe(true);
      expect(
        warnMessages.some(
          (message) =>
            message.includes(
              'branch detail (classic protection) is not accessible',
            ) && message.includes(planLimitationMessage),
        ),
      ).toBe(true);
    });

    it('caches the empty result from an HTTP 403 so the branch rules endpoint is not fetched again within the TTL', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      const forbidden = () =>
        new Response(
          JSON.stringify({
            message:
              'Upgrade to GitHub Pro or make this repository public to enable this feature.',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: forbidden,
        branchDetail: forbidden,
      });

      const { repository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(
        new Date('2026-01-01T00:00:00.000Z'),
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/rules/branches/')),
      ).toBe(1);
      expect(
        countCallsMatching(fetchSpy, (url) => /\/branches\/[^/?]+$/.test(url)),
      ).toBe(1);
    });

    it('treats HTTP 404 from branch rules and branch detail as no required checks without warning', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () =>
          new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
        branchDetail: () =>
          new Response(JSON.stringify({ message: 'Branch not found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'unit-test', conclusion: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.missingRequiredCheckNames).toEqual([]);
      expect(result?.isPassedAllCiJob).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('still throws when branch rules fetch fails with a non-403 non-404 status', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () =>
          new Response(JSON.stringify({ message: 'Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getOpenPullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/31',
        ),
      ).rejects.toThrow(/Failed to fetch branch rules/);
    });

    it('still throws a plain Error, not GitHubRateLimitError, when branch rules fetch fails with a non-403 non-404 status', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () =>
          new Response(JSON.stringify({ message: 'Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.getOpenPullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/31',
        ),
      ).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('still throws a plain Error, not GitHubRateLimitError, when branch detail fetch fails with a non-403 non-404 status', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchDetail: () =>
          new Response(JSON.stringify({ message: 'Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      await expect(result).rejects.toThrow(/Failed to fetch branch detail/);
      await expect(result).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    const requiredCheckNamesRateLimitedFetchCases: {
      name: string;
      route: 'branchRules' | 'branchDetail';
    }[] = [
      { name: 'branch rules fetch', route: 'branchRules' },
      { name: 'branch detail fetch', route: 'branchDetail' },
    ];

    it.each(requiredCheckNamesRateLimitedFetchCases)(
      'throws GitHubRateLimitError, not a generic Error, when the $name fails with a rate-limited status',
      async (testCase) => {
        const rateLimitedResponse = () =>
          new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
            },
          });
        mockFetchRoutes({
          slimPullRequest: () => buildSlimPullRequestResponse(),
          [testCase.route]: rateLimitedResponse,
        });

        const { repository } = createApiV3CheerioRestIssueRepository();

        await expect(
          repository.getOpenPullRequest(
            'https://github.com/HiromiShikata/test-repository/pull/31',
          ),
        ).rejects.toThrow(GitHubRateLimitError);
      },
    );

    it('reads required check names from disk cache when in-memory cache is empty and does not call the branch rules API', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [
            { id: 1, name: 'cached-required-check', conclusion: 'success' },
          ],
        }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockImplementation(async (key) => {
        if (key.startsWith('requiredCheckNames/')) {
          return {
            fetchedAtMs: new Date('2026-01-01T00:00:00.000Z').getTime(),
            names: ['cached-required-check'],
          };
        }
        return null;
      });
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.missingRequiredCheckNames).toEqual([]);
      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/rules/branches/')),
      ).toBe(0);
    });

    it('writes required check names to disk cache after fetching from the API', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () => [
          {
            type: 'required_status_checks',
            parameters: {
              required_status_checks: [{ context: 'ci-check' }],
            },
          },
        ],
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci-check', conclusion: 'success' }],
        }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      const requiredCheckCall =
        localStorageCacheRepository.setSingle.mock.calls.find(([key]) =>
          key.startsWith('requiredCheckNames/'),
        );
      expect(requiredCheckCall).toBeDefined();
      const writtenRequiredCheckValue = requiredCheckCall?.[1];
      expect(
        typeof writtenRequiredCheckValue === 'object' &&
          writtenRequiredCheckValue !== null &&
          'fetchedAtMs' in writtenRequiredCheckValue &&
          typeof writtenRequiredCheckValue.fetchedAtMs === 'number' &&
          'names' in writtenRequiredCheckValue &&
          Array.isArray(writtenRequiredCheckValue.names) &&
          writtenRequiredCheckValue.names[0] === 'ci-check',
      ).toBe(true);
    });
  });

  describe('required check names TTL cache', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fetches branch rules only once for repeated calls on the same base branch within the TTL', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
      });

      const { repository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(
        new Date('2026-01-01T00:00:00.000Z'),
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/rules/branches/')),
      ).toBe(1);
      expect(
        countCallsMatching(fetchSpy, (url) => /\/branches\/[^/?]+$/.test(url)),
      ).toBe(1);
    });

    it('fetches branch rules again after the TTL has expired', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
      });

      const { repository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const baseTimeMs = new Date('2026-01-01T00:00:00.000Z').getTime();
      dateRepository.now
        .mockResolvedValueOnce(new Date(baseTimeMs))
        .mockResolvedValueOnce(
          new Date(baseTimeMs + REQUIRED_CHECKS_CACHE_TTL_MS + 1),
        );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/rules/branches/')),
      ).toBe(2);
    });

    it('fetches branch rules separately for different base branches (cache miss)', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: (variables) =>
          buildSlimPullRequestResponse({
            url: `https://github.com/HiromiShikata/test-repository/pull/${variables.prNumber}`,
            baseRefName: variables.prNumber === 31 ? 'main' : 'develop',
          }),
      });

      const { repository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(
        new Date('2026-01-01T00:00:00.000Z'),
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/32',
      );

      expect(
        countCallsMatching(fetchSpy, (url) =>
          url.includes('/rules/branches/main'),
        ),
      ).toBe(1);
      expect(
        countCallsMatching(fetchSpy, (url) =>
          url.includes('/rules/branches/develop'),
        ),
      ).toBe(1);
    });
  });

  describe('getRequiredCheckNames disk cache', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('skips HTTP requests and returns names when disk cache is within TTL', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
      });

      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const baseTime = new Date('2026-01-01T00:08:00.000Z');
      dateRepository.now.mockResolvedValue(baseTime);
      localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          if (key.startsWith('requiredCheckNames/')) {
            return {
              fetchedAtMs: new Date('2026-01-01T00:00:00.000Z').getTime(),
              names: ['required-check'],
            };
          }
          return null;
        },
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.missingRequiredCheckNames).toEqual(['required-check']);
      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/rules/branches/')),
      ).toBe(0);
      expect(
        countCallsMatching(fetchSpy, (url) => /\/branches\/[^/?]+$/.test(url)),
      ).toBe(0);
    });

    it('issues HTTP requests and writes to disk when disk cache is absent', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        branchRules: () => [
          {
            type: 'required_status_checks',
            parameters: {
              required_status_checks: [{ context: 'cached-check' }],
            },
          },
        ],
      });

      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(
        new Date('2026-01-01T00:00:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      const requiredChecksCacheWrite =
        localStorageCacheRepository.setSingle.mock.calls.find(
          ([key]) =>
            typeof key === 'string' && key.startsWith('requiredCheckNames/'),
        );
      expect(requiredChecksCacheWrite).toBeDefined();
      const writtenKey = requiredChecksCacheWrite?.[0];
      expect(writtenKey).toContain('HiromiShikata');
      expect(writtenKey).toContain('test-repository');
      expect(writtenKey).toContain('main');
      const writtenValue = requiredChecksCacheWrite?.[1];
      expect(
        typeof writtenValue === 'object' &&
          writtenValue !== null &&
          'names' in writtenValue &&
          Array.isArray(writtenValue.names) &&
          'fetchedAtMs' in writtenValue &&
          typeof writtenValue.fetchedAtMs === 'number',
      ).toBe(true);
    });

    it('issues HTTP requests when disk cache TTL has expired', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
      });

      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const expiredFetchedAt = '2026-01-01T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(
        new Date(
          new Date(expiredFetchedAt).getTime() +
            REQUIRED_CHECKS_CACHE_TTL_MS +
            1,
        ),
      );
      localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          if (key.startsWith('requiredCheckNames/')) {
            return {
              fetchedAtMs: new Date(expiredFetchedAt).getTime(),
              names: ['stale-check'],
            };
          }
          return null;
        },
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/rules/branches/')),
      ).toBeGreaterThanOrEqual(1);
    });

    it('uses different disk cache keys for different owner/repo/branch combinations', async () => {
      mockFetchRoutes({
        slimPullRequest: (variables) =>
          buildSlimPullRequestResponse({
            url: `https://github.com/HiromiShikata/test-repository/pull/${variables.prNumber}`,
            baseRefName: variables.prNumber === 31 ? 'main' : 'develop',
          }),
      });

      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(
        new Date('2026-01-01T00:00:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/32',
      );

      const requiredCheckCacheKeys =
        localStorageCacheRepository.setSingle.mock.calls
          .filter(
            ([key]) =>
              typeof key === 'string' && key.startsWith('requiredCheckNames/'),
          )
          .map(([key]) => key);
      expect(requiredCheckCacheKeys).toHaveLength(2);
      expect(requiredCheckCacheKeys[0]).not.toBe(requiredCheckCacheKeys[1]);
      expect(requiredCheckCacheKeys.some((k) => k.includes('main'))).toBe(true);
      expect(requiredCheckCacheKeys.some((k) => k.includes('develop'))).toBe(
        true,
      );
    });
  });

  describe('getCommitCiContexts disk cache and graceful rate-limit degradation', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fetches from API and writes disk cache when no cache exists', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(localStorageCacheRepository.getSingle).toHaveBeenCalledWith(
        expect.stringContaining('ciContexts/'),
      );
      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.stringContaining('ciContexts/'),
        expect.anything(),
      );
      const ciContextsCacheWrite =
        localStorageCacheRepository.setSingle.mock.calls.find(
          ([key]) => typeof key === 'string' && key.startsWith('ciContexts/'),
        )?.[1];
      expect(
        typeof ciContextsCacheWrite === 'object' &&
          ciContextsCacheWrite !== null &&
          'fetchedAt' in ciContextsCacheWrite &&
          typeof ciContextsCacheWrite.fetchedAt === 'string',
      ).toBe(true);
      expect(
        typeof ciContextsCacheWrite === 'object' &&
          ciContextsCacheWrite !== null &&
          'contexts' in ciContextsCacheWrite &&
          Array.isArray(ciContextsCacheWrite.contexts) &&
          ciContextsCacheWrite.contexts.some(
            (ctx: unknown) =>
              typeof ctx === 'object' &&
              ctx !== null &&
              'name' in ctx &&
              ctx.name === 'ci',
          ),
      ).toBe(true);
    });

    it('returns disk-cached contexts immediately when all CheckRun conclusions are non-null', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        etag: '"abc123"',
        contexts: [
          {
            __typename: 'CheckRun',
            name: 'ci',
            conclusion: 'SUCCESS',
            databaseId: 1,
          },
        ],
        fetchedAt: '2026-09-05T06:00:00.000Z',
      });

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isCiStateSuccess).toBe(true);
      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/check-runs')),
      ).toBe(0);
    });

    it('sends If-None-Match header when ETag is cached and returns 304 without a new API call', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => new Response(null, { status: 304 }),
      });

      const cachedContexts = [
        {
          __typename: 'CheckRun' as const,
          name: 'ci',
          conclusion: null,
          databaseId: 1,
        },
      ];
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        etag: '"etag-value-42"',
        contexts: cachedContexts,
        fetchedAt: '2026-09-05T06:10:00.000Z',
      });

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      const checkRunsCall = fetchSpy.mock.calls.find(([input]) =>
        requestUrlOf(input).includes('/check-runs'),
      );
      expect(checkRunsCall).toBeDefined();
      const rawHeaders = checkRunsCall?.[1]?.headers;
      const ifNoneMatch =
        rawHeaders !== null &&
        typeof rawHeaders === 'object' &&
        'If-None-Match' in rawHeaders
          ? String(rawHeaders['If-None-Match'])
          : undefined;
      expect(ifNoneMatch).toBe('"etag-value-42"');
      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/check-runs')),
      ).toBe(1);
      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalledWith(
        expect.stringContaining('ciContexts/'),
        expect.anything(),
      );
    });

    it('returns stale disk-cached contexts and logs a warning when rate-limited and cache exists', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () =>
          new Response(
            JSON.stringify({ message: 'secondary rate limit exceeded' }),
            {
              status: 403,
              headers: {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
              },
            },
          ),
      });

      const cachedContexts = [
        {
          __typename: 'CheckRun' as const,
          name: 'ci',
          conclusion: null,
          databaseId: 1,
        },
      ];
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        etag: null,
        contexts: cachedContexts,
        fetchedAt: new Date(Date.now() - 120_000).toISOString(),
      });

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Rate limited'),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('returning cached state'),
      );
    });

    it('throws GitHubRateLimitError when rate-limited and no disk cache exists', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () =>
          new Response(
            JSON.stringify({ message: 'secondary rate limit exceeded' }),
            {
              status: 403,
              headers: { 'x-ratelimit-remaining': '0' },
            },
          ),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);

      await expect(
        repository.getOpenPullRequest(
          'https://github.com/HiromiShikata/test-repository/pull/31',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });

    it('does not pass a pull request from a disk-cached empty context list when check runs are rate-limited', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () =>
          new Response(
            JSON.stringify({ message: 'secondary rate limit exceeded' }),
            {
              status: 403,
              headers: { 'x-ratelimit-remaining': '0' },
            },
          ),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        etag: null,
        contexts: [],
        fetchedAt: '2026-09-05T06:00:00.000Z',
      });

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('does not pass a pull request from a disk-cached empty context list when the combined status is rate-limited', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () =>
          new Response(
            JSON.stringify({ message: 'secondary rate limit exceeded' }),
            {
              status: 403,
              headers: { 'x-ratelimit-remaining': '0' },
            },
          ),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        etag: null,
        combinedStatusEtag: null,
        contexts: [],
        fetchedAt: '2026-09-05T06:00:00.000Z',
      });

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('re-reads check runs without a conditional header when the disk-cached list is empty, so a failing status on the same commit is not missed', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({ total_count: 0, check_runs: [] }),
        combinedStatus: () => ({
          state: 'failure',
          statuses: [{ context: 'ci', state: 'failure' }],
        }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue({
        etag: '"empty-list-etag"',
        combinedStatusEtag: null,
        contexts: [],
        fetchedAt: '2026-09-05T06:00:00.000Z',
      });

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      const checkRunsCall = fetchSpy.mock.calls.find(([input]) =>
        requestUrlOf(input).includes('/check-runs'),
      );
      expect(
        new Headers(checkRunsCall?.[1]?.headers).get('If-None-Match'),
      ).toBeNull();
      expect(result?.isPassedAllCiJob).toBe(false);
    });

    it('makes only one check-runs HTTP call for two getOpenPullRequest calls with the same commit SHA', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );
      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(
        countCallsMatching(fetchSpy, (url) => url.includes('/check-runs')),
      ).toBe(1);
    });
  });

  describe('combined status conditional request', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('sends If-None-Match header for combined status when combinedStatusEtag is in disk cache', async () => {
      const cachedContexts = [
        {
          __typename: 'CheckRun' as const,
          name: 'ci',
          conclusion: null,
          databaseId: 1,
        },
        {
          __typename: 'StatusContext' as const,
          context: 'ext-ci',
          state: 'SUCCESS',
        },
      ];
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
        combinedStatus: () => ({ statuses: [] }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          if (key.startsWith('ciContexts/')) {
            return {
              etag: '"check-runs-etag"',
              combinedStatusEtag: '"combined-status-etag-42"',
              contexts: cachedContexts,
              fetchedAt: new Date(Date.now() - 60_000).toISOString(),
            };
          }
          return null;
        },
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      const combinedStatusCall = fetchSpy.mock.calls.find(([input]) =>
        requestUrlOf(input).includes('/status?'),
      );
      expect(combinedStatusCall).toBeDefined();
      const rawHeaders = combinedStatusCall?.[1]?.headers;
      const ifNoneMatch =
        rawHeaders !== null &&
        typeof rawHeaders === 'object' &&
        'If-None-Match' in rawHeaders
          ? String(rawHeaders['If-None-Match'])
          : undefined;
      expect(ifNoneMatch).toBe('"combined-status-etag-42"');
    });

    it('returns cached StatusContext nodes and check-run data when combined status responds with 304', async () => {
      const cachedStatusContext = {
        __typename: 'StatusContext' as const,
        context: 'ext-ci',
        state: 'SUCCESS',
      };
      const cachedContexts = [
        {
          __typename: 'CheckRun' as const,
          name: 'old-ci',
          conclusion: null,
          databaseId: 99,
        },
        cachedStatusContext,
      ];
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
        combinedStatus: () => new Response(null, { status: 304 }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          if (key.startsWith('ciContexts/')) {
            return {
              etag: null,
              combinedStatusEtag: '"status-etag-99"',
              contexts: cachedContexts,
              fetchedAt: new Date(Date.now() - 60_000).toISOString(),
            };
          }
          return null;
        },
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isCiStateSuccess).toBe(true);

      const ciContextsCacheWrite =
        localStorageCacheRepository.setSingle.mock.calls.find(
          ([key]) => typeof key === 'string' && key.startsWith('ciContexts/'),
        );
      expect(ciContextsCacheWrite).toBeDefined();
      const writtenCacheValue = ciContextsCacheWrite?.[1];
      const writtenContexts =
        typeof writtenCacheValue === 'object' &&
        writtenCacheValue !== null &&
        'contexts' in writtenCacheValue &&
        Array.isArray(writtenCacheValue.contexts)
          ? writtenCacheValue.contexts
          : undefined;
      expect(writtenContexts).toBeDefined();
      expect(
        writtenContexts?.some(
          (ctx: unknown) =>
            typeof ctx === 'object' &&
            ctx !== null &&
            '__typename' in ctx &&
            ctx.__typename === 'StatusContext',
        ),
      ).toBe(true);
      expect(
        writtenContexts?.some(
          (ctx: unknown) =>
            typeof ctx === 'object' &&
            ctx !== null &&
            '__typename' in ctx &&
            ctx.__typename === 'CheckRun' &&
            'name' in ctx &&
            ctx.name === 'ci',
        ),
      ).toBe(true);
    });

    it('does not send If-None-Match for combined status when disk cache has no combinedStatusEtag', async () => {
      const cachedContexts = [
        {
          __typename: 'CheckRun' as const,
          name: 'ci',
          conclusion: null,
          databaseId: 1,
        },
      ];
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
        combinedStatus: () => ({ statuses: [] }),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          if (key.startsWith('ciContexts/')) {
            return {
              etag: '"check-runs-etag"',
              contexts: cachedContexts,
              fetchedAt: new Date(Date.now() - 60_000).toISOString(),
            };
          }
          return null;
        },
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      const combinedStatusCall = fetchSpy.mock.calls.find(([input]) =>
        requestUrlOf(input).includes('/status?'),
      );
      expect(combinedStatusCall).toBeDefined();
      const rawHeaders = combinedStatusCall?.[1]?.headers;
      const ifNoneMatch =
        rawHeaders !== null &&
        typeof rawHeaders === 'object' &&
        'If-None-Match' in rawHeaders
          ? String(rawHeaders['If-None-Match'])
          : undefined;
      expect(ifNoneMatch).toBeUndefined();
    });

    it('stores combinedStatusEtag from 200 combined status response in the disk cache', async () => {
      mockFetchRoutes({
        slimPullRequest: () => buildSlimPullRequestResponse(),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: null }],
        }),
        combinedStatus: () =>
          new Response(
            JSON.stringify({
              statuses: [{ context: 'legacy', state: 'success' }],
            }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                etag: '"new-cs-etag-123"',
              },
            },
          ),
      });

      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      const ciContextsWrite =
        localStorageCacheRepository.setSingle.mock.calls.find(([key]) =>
          key.startsWith('ciContexts/'),
        );
      expect(ciContextsWrite?.[1]).toMatchObject({
        combinedStatusEtag: '"new-cs-etag-123"',
      });
    });
  });

  describe('findRelatedOpenPRs pull requests recorded in task comments', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const EMPTY_TIMELINE = {
      data: {
        repository: {
          issue: {
            timelineItems: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [],
            },
          },
        },
      },
    };
    const RECORDED_PR_URL =
      'https://github.com/example-owner/example-tasks/pull/12';
    const commentWithResult = (json: string): { body: string } => ({
      body: ['From: :robot: developer (model)', '```json', json, '```'].join(
        '\n',
      ),
    });

    const timelineWithComments = (comments: { body: string }[]) => ({
      data: {
        repository: {
          issue: {
            comments: { nodes: comments },
            timelineItems: EMPTY_TIMELINE.data.repository.issue.timelineItems,
          },
        },
      },
    });

    it('reads every page of the task comments before deciding which pull requests are recorded', async () => {
      const fetchSpy = mockFetchRoutes({
        timeline: (variables) =>
          variables.commentsAfter === null
            ? {
                data: {
                  repository: {
                    issue: {
                      comments: {
                        nodes: [],
                        pageInfo: {
                          endCursor: 'comments-page-2',
                          hasNextPage: true,
                        },
                      },
                      timelineItems:
                        EMPTY_TIMELINE.data.repository.issue.timelineItems,
                    },
                  },
                },
              }
            : {
                data: {
                  repository: {
                    issue: {
                      comments: {
                        nodes: [
                          commentWithResult(
                            `{"pullRequestUrl": "${RECORDED_PR_URL}"}`,
                          ),
                        ],
                        pageInfo: { endCursor: null, hasNextPage: false },
                      },
                      timelineItems:
                        EMPTY_TIMELINE.data.repository.issue.timelineItems,
                    },
                  },
                },
              },
        mergeability: () => ({
          data: {
            repository: {
              pullRequest: {
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
              },
            },
          },
        }),
        slimPullRequest: (variables) =>
          buildSlimPullRequestResponse({
            url: `https://github.com/${variables.owner}/${variables.repo}/pull/${variables.prNumber}`,
            state: 'OPEN',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11201',
        { bypassCache: true },
      );

      expect(result.map((pr) => pr.url)).toEqual([RECORDED_PR_URL]);
      expect(
        countCallsMatching(
          fetchSpy,
          (url, body) =>
            url === 'https://api.github.com/graphql' &&
            body.includes('timelineItems'),
        ),
      ).toBe(2);
    });

    it.each([
      {
        case: 'an open pull request recorded as pullRequestUrl in a task comment is related even though its body does not reference the task',
        comments: [
          commentWithResult(`{"pullRequestUrl": "${RECORDED_PR_URL}"}`),
        ],
        prState: 'OPEN',
        expectedUrls: [RECORDED_PR_URL],
      },
      {
        case: 'a recorded pull request that is no longer open is excluded',
        comments: [
          commentWithResult(`{"pullRequestUrl": "${RECORDED_PR_URL}"}`),
        ],
        prState: 'MERGED',
        expectedUrls: [],
      },
      {
        case: 'a null pullRequestUrl records nothing and fetches no pull request',
        comments: [commentWithResult('{"pullRequestUrl": null}')],
        prState: 'OPEN',
        expectedUrls: [],
      },
    ])('$case', async ({ comments, prState, expectedUrls }) => {
      const fetchSpy = mockFetchRoutes({
        timeline: () => timelineWithComments(comments),
        mergeability: () => ({
          data: {
            repository: {
              pullRequest: {
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
              },
            },
          },
        }),
        slimPullRequest: (variables) =>
          buildSlimPullRequestResponse({
            url: `https://github.com/${variables.owner}/${variables.repo}/pull/${variables.prNumber}`,
            state: prState,
          }),
        slimPullRequestBatch: (_variables) => ({
          data: {
            pullRequest0: {
              pullRequest: buildSlimPullRequestNode({
                url: RECORDED_PR_URL,
                state: prState,
              }),
            },
          },
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11200',
        { bypassCache: true },
      );

      expect(result.map((pr) => pr.url)).toEqual(expectedUrls);
      const hasRecordedPullRequestUrl = comments.some(({ body }) =>
        body.includes('"pullRequestUrl": "'),
      );
      expect(countSlimPullRequestBatchQueries(fetchSpy)).toBe(
        hasRecordedPullRequestUrl ? 1 : 0,
      );
      expect(countSlimPullRequestQueries(fetchSpy)).toBe(0);
    });
  });

  describe('getOpenPullRequest review thread paging', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fetches every review thread page and evaluates resolution over all pages', async () => {
      const fetchSpy = mockFetchRoutes({
        slimPullRequest: (variables) =>
          buildSlimPullRequestResponse({
            reviewThreads:
              variables.reviewThreadsAfter === null
                ? {
                    pageInfo: { endCursor: 'cursor-1', hasNextPage: true },
                    nodes: [{ isResolved: true }],
                  }
                : {
                    pageInfo: { endCursor: null, hasNextPage: false },
                    nodes: [{ isResolved: false }],
                  },
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.getOpenPullRequest(
        'https://github.com/HiromiShikata/test-repository/pull/31',
      );

      expect(result).not.toBeNull();
      expect(result?.isResolvedAllReviewComments).toBe(false);
      expect(
        countCallsMatching(
          fetchSpy,
          (url, body) =>
            url === 'https://api.github.com/graphql' &&
            body.includes('headRefOid'),
        ),
      ).toBe(2);
      const secondSlimCall = fetchSpy.mock.calls
        .map(([input, init]): GraphqlRequestBody | null =>
          requestUrlOf(input) === 'https://api.github.com/graphql'
            ? parseGraphqlRequestBody(init)
            : null,
        )
        .filter(
          (body): body is GraphqlRequestBody =>
            body !== null && body.query.includes('headRefOid'),
        )[1];
      expect(secondSlimCall?.variables.reviewThreadsAfter).toBe('cursor-1');
    });
  });

  describe('findRelatedOpenPRs mergeability resolution', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const buildPullRequestTimelineNode = (
      prNumber: number,
      mergeable: string,
    ) => ({
      __typename: 'CrossReferencedEvent',
      willCloseTarget: true,
      source: {
        __typename: 'PullRequest',
        url: `https://github.com/HiromiShikata/test-repository/pull/${prNumber}`,
        number: prNumber,
        state: 'OPEN',
        createdAt: '2024-01-01T00:00:00Z',
        isDraft: false,
        mergeable,
        headRefName: 'feature-branch',
        baseRefName: 'main',
        baseRef: { name: 'main' },
      },
    });

    const buildTimelineResponse = (mergeable: string) => ({
      data: {
        repository: {
          issue: {
            timelineItems: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [buildPullRequestTimelineNode(11148, mergeable)],
            },
          },
        },
      },
    });

    const buildMergeabilityResponse = (
      mergeable: string | null,
      mergeStateStatus: string | null,
    ) => ({
      data: {
        repository: {
          pullRequest: {
            mergeable,
            mergeStateStatus,
          },
        },
      },
    });

    const slimForPrNumber = (variables: { prNumber: number }) =>
      buildSlimPullRequestResponse({
        url: `https://github.com/HiromiShikata/test-repository/pull/${variables.prNumber}`,
      });

    it('resolves isConflicted true via a direct query when the timeline node reports mergeable UNKNOWN but the direct query reports CONFLICTING', async () => {
      const fetchSpy = mockFetchRoutes({
        timeline: () => buildTimelineResponse('UNKNOWN'),
        mergeability: () => buildMergeabilityResponse('CONFLICTING', 'DIRTY'),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(countMergeabilityQueries(fetchSpy)).toBe(1);
      expect(result).toHaveLength(1);
      expect(result[0].isConflicted).toBe(true);
      expect(result[0].mergeable).toBe('CONFLICTING');
    });

    it('resolves isConflicted true when the direct query returns mergeable UNKNOWN but mergeStateStatus DIRTY', async () => {
      mockFetchRoutes({
        timeline: () => buildTimelineResponse('UNKNOWN'),
        mergeability: () => buildMergeabilityResponse('UNKNOWN', 'DIRTY'),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(1);
      expect(result[0].isConflicted).toBe(true);
    });

    it('omits a closed linked pull request by default and returns it when includeClosedPullRequests is set', async () => {
      const closedPullRequestUrl =
        'https://github.com/HiromiShikata/test-repository/pull/11148';
      const closedTimeline = (): ReturnType<typeof buildTimelineResponse> => {
        const response = buildTimelineResponse('MERGEABLE');
        const node = response.data.repository.issue.timelineItems.nodes[0];
        return {
          ...response,
          data: {
            repository: {
              issue: {
                timelineItems: {
                  pageInfo: { endCursor: null, hasNextPage: false },
                  nodes: [
                    {
                      ...node,
                      source: { ...node.source, state: 'CLOSED' },
                    },
                  ],
                },
              },
            },
          },
        };
      };
      const issueUrl =
        'https://github.com/HiromiShikata/test-repository/issues/11194';

      mockFetchRoutes({
        timeline: closedTimeline,
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: closedPullRequestUrl,
            state: 'CLOSED',
          }),
      });
      const { repository } = createApiV3CheerioRestIssueRepository();
      const defaultResult = await repository.findRelatedOpenPRs(issueUrl, {
        bypassCache: true,
      });
      const closedIncludedResult = await repository.findRelatedOpenPRs(
        issueUrl,
        { bypassCache: true, includeClosedPullRequests: true },
      );

      expect(defaultResult).toEqual([]);
      expect(closedIncludedResult.map((pr) => pr.url)).toEqual([
        closedPullRequestUrl,
      ]);
    });

    it('does not return a merged linked pull request even when includeClosedPullRequests is set', async () => {
      const mergedPullRequestUrl =
        'https://github.com/HiromiShikata/test-repository/pull/11148';
      const mergedTimeline = (): ReturnType<typeof buildTimelineResponse> => {
        const response = buildTimelineResponse('MERGEABLE');
        const node = response.data.repository.issue.timelineItems.nodes[0];
        return {
          ...response,
          data: {
            repository: {
              issue: {
                timelineItems: {
                  pageInfo: { endCursor: null, hasNextPage: false },
                  nodes: [
                    {
                      ...node,
                      source: { ...node.source, state: 'MERGED' },
                    },
                  ],
                },
              },
            },
          },
        };
      };

      mockFetchRoutes({
        timeline: mergedTimeline,
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: mergedPullRequestUrl,
            state: 'MERGED',
          }),
      });
      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
        { bypassCache: true, includeClosedPullRequests: true },
      );

      expect(result).toEqual([]);
    });

    it('keeps isConflicted false when mergeability stays UNKNOWN after the bounded retries', async () => {
      const fetchSpy = mockFetchRoutes({
        timeline: () => buildTimelineResponse('UNKNOWN'),
        mergeability: () => buildMergeabilityResponse('UNKNOWN', 'UNKNOWN'),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(countMergeabilityQueries(fetchSpy)).toBe(3);
      expect(result).toHaveLength(1);
      expect(result[0].isConflicted).toBe(false);
    });

    it('does not issue a direct mergeability query when the timeline node already reports a definitive mergeable value', async () => {
      const fetchSpy = mockFetchRoutes({
        timeline: () => buildTimelineResponse('MERGEABLE'),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(countMergeabilityQueries(fetchSpy)).toBe(0);
      expect(result).toHaveLength(1);
      expect(result[0].isConflicted).toBe(false);
      expect(result[0].mergeable).toBe('MERGEABLE');
    });

    it('skips null timeline nodes and returns the remaining pull requests', async () => {
      mockFetchRoutes({
        timeline: () => ({
          data: {
            repository: {
              issue: {
                timelineItems: {
                  pageInfo: { endCursor: null, hasNextPage: false },
                  nodes: [
                    null,
                    buildPullRequestTimelineNode(11148, 'MERGEABLE'),
                    null,
                  ],
                },
              },
            },
          },
        }),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/test-repository/pull/11148',
      );
    });

    it('returns an empty list when the timeline items object is null', async () => {
      mockFetchRoutes({
        timeline: () => ({
          data: {
            repository: {
              issue: {
                timelineItems: null,
              },
            },
          },
        }),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toEqual([]);
    });

    it('logs a warning per null timeline node and returns an empty array when all nodes are null', async () => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              repository: {
                issue: {
                  timelineItems: {
                    pageInfo: { endCursor: null, hasNextPage: false },
                    nodes: [null, null],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toEqual([]);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(2);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'https://github.com/HiromiShikata/test-repository/issues/11194',
        ),
      );
    });

    const buildTwoPrTimelineResponse = () => ({
      data: {
        repository: {
          issue: {
            timelineItems: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [
                buildPullRequestTimelineNode(11148, 'UNKNOWN'),
                buildPullRequestTimelineNode(11149, 'MERGEABLE'),
              ],
            },
          },
        },
      },
    });

    it('excludes a PR whose mergeability resolution reports NOT_FOUND and still returns the healthy PR in the same batch', async () => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => undefined);
      mockFetchRoutes({
        timeline: () => buildTwoPrTimelineResponse(),
        mergeability: () => ({
          data: { repository: { pullRequest: null } },
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['repository', 'pullRequest'],
              message:
                'Could not resolve to a PullRequest with the number of 11148.',
            },
          ],
        }),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/test-repository/pull/11149',
      );
      expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
      expect(consoleInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'https://github.com/HiromiShikata/test-repository/pull/11148',
        ),
      );
    });

    it('skips a PR whose mergeability resolution fails with a generic error, logs one warning, and still returns the healthy PR in the same batch', async () => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      mockFetchRoutes({
        timeline: () => buildTwoPrTimelineResponse(),
        mergeability: () =>
          new Response('Internal Server Error', { status: 500 }),
        slimPullRequest: slimForPrNumber,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/test-repository/pull/11149',
      );
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'https://github.com/HiromiShikata/test-repository/pull/11148',
        ),
      );
    });
  });

  describe('findRelatedOpenPRs two-stage split', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const buildSlimTimelineResponse = () => ({
      data: {
        repository: {
          issue: {
            timelineItems: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [
                {
                  __typename: 'CrossReferencedEvent',
                  willCloseTarget: true,
                  source: {
                    __typename: 'PullRequest',
                    url: 'https://github.com/HiromiShikata/test-repository/pull/11148',
                    number: 11148,
                    state: 'OPEN',
                    createdAt: '2024-01-01T00:00:00Z',
                    isDraft: false,
                    mergeable: 'MERGEABLE',
                    headRefName: 'feature-branch',
                    baseRefName: 'main',
                    baseRef: { name: 'main' },
                  },
                },
              ],
            },
          },
        },
      },
    });

    it('produces the same evaluation inputs from the two-stage flow and sends no nested rules connections in any GraphQL query', async () => {
      const fetchSpy = mockFetchRoutes({
        timeline: () => buildSlimTimelineResponse(),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/test-repository/pull/11148',
            reviewThreads: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [{ isResolved: true }],
            },
          }),
        branchRules: () => [
          {
            type: 'required_status_checks',
            parameters: { required_status_checks: [{ context: 'ci' }] },
          },
        ],
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        url: 'https://github.com/HiromiShikata/test-repository/pull/11148',
        branchName: 'feature-branch',
        createdAt: new Date('2024-01-01T00:00:00Z'),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isCiFailing: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        reviewDecision: null,
        ciStatusAvailability: 'AVAILABLE',
      });
      expect(
        countCallsMatching(
          fetchSpy,
          (url, body) =>
            url === 'https://api.github.com/graphql' &&
            (body.includes('branchProtectionRules') ||
              body.includes('rulesets') ||
              body.includes('statusCheckRollup')),
        ),
      ).toBe(0);
    });

    it('excludes a PR that is no longer open at the second stage', async () => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => undefined);
      mockFetchRoutes({
        timeline: () => buildSlimTimelineResponse(),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({ state: 'MERGED' }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(0);
      expect(consoleInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'https://github.com/HiromiShikata/test-repository/pull/11148',
        ),
      );
    });

    it('skips a PR whose second-stage status fetch fails and logs one warning', async () => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      mockFetchRoutes({
        timeline: () => buildSlimTimelineResponse(),
        slimPullRequest: () =>
          new Response('Internal Server Error', { status: 500 }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(0);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'https://github.com/HiromiShikata/test-repository/pull/11148',
        ),
      );
    });

    it('reports isCiStateSuccess true when an older check-run record with the same name has failure but the newer record has success', async () => {
      mockFetchRoutes({
        timeline: () => buildSlimTimelineResponse(),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/test-repository/pull/11148',
            reviewThreads: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [],
            },
          }),
        branchRules: () => [],
        checkRuns: () => ({
          total_count: 2,
          check_runs: [
            { id: 100, name: 'ci', conclusion: 'failure' },
            { id: 200, name: 'ci', conclusion: 'success' },
          ],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/11194',
      );

      expect(result).toHaveLength(1);
      expect(result[0].isCiStateSuccess).toBe(true);
      expect(result[0].isPassedAllCiJob).toBe(true);
    });
  });

  describe('findRelatedOpenPRs cross-repo PR', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('queries the PR repository owner and name when the PR is in a different repository than the issue', async () => {
      const capturedBatchVariables: Array<Record<string, unknown>> = [];
      const timeline = () => ({
        data: {
          repository: {
            issue: {
              timelineItems: {
                pageInfo: { endCursor: null, hasNextPage: false },
                nodes: [
                  {
                    __typename: 'CrossReferencedEvent',
                    willCloseTarget: true,
                    source: {
                      __typename: 'PullRequest',
                      url: 'https://github.com/HiromiShikata/test-secretary-repo/pull/2751',
                      number: 2751,
                      state: 'OPEN',
                      createdAt: '2024-01-01T00:00:00Z',
                      isDraft: false,
                      mergeable: 'MERGEABLE',
                      headRefName: 'close-ufw-port-9981-i30106',
                      baseRefName: 'main',
                      baseRef: { name: 'main' },
                    },
                  },
                ],
              },
            },
          },
        },
      });

      mockFetchRoutes({
        timeline,
        slimPullRequestBatch: (variables) => {
          capturedBatchVariables.push(variables);
          return {
            data: {
              pullRequest0: {
                pullRequest: buildSlimPullRequestNode({
                  url: 'https://github.com/HiromiShikata/test-secretary-repo/pull/2751',
                }),
              },
            },
          };
        },
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/acme-corporait-operation/issues/30106',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/test-secretary-repo/pull/2751',
      );
      expect(capturedBatchVariables).toHaveLength(1);
      expect(capturedBatchVariables[0].owner0).toBe('HiromiShikata');
      expect(capturedBatchVariables[0].repo0).toBe('test-secretary-repo');
      expect(capturedBatchVariables[0].prNumber0).toBe(2751);
    });
  });

  describe('findRelatedOpenPRs', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const buildTimelineResponse = (nodes: unknown[]) => ({
      data: {
        repository: {
          issue: {
            timelineItems: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes,
            },
          },
        },
      },
    });

    const buildCrossReferencedEventNode = (overrides: {
      willCloseTarget: boolean;
      prUrl: string;
      prState: string;
      prBody?: string | null;
      headRefName?: string;
      baseRefName?: string;
    }) => ({
      __typename: 'CrossReferencedEvent',
      willCloseTarget: overrides.willCloseTarget,
      source: {
        __typename: 'PullRequest',
        url: overrides.prUrl,
        number: 427,
        body: overrides.prBody ?? null,
        state: overrides.prState,
        createdAt: '2024-01-01T00:00:00Z',
        isDraft: false,
        mergeable: 'MERGEABLE',
        headRefName: overrides.headRefName ?? 'feature-branch',
        baseRefName: overrides.baseRefName ?? 'main',
        baseRepository: {
          branchProtectionRules: { nodes: [] },
          defaultBranchRef: { name: 'main' },
          rulesets: { nodes: [] },
        },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  contexts: { nodes: [] },
                },
              },
            },
          ],
        },
        reviewThreads: { nodes: [] },
        baseRef: { name: 'main' },
      },
    });

    it('returns an empty array when no cross-referenced events exist', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify(buildTimelineResponse([])), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toEqual([]);
    });

    it('returns the PR when willCloseTarget is true (same-repo PR, standard behavior)', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: true,
              prUrl:
                'https://github.com/HiromiShikata/test-secretary-repo/pull/100',
              prState: 'OPEN',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/test-secretary-repo/pull/100',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/test-secretary-repo/pull/100',
      );
    });

    it('returns a cross-repo PR when willCloseTarget is true', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: true,
              prUrl: 'https://github.com/other-owner/other-repo/pull/9',
              prState: 'OPEN',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/other-owner/other-repo/pull/9',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/owner/repo/issues/5',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/other-owner/other-repo/pull/9',
      );
    });

    it('returns a same-repo PR whose body has the shorthand closing keyword when willCloseTarget is false', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl: 'https://github.com/owner/repo/pull/100',
              prState: 'OPEN',
              prBody: 'Fixes #5',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/owner/repo/pull/100',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/owner/repo/issues/5',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe('https://github.com/owner/repo/pull/100');
    });

    it('excludes the PR when willCloseTarget is false and the PR body has no closing keyword', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl:
                'https://github.com/HiromiShikata/repositories-management/pull/427',
              prState: 'OPEN',
              prBody: 'This PR fixes something unrelated.',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/repositories-management/pull/427',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(0);
    });

    it('includes the cross-repo PR when willCloseTarget is false but the PR body contains "Closes {issueUrl}"', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl:
                'https://github.com/HiromiShikata/repositories-management/pull/427',
              prState: 'OPEN',
              prBody:
                'Closes https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/repositories-management/pull/427',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/repositories-management/pull/427',
      );
    });

    it('includes the cross-repo PR when willCloseTarget is false but the PR body contains "Fixes {issueUrl}" (case-insensitive)', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl:
                'https://github.com/HiromiShikata/repositories-management/pull/427',
              prState: 'OPEN',
              prBody:
                'FIXES https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/repositories-management/pull/427',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/repositories-management/pull/427',
      );
    });

    it('includes the cross-repo PR when willCloseTarget is false but the PR body contains "Resolves {issueUrl}"', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl:
                'https://github.com/HiromiShikata/repositories-management/pull/427',
              prState: 'OPEN',
              prBody:
                'Resolves https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/repositories-management/pull/427',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/repositories-management/pull/427',
      );
    });

    it('excludes the PR when willCloseTarget is false and its closing keyword names a different issue', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl:
                'https://github.com/HiromiShikata/repositories-management/pull/427',
              prState: 'OPEN',
              prBody:
                'Closes https://github.com/HiromiShikata/test-secretary-repo/issues/9999',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/repositories-management/pull/427',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(0);
    });

    it('excludes the PR when willCloseTarget is false and the issue is only named in a bullet-list URL', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl: 'https://github.com/owner/repo/pull/100',
              prState: 'OPEN',
              prBody: '- https://github.com/owner/repo/issues/5',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/owner/repo/pull/100',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/owner/repo/issues/5',
      );

      expect(result).toHaveLength(0);
    });

    it('excludes the PR when willCloseTarget is false and the body only quotes an issue comment of the issue', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl: 'https://github.com/owner/repo/pull/100',
              prState: 'OPEN',
              prBody:
                'Discussed in https://github.com/owner/repo/issues/5#issuecomment-1234567',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/owner/repo/pull/100',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/owner/repo/issues/5',
      );

      expect(result).toHaveLength(0);
    });

    it('includes the same-repo PR whose Ref line names the issue when willCloseTarget is false', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl: 'https://github.com/owner/repo/pull/100',
              prState: 'OPEN',
              prBody: 'Summary\nRef https://github.com/owner/repo/issues/5',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/owner/repo/pull/100',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/owner/repo/issues/5',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe('https://github.com/owner/repo/pull/100');
    });

    it('excludes the cross-repo PR when it is not in OPEN state even if the body contains a closing keyword', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            buildTimelineResponse([
              buildCrossReferencedEventNode({
                willCloseTarget: false,
                prUrl:
                  'https://github.com/HiromiShikata/repositories-management/pull/427',
                prState: 'MERGED',
                prBody:
                  'Closes https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
              }),
            ]),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toEqual([]);
    });

    it('includes the cross-repo PR when willCloseTarget is false but the PR body contains "closes" followed by the issue URL with a trailing slash', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: false,
              prUrl:
                'https://github.com/HiromiShikata/repositories-management/pull/427',
              prState: 'OPEN',
              prBody:
                'closes https://github.com/HiromiShikata/test-secretary-repo/issues/2380/',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/repositories-management/pull/427',
          }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/repositories-management/pull/427',
      );
    });

    it('includes the PR when commits/{sha}/check-runs returns 404 and check-suites fallback succeeds', async () => {
      mockFetchRoutes({
        timeline: () =>
          buildTimelineResponse([
            buildCrossReferencedEventNode({
              willCloseTarget: true,
              prUrl:
                'https://github.com/HiromiShikata/test-secretary-repo/pull/100',
              prState: 'OPEN',
            }),
          ]),
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: 'https://github.com/HiromiShikata/test-secretary-repo/pull/100',
            headRefOid: 'sha-fork-commit',
          }),
        checkRuns: (url) => {
          if (url.includes('/commits/sha-fork-commit/check-runs')) {
            return new Response(JSON.stringify({ message: 'Not Found' }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return {
            total_count: 1,
            check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
          };
        },
        checkSuites: () => ({
          total_count: 1,
          check_suites: [{ id: 55 }],
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/2380',
      );

      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(
        'https://github.com/HiromiShikata/test-secretary-repo/pull/100',
      );
      expect(result[0].isPassedAllCiJob).toBe(true);
    });

    it('returns an empty array when the GraphQL response reports the issue does not exist', async () => {
      const consoleInfoSpy = jest
        .spyOn(console, 'info')
        .mockImplementation(() => undefined);
      mockFetchRoutes({
        timeline: () => ({
          data: {
            repository: {
              issue: null,
            },
          },
        }),
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-repository/issues/99999',
      );

      expect(result).toEqual([]);
      expect(consoleInfoSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'https://github.com/HiromiShikata/test-repository/issues/99999',
        ),
      );
    });
  });

  describe('findRelatedOpenPRs TTL cache', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const buildEmptyTimelineResponse = () => ({
      data: {
        repository: {
          issue: {
            timelineItems: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [],
            },
          },
        },
      },
    });

    it('returns cached result and issues no additional GraphQL query on second call within TTL', async () => {
      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const t = new Date('2026-01-01T00:00:00.000Z');
      dateRepository.now.mockResolvedValue(t);

      const timelineFn = jest.fn(() => buildEmptyTimelineResponse());
      mockFetchRoutes({ timeline: timelineFn });

      const cachedEntry = { fetchedAtMs: t.getTime(), prs: [] };
      localStorageCacheRepository.getSingle
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(cachedEntry);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const issueUrl =
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100';
      await repository.findRelatedOpenPRs(issueUrl);
      const result = await repository.findRelatedOpenPRs(issueUrl);

      expect(timelineFn).toHaveBeenCalledTimes(1);
      expect(result).toEqual([]);
    });

    it('issues a new GraphQL query after the TTL has elapsed', async () => {
      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const t0 = new Date('2026-01-01T00:00:00.000Z');
      const tExpired = new Date(t0.getTime() + RELATED_OPEN_PRS_CACHE_TTL_MS);
      dateRepository.now
        .mockResolvedValueOnce(t0)
        .mockResolvedValueOnce(tExpired);

      const timelineFn = jest.fn(() => buildEmptyTimelineResponse());
      mockFetchRoutes({ timeline: timelineFn });

      const staleEntry = { fetchedAtMs: t0.getTime(), prs: [] };
      localStorageCacheRepository.getSingle
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(staleEntry);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const issueUrl =
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100';
      await repository.findRelatedOpenPRs(issueUrl);
      await repository.findRelatedOpenPRs(issueUrl);

      expect(timelineFn).toHaveBeenCalledTimes(2);
    });

    it('does not share cache between different issue URLs', async () => {
      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      dateRepository.now.mockResolvedValue(
        new Date('2026-01-01T00:00:00.000Z'),
      );

      const timelineFn = jest.fn(() => buildEmptyTimelineResponse());
      mockFetchRoutes({ timeline: timelineFn });

      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100',
      );
      await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/200',
      );

      expect(timelineFn).toHaveBeenCalledTimes(2);
    });

    it('uses the correct cache key per issue and writes to localStorageCacheRepository', async () => {
      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const t = new Date('2026-01-01T00:00:00.000Z');
      dateRepository.now.mockResolvedValue(t);

      mockFetchRoutes({
        timeline: jest.fn(() => buildEmptyTimelineResponse()),
      });

      localStorageCacheRepository.getSingle.mockResolvedValue(null);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100',
      );

      expect(localStorageCacheRepository.getSingle).toHaveBeenCalledWith(
        'related-open-prs/HiromiShikata/test-secretary-repo/100',
      );
      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        'related-open-prs/HiromiShikata/test-secretary-repo/100',
        expect.objectContaining({ fetchedAtMs: t.getTime(), prs: [] }),
      );
    });

    it('deserializes Date from cached ISO string when returning a cache hit', async () => {
      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const t = new Date('2026-01-01T00:00:00.000Z');
      dateRepository.now.mockResolvedValue(t);

      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const prCreatedAt = '2025-06-01T12:00:00.000Z';
      const cachedEntry = {
        fetchedAtMs: t.getTime(),
        prs: [
          {
            url: 'https://github.com/HiromiShikata/test-secretary-repo/pull/50',
            branchName: 'feature/x',
            createdAt: prCreatedAt,
            isDraft: false,
            isConflicted: false,
            mergeable: 'MERGEABLE',
            isPassedAllCiJob: true,
            isCiStateSuccess: true,
            isResolvedAllReviewComments: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
            ciStatusAvailability: 'AVAILABLE',
          },
        ],
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedEntry);

      const result = await repository.findRelatedOpenPRs(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100',
      );

      expect(result).toHaveLength(1);
      expect(result[0].createdAt).toBeInstanceOf(Date);
      expect(result[0].createdAt.toISOString()).toBe(prCreatedAt);
    });

    it('performs a live fetch and returns the live value when { bypassCache: true } is passed even though the cache is fresh', async () => {
      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const t = new Date('2026-01-01T00:00:00.000Z');
      dateRepository.now.mockResolvedValue(t);

      const prUrl =
        'https://github.com/HiromiShikata/test-secretary-repo/pull/100';
      const cachedEntry = {
        fetchedAtMs: t.getTime(),
        prs: [
          {
            url: prUrl,
            branchName: 'feature/x',
            createdAt: '2025-06-01T12:00:00.000Z',
            isDraft: false,
            isConflicted: false,
            mergeable: 'MERGEABLE',
            isPassedAllCiJob: false,
            isCiStateSuccess: false,
            isResolvedAllReviewComments: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
          },
        ],
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedEntry);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      const timelineFn = jest.fn(() => ({
        data: {
          repository: {
            issue: {
              timelineItems: {
                pageInfo: { endCursor: null, hasNextPage: false },
                nodes: [
                  {
                    __typename: 'CrossReferencedEvent',
                    willCloseTarget: true,
                    source: {
                      __typename: 'PullRequest',
                      url: prUrl,
                      number: 100,
                      body: null,
                      state: 'OPEN',
                      createdAt: '2025-06-01T12:00:00Z',
                      isDraft: false,
                      mergeable: 'MERGEABLE',
                      headRefName: 'feature-branch',
                      baseRefName: 'main',
                    },
                  },
                ],
              },
            },
          },
        },
      }));
      mockFetchRoutes({
        timeline: timelineFn,
        slimPullRequest: () =>
          buildSlimPullRequestResponse({
            url: prUrl,
            headRefOid: 'sha-bypass-live-fetch',
          }),
        checkRuns: () => ({
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        }),
      });

      const issueUrl =
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100';
      const result = await repository.findRelatedOpenPRs(issueUrl, {
        bypassCache: true,
      });

      expect(timelineFn).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(1);
      expect(result[0].url).toBe(prUrl);
      expect(result[0].isPassedAllCiJob).toBe(true);
    });

    it('returns the cached value and issues no additional GraphQL query when bypassCache is omitted or false, under a fresh cache', async () => {
      const { repository, localStorageCacheRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const t = new Date('2026-01-01T00:00:00.000Z');
      dateRepository.now.mockResolvedValue(t);

      const prUrl =
        'https://github.com/HiromiShikata/test-secretary-repo/pull/100';
      const cachedEntry = {
        fetchedAtMs: t.getTime(),
        prs: [
          {
            url: prUrl,
            branchName: 'feature/x',
            createdAt: '2025-06-01T12:00:00.000Z',
            isDraft: false,
            isConflicted: false,
            mergeable: 'MERGEABLE',
            isPassedAllCiJob: false,
            isCiStateSuccess: false,
            isResolvedAllReviewComments: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
            ciStatusAvailability: 'AVAILABLE',
          },
        ],
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedEntry);

      const timelineFn = jest.fn(() => buildEmptyTimelineResponse());
      mockFetchRoutes({ timeline: timelineFn });

      const issueUrl =
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100';

      const resultWithNoOptions = await repository.findRelatedOpenPRs(issueUrl);
      const resultWithExplicitFalse = await repository.findRelatedOpenPRs(
        issueUrl,
        { bypassCache: false },
      );

      expect(timelineFn).not.toHaveBeenCalled();
      expect(resultWithNoOptions).toHaveLength(1);
      expect(resultWithNoOptions[0].url).toBe(prUrl);
      expect(resultWithNoOptions[0].isPassedAllCiJob).toBe(false);
      expect(resultWithExplicitFalse).toHaveLength(1);
      expect(resultWithExplicitFalse[0].url).toBe(prUrl);
      expect(resultWithExplicitFalse[0].isPassedAllCiJob).toBe(false);
    });
  });

  describe('findRelatedOpenPRs CI status pinning', () => {
    const ISSUE_URL =
      'https://github.com/HiromiShikata/test-repository/issues/100';
    const PR_URL = 'https://github.com/HiromiShikata/test-repository/pull/31';

    beforeEach(() => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest.spyOn(console, 'info').mockImplementation(() => {});
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const buildTimelineResponse = (mergeable: string) => ({
      data: {
        repository: {
          issue: {
            timelineItems: {
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [
                {
                  __typename: 'CrossReferencedEvent',
                  willCloseTarget: true,
                  source: {
                    __typename: 'PullRequest',
                    url: PR_URL,
                    number: 31,
                    body: null,
                    state: 'OPEN',
                    createdAt: '2024-01-01T00:00:00Z',
                    isDraft: false,
                    mergeable,
                    headRefName: 'feature-branch',
                    baseRefName: 'main',
                    baseRef: { name: 'main' },
                  },
                },
              ],
            },
          },
        },
      },
    });

    const passingCheckRuns = () => ({
      total_count: 1,
      check_runs: [{ id: 1, name: 'unit-test', conclusion: 'success' }],
    });

    const forbiddenCheckRuns = () =>
      new Response(
        JSON.stringify({ message: 'Resource not accessible by integration' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      );

    const failedBranchRules = () =>
      new Response(JSON.stringify({ message: 'Server Error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });

    const requiredUnitTestRules = () => [
      {
        type: 'required_status_checks',
        parameters: { required_status_checks: [{ context: 'unit-test' }] },
      },
    ];

    it.each([
      {
        name: 'a passing check run and no required checks',
        routes: { checkRuns: passingCheckRuns },
        expected: {
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          missingRequiredCheckNames: [],
        },
      },
      {
        name: 'a failing check run',
        routes: {
          checkRuns: () => ({
            total_count: 1,
            check_runs: [{ id: 1, name: 'unit-test', conclusion: 'failure' }],
          }),
        },
        expected: {
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          missingRequiredCheckNames: [],
        },
      },
      {
        name: 'a required check that has not reported',
        routes: {
          branchRules: requiredUnitTestRules,
          checkRuns: () => ({ total_count: 0, check_runs: [] }),
        },
        expected: {
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          missingRequiredCheckNames: ['unit-test'],
        },
      },
      {
        name: 'a passing check run that satisfies the required check',
        routes: {
          branchRules: requiredUnitTestRules,
          checkRuns: passingCheckRuns,
        },
        expected: {
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          missingRequiredCheckNames: [],
        },
      },
    ])(
      'returns an open related pull request with CI fields computed from $name',
      async ({ routes, expected }) => {
        mockFetchRoutes({
          timeline: () => buildTimelineResponse('MERGEABLE'),
          slimPullRequest: () => buildSlimPullRequestResponse({ url: PR_URL }),
          ...routes,
        });

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.findRelatedOpenPRs(ISSUE_URL);

        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ url: PR_URL, ...expected });
      },
    );

    it.each([
      {
        name: 'the mergeability GraphQL resolution throws',
        routes: {
          timeline: () => buildTimelineResponse('UNKNOWN'),
          mergeability: () => ({ data: null, errors: [{ message: 'boom' }] }),
        },
      },
      {
        name: 'the slim pull request fetch throws',
        routes: {
          slimPullRequest: () => new Response('boom', { status: 500 }),
        },
      },
      {
        name: 'the slim pull request state is not OPEN',
        routes: {
          slimPullRequest: () =>
            buildSlimPullRequestResponse({ url: PR_URL, state: 'CLOSED' }),
        },
      },
    ])('excludes the related pull request when $name', async ({ routes }) => {
      mockFetchRoutes({
        timeline: () => buildTimelineResponse('MERGEABLE'),
        slimPullRequest: () => buildSlimPullRequestResponse({ url: PR_URL }),
        ...routes,
      });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.findRelatedOpenPRs(ISSUE_URL);

      expect(result).toEqual([]);
    });

    it.each([
      {
        name: 'the check runs request is forbidden',
        routes: { checkRuns: forbiddenCheckRuns },
      },
      {
        name: 'the required check names request fails',
        routes: { branchRules: failedBranchRules },
      },
    ])(
      'excludes the related pull request when $name and no options are given',
      async ({ routes }) => {
        mockFetchRoutes({
          timeline: () => buildTimelineResponse('MERGEABLE'),
          slimPullRequest: () => buildSlimPullRequestResponse({ url: PR_URL }),
          ...routes,
        });

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = await repository.findRelatedOpenPRs(ISSUE_URL);

        expect(result).toEqual([]);
      },
    );
  });

  describe('getOpenPullRequestCiStatus', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const prUrl = 'https://github.com/HiromiShikata/test-repository/pull/42';

    const jsonResponse = (body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const openPullRequestBody = (mergeable: boolean | null): unknown => ({
      html_url: prUrl,
      state: 'open',
      draft: false,
      mergeable,
      created_at: '2024-01-01T00:00:00Z',
      head: { ref: 'feature/x', sha: 'sha-1' },
      base: { ref: 'main' },
    });

    const requestedUrl = (input: RequestInfo | URL): string => {
      if (typeof input === 'string') {
        return input;
      }
      if (input instanceof URL) {
        return input.href;
      }
      return input.url;
    };

    const mockGitHubRest = (pullRequestBodies: unknown[]): string[] => {
      const requestedUrls: string[] = [];
      let pullRequestReadCount = 0;
      jest
        .spyOn(global, 'fetch')
        .mockImplementation((input: RequestInfo | URL): Promise<Response> => {
          const url = requestedUrl(input);
          requestedUrls.push(url);
          if (url.includes('/pulls/42')) {
            const index = Math.min(
              pullRequestReadCount,
              pullRequestBodies.length - 1,
            );
            pullRequestReadCount += 1;
            return Promise.resolve(jsonResponse(pullRequestBodies[index]));
          }
          if (url.includes('/rules/branches/')) {
            return Promise.resolve(jsonResponse([]));
          }
          if (url.includes('/branches/')) {
            return Promise.resolve(jsonResponse({}));
          }
          if (url.includes('/check-runs')) {
            return Promise.resolve(
              jsonResponse({
                total_count: 1,
                check_runs: [{ name: 'test', conclusion: 'success', id: 1 }],
              }),
            );
          }
          if (url.includes('/status')) {
            return Promise.resolve(jsonResponse({ statuses: [] }));
          }
          return Promise.reject(new Error(`unexpected request: ${url}`));
        });
      return requestedUrls;
    };

    it('resolves every status field over REST without issuing a GraphQL request', async () => {
      const requestedUrls = mockGitHubRest([openPullRequestBody(true)]);

      const { repository } = createApiV3CheerioRestIssueRepository();
      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status).toEqual({
        url: prUrl,
        branchName: 'feature/x',
        createdAt: '2024-01-01T00:00:00Z',
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      });
      expect(
        requestedUrls.filter((url) => url.includes('/graphql')),
      ).toHaveLength(0);
      expect(requestedUrls).toContain(
        'https://api.github.com/repos/HiromiShikata/test-repository/pulls/42',
      );
    });

    it('reports a conflicting pull request as conflicted', async () => {
      mockGitHubRest([openPullRequestBody(false)]);

      const { repository } = createApiV3CheerioRestIssueRepository();
      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.isConflicted).toBe(true);
      expect(status?.mergeable).toBe('CONFLICTING');
    });

    it('re-reads while GitHub is still computing mergeability and returns the settled value', async () => {
      const requestedUrls = mockGitHubRest([
        openPullRequestBody(null),
        openPullRequestBody(true),
      ]);

      const { repository, sleep } = createApiV3CheerioRestIssueRepository();
      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.mergeable).toBe('MERGEABLE');
      expect(sleep).toHaveBeenCalledTimes(1);
      const pullRequestReads = requestedUrls.filter((url) =>
        url.endsWith('/pulls/42'),
      );
      expect(pullRequestReads).toHaveLength(2);
    });

    it('reports unknown mergeability rather than looping when GitHub never settles it', async () => {
      const requestedUrls = mockGitHubRest([openPullRequestBody(null)]);

      const { repository } = createApiV3CheerioRestIssueRepository();
      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.mergeable).toBe('UNKNOWN');
      expect(status?.isConflicted).toBe(false);
      const pullRequestReads = requestedUrls.filter((url) =>
        url.endsWith('/pulls/42'),
      );
      expect(pullRequestReads).toHaveLength(3);
    });

    it('returns null for a pull request that is no longer open', async () => {
      mockGitHubRest([
        {
          html_url: prUrl,
          state: 'closed',
          draft: false,
          mergeable: null,
          created_at: '2024-01-01T00:00:00Z',
          head: { ref: 'feature/x', sha: 'sha-1' },
          base: { ref: 'main' },
        },
      ]);

      const { repository } = createApiV3CheerioRestIssueRepository();

      expect(await repository.getOpenPullRequestCiStatus(prUrl)).toBeNull();
    });

    it('returns null for a url that is not a pull request', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch');

      const { repository } = createApiV3CheerioRestIssueRepository();

      expect(
        await repository.getOpenPullRequestCiStatus(
          'https://github.com/HiromiShikata/test-repository/issues/42',
        ),
      ).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('falls back to check-suites when commits/{sha}/check-runs returns 404', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest
        .spyOn(global, 'fetch')
        .mockImplementation((input: RequestInfo | URL): Promise<Response> => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url.includes('/pulls/42')) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  html_url: prUrl,
                  state: 'open',
                  draft: false,
                  mergeable: true,
                  created_at: '2024-01-01T00:00:00Z',
                  head: { ref: 'feature/x', sha: 'sha-1' },
                  base: { ref: 'main' },
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
          if (url.includes('/rules/branches/')) {
            return Promise.resolve(
              new Response(JSON.stringify([]), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          if (/\/branches\/[^/?]+$/.test(url)) {
            return Promise.resolve(
              new Response(JSON.stringify({}), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          if (url.includes('/commits/sha-1/check-runs')) {
            return Promise.resolve(
              new Response(JSON.stringify({ message: 'Not Found' }), {
                status: 404,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          if (url.includes('/commits/sha-1/check-suites')) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  total_count: 1,
                  check_suites: [{ id: 99 }],
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
          if (url.includes('/check-suites/99/check-runs')) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  total_count: 1,
                  check_runs: [
                    { id: 1, name: 'unit-test', conclusion: 'success' },
                  ],
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
          return Promise.reject(new Error(`unexpected request: ${url}`));
        });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status).not.toBeNull();
      expect(status?.isPassedAllCiJob).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('logs a warning and treats as no check runs when both commits/{sha}/check-runs and commits/{sha}/check-suites return 404', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest
        .spyOn(global, 'fetch')
        .mockImplementation((input: RequestInfo | URL): Promise<Response> => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url.includes('/pulls/42')) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  html_url: prUrl,
                  state: 'open',
                  draft: false,
                  mergeable: true,
                  created_at: '2024-01-01T00:00:00Z',
                  head: { ref: 'feature/x', sha: 'sha-1' },
                  base: { ref: 'main' },
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
          if (url.includes('/rules/branches/')) {
            return Promise.resolve(
              new Response(JSON.stringify([]), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          if (/\/branches\/[^/?]+$/.test(url)) {
            return Promise.resolve(
              new Response(JSON.stringify({}), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          if (url.includes('/check-runs') || url.includes('/check-suites')) {
            return Promise.resolve(
              new Response(JSON.stringify({ message: 'Not Found' }), {
                status: 404,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          return Promise.reject(new Error(`unexpected request: ${url}`));
        });

      const { repository } = createApiV3CheerioRestIssueRepository();
      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status).not.toBeNull();
      expect(status?.isCiStateSuccess).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('check-suites returned 404'),
      );
    });

    const buildCheckSuitesFallbackFetchMock = (
      failingEndpoint: 'checkSuites' | 'suiteCheckRuns',
      failingResponse: Response,
    ): void => {
      jest
        .spyOn(global, 'fetch')
        .mockImplementation((input: RequestInfo | URL): Promise<Response> => {
          const url = requestedUrl(input);
          if (url.includes('/pulls/42')) {
            return Promise.resolve(jsonResponse(openPullRequestBody(true)));
          }
          if (url.includes('/rules/branches/')) {
            return Promise.resolve(jsonResponse([]));
          }
          if (/\/branches\/[^/?]+$/.test(url)) {
            return Promise.resolve(jsonResponse({}));
          }
          if (url.includes('/commits/sha-1/check-runs')) {
            return Promise.resolve(
              new Response(JSON.stringify({ message: 'Not Found' }), {
                status: 404,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          if (url.includes('/commits/sha-1/check-suites')) {
            return failingEndpoint === 'checkSuites'
              ? Promise.resolve(failingResponse)
              : Promise.resolve(
                  jsonResponse({ total_count: 1, check_suites: [{ id: 99 }] }),
                );
          }
          if (url.includes('/check-suites/99/check-runs')) {
            return Promise.resolve(failingResponse);
          }
          return Promise.reject(new Error(`unexpected request: ${url}`));
        });
    };

    const checkSuitesFallbackFetchFailureCases: {
      name: string;
      failingEndpoint: 'checkSuites' | 'suiteCheckRuns';
      failingResponse: Response;
      expectedMessagePattern: RegExp;
      expectRateLimitError: boolean;
    }[] = [
      {
        name: 'commits/{sha}/check-suites fails with a rate-limited status',
        failingEndpoint: 'checkSuites',
        failingResponse: new Response(
          JSON.stringify({ message: 'API rate limit exceeded' }),
          {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
            },
          },
        ),
        expectedMessagePattern: /Failed to fetch check suites/,
        expectRateLimitError: true,
      },
      {
        name: 'commits/{sha}/check-suites fails with a non-rate-limited, non-404 status',
        failingEndpoint: 'checkSuites',
        failingResponse: new Response(
          JSON.stringify({ message: 'Server Error' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        ),
        expectedMessagePattern: /Failed to fetch check suites/,
        expectRateLimitError: false,
      },
      {
        name: 'check-suites/{id}/check-runs fails with a rate-limited status',
        failingEndpoint: 'suiteCheckRuns',
        failingResponse: new Response(
          JSON.stringify({ message: 'API rate limit exceeded' }),
          {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
            },
          },
        ),
        expectedMessagePattern: /Failed to fetch check runs for suite 99/,
        expectRateLimitError: true,
      },
      {
        name: 'check-suites/{id}/check-runs fails with a non-rate-limited status',
        failingEndpoint: 'suiteCheckRuns',
        failingResponse: new Response(
          JSON.stringify({ message: 'Server Error' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        ),
        expectedMessagePattern: /Failed to fetch check runs for suite 99/,
        expectRateLimitError: false,
      },
    ];

    it.each(checkSuitesFallbackFetchFailureCases)(
      'classifies the check-suites fallback error correctly when $name',
      async (testCase) => {
        buildCheckSuitesFallbackFetchMock(
          testCase.failingEndpoint,
          testCase.failingResponse,
        );

        const { repository } = createApiV3CheerioRestIssueRepository();
        const result = repository.getOpenPullRequestCiStatus(prUrl);

        if (testCase.expectRateLimitError) {
          await expect(result).rejects.toThrow(GitHubRateLimitError);
        } else {
          await expect(result).rejects.toThrow(testCase.expectedMessagePattern);
          await expect(result).rejects.not.toBeInstanceOf(GitHubRateLimitError);
        }
      },
    );
  });

  describe('updateStoryOptionColor', () => {
    it('preserves all other option ids and colors and changes only the target option color', async () => {
      const storyProject: Project & {
        story: NonNullable<Project['story']>;
      } = {
        ...buildTestProject('PVT_test'),
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [
            { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
            { id: 'opt_b', name: 'Beta', color: 'GREEN', description: '' },
            { id: 'opt_c', name: 'Gamma', color: 'YELLOW', description: '' },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };

      let capturedBody: unknown;
      jest
        .spyOn(global, 'fetch')
        .mockImplementationOnce(async (input): Promise<Response> => {
          const req = input instanceof Request ? input : new Request(input);
          capturedBody = JSON.parse(await req.text());
          return new Response(
            JSON.stringify({
              data: {
                updateProjectV2Field: {
                  projectV2Field: { options: [] },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        });

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.updateStoryOptionColor(storyProject, 'opt_b', 'RED');

      expect(capturedBody).toMatchObject({
        variables: {
          fieldId: 'storyField',
          options: [
            { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
            { id: 'opt_b', name: 'Beta', color: 'RED', description: '' },
            { id: 'opt_c', name: 'Gamma', color: 'YELLOW', description: '' },
          ],
        },
      });
    });

    it('persists the option list GitHub returns into the project cache', async () => {
      const storyProject: Project & {
        story: NonNullable<Project['story']>;
      } = {
        ...buildTestProject('PVT_test'),
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [
            { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
            { id: 'opt_b', name: 'Beta', color: 'GREEN', description: '' },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const created = createApiV3CheerioRestIssueRepositoryWithStoredRecords(
        new Map([
          [
            'allIssues-PVT_test',
            JSON.stringify({
              lastFetchedAt: '2026-01-01T00:00:00.000Z',
              lastFullFetchAt: '2026-01-01T00:00:00.000Z',
              project: storyProject,
              issues: [],
            }),
          ],
        ]),
      );
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              updateProjectV2Field: {
                projectV2Field: {
                  options: [
                    {
                      id: 'opt_a',
                      name: 'Alpha',
                      color: 'BLUE',
                      description: '',
                    },
                    {
                      id: 'opt_b',
                      name: 'Beta',
                      color: 'RED',
                      description: '',
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

      await created.repository.updateStoryOptionColor(
        storyProject,
        'opt_b',
        'RED',
      );

      const cached = await new ProjectIssuesCacheRepository(
        created.localStorageCacheRepository,
      ).read('PVT_test');
      expect(
        cached?.project.story?.stories.find((s) => s.id === 'opt_b')?.color,
      ).toBe('RED');
    });

    it('throws when the GitHub GraphQL response contains errors', async () => {
      const storyProject: Project & {
        story: NonNullable<Project['story']>;
      } = {
        ...buildTestProject('PVT_test'),
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [
            { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };

      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            errors: [{ message: 'insufficient permissions' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.updateStoryOptionColor(storyProject, 'opt_a', 'RED'),
      ).rejects.toThrow('insufficient permissions');
    });
  });

  describe('updateStory', () => {
    const storyProject: Project & { story: NonNullable<Project['story']> } = {
      ...buildTestProject('PVT_story_test'),
      story: {
        name: 'Story',
        fieldId: 'story-field-id',
        databaseId: 1,
        stories: [
          {
            id: 'story-opt-a',
            name: 'regular / workflow improvement',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'story-opt-b',
            name: 'regular / other story',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow management' },
      },
    };

    const testIssue: Issue = {
      nameWithOwner: 'user/repo',
      number: 1,
      title: 'Test Issue',
      state: 'OPEN',
      status: 'Preparation',
      story: null,
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      dependedIssueUrls: [],
      completionDate50PercentConfidence: null,
      url: 'https://github.com/user/repo/issues/1',
      assignees: [],
      labels: [],
      org: 'user',
      repo: 'repo',
      body: '',
      itemId: 'item-test-1',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      author: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
    };

    it('updates the allIssues cache story field after calling updateProjectField', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();

      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      const existingCache = {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: storyProject,
        issues: [
          {
            ...buildCachedIssueRecord(testIssue.url, testIssue.title),
            itemId: testIssue.itemId,
          },
        ],
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(existingCache);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.updateStory(storyProject, testIssue, 'story-opt-a');

      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalledWith(
        'PVT_story_test',
        'story-field-id',
        'item-test-1',
        { singleSelectOptionId: 'story-opt-a' },
      );
      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledTimes(1);
      const cacheKey = localStorageCacheRepository.setSingle.mock.calls[0][0];
      const cacheValue = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheKey).toContain('PVT_story_test');
      const cacheJson = JSON.stringify(cacheValue);
      expect(cacheJson).toContain(testIssue.url);
      expect(cacheJson).toContain('"story":"regular / workflow improvement"');
    });

    it('skips the cache update when the issue url is not in the cache', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();

      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      const existingCache = {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: storyProject,
        issues: [
          buildCachedIssueRecord(
            'https://github.com/user/repo/issues/99',
            'Other Issue',
          ),
        ],
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(existingCache);

      await repository.updateStory(storyProject, testIssue, 'story-opt-a');

      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });

    it('skips the cache update when the cache is absent', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();

      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(null);

      await repository.updateStory(storyProject, testIssue, 'story-opt-a');

      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });

    it('skips the cache update when the storyOptionId does not match any story in the project', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();

      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      const existingCache = {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: storyProject,
        issues: [
          {
            ...buildCachedIssueRecord(testIssue.url, testIssue.title),
            itemId: testIssue.itemId,
          },
        ],
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(existingCache);

      await repository.updateStory(
        storyProject,
        testIssue,
        'nonexistent-option-id',
      );

      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });

    it('rebuilds storyIssueUrlByOptionName after updating the story field', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();

      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      const storyIssueUrl = 'https://github.com/user/repo/issues/99';
      const existingCache = {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: storyProject,
        issues: [
          {
            ...buildCachedIssueRecord(testIssue.url, testIssue.title),
            itemId: testIssue.itemId,
            labels: [],
            story: null,
          },
          {
            ...buildCachedIssueRecord(storyIssueUrl, 'Story Issue'),
            labels: ['story'],
            story: 'regular / workflow improvement',
          },
        ],
        storyIssueUrlByOptionName: {},
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(existingCache);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.updateStory(storyProject, testIssue, 'story-opt-a');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {},
        storyOptions: [
          { name: 'regular / workflow improvement', description: '' },
          { name: 'regular / other story', description: '' },
        ],
      });
    });

    it('includes story-labeled issues with null story field in storyIssueUrlByOptionName when title matches a story option name after cache rebuild', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = createApiV3CheerioRestIssueRepository();

      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );

      const titleMatchIssueUrl = 'https://github.com/user/repo/issues/31124';
      const existingCache = {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: storyProject,
        issues: [
          {
            ...buildCachedIssueRecord(testIssue.url, testIssue.title),
            itemId: testIssue.itemId,
            labels: [],
            story: null,
          },
          {
            ...buildCachedIssueRecord(
              titleMatchIssueUrl,
              'regular / workflow improvement',
            ),
            labels: ['story'],
            story: null,
          },
        ],
        storyIssueUrlByOptionName: {},
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(existingCache);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.updateStory(storyProject, testIssue, 'story-opt-a');

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {
          'regular / workflow improvement': titleMatchIssueUrl,
        },
      });
    });

    it('propagates a ProjectFieldWriteVerificationError thrown by updateProjectField unchanged', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();

      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new ProjectFieldWriteVerificationError('item-id', 'field-id', 'A', 'B'),
      );

      await expect(
        repository.updateStory(storyProject, testIssue, 'story-opt-a'),
      ).rejects.toThrow(ProjectFieldWriteVerificationError);
    });
  });

  describe('depended issue URL field writes', () => {
    const dependentIssueUrl = 'https://github.com/o/r/issues/1';
    const blockerIssueUrl = 'https://github.com/o/r/issues/2';
    const otherBlockerIssueUrl = 'https://github.com/o/r/issues/3';
    const dependedFieldName = 'Depended Issue URL separated by comma';
    const dependedFieldId = 'depended-field-id';
    const storyName = 'regular / workflow management';
    const storyOptionId = 'story-option';
    const cacheKey = 'allIssues-proj-dep';
    const project: Project = {
      ...buildTestProject('proj-dep'),
      story: {
        name: 'Story',
        fieldId: 'f-story',
        databaseId: 2,
        stories: [
          {
            id: storyOptionId,
            name: storyName,
            color: 'GRAY',
            description: '',
          },
        ],
        workflowManagementStory: { id: storyOptionId, name: storyName },
      },
      dependedIssueUrlSeparatedByComma: {
        name: dependedFieldName,
        fieldId: dependedFieldId,
      },
    };

    const setUpRepositoryWithDependentIssue = (
      blockerState: ProjectItem['state'],
      cacheStore: Map<string, string> = new Map<string, string>(),
    ) => {
      const created = createApiV3CheerioRestIssueRepository();
      created.localStorageCacheRepository.getSingle.mockImplementation(
        async (key: string) => {
          const stored = cacheStore.get(key);
          if (stored === undefined) {
            return null;
          }
          const parsed: unknown = JSON.parse(stored);
          return parsed;
        },
      );
      created.localStorageCacheRepository.setSingle.mockImplementation(
        async (key: string, value: unknown) => {
          cacheStore.set(key, JSON.stringify(value));
        },
      );
      created.localStorageRepository.listFiles.mockImplementation(
        (dirPath: string) => {
          if (dirPath.endsWith(`/${cacheKey}`)) {
            return ['latest.json'];
          }
          if (dirPath.endsWith('/test-project')) {
            return [cacheKey];
          }
          return ['test-project'];
        },
      );
      created.localStorageRepository.read.mockImplementation(
        (filePath: string) =>
          filePath.endsWith(`/${cacheKey}/latest.json`)
            ? (cacheStore.get(cacheKey) ?? null)
            : null,
      );
      created.projectRepository.getProject.mockResolvedValue(project);
      created.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(dependentIssueUrl, 'Dependent'),
            customFields: [
              { name: 'Status', value: 'Awaiting Workspace' },
              buildCustomFieldWithOptionId('Story', storyName, storyOptionId),
              { name: dependedFieldName, value: blockerIssueUrl },
            ],
          },
          {
            ...buildProjectItem(blockerIssueUrl, 'Blocker'),
            state: blockerState,
            customFields: [
              { name: 'Status', value: 'Done' },
              buildCustomFieldWithOptionId('Story', storyName, storyOptionId),
            ],
          },
        ],
        inconsistencyMessage: null,
      });
      created.graphqlProjectItemRepository.clearProjectField.mockResolvedValue();
      created.graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();
      created.graphqlProjectItemRepository.fetchProjectItemByUrl.mockImplementation(
        async (issueUrl: string) => {
          if (issueUrl === dependentIssueUrl) {
            return buildProjectItem(dependentIssueUrl, 'Dependent');
          }
          if (issueUrl === blockerIssueUrl) {
            return buildProjectItem(blockerIssueUrl, 'Blocker');
          }
          return null;
        },
      );
      created.restIssueRepository.createComment.mockImplementation(
        async (_issueUrl: string, comment: string) => ({
          id: 1,
          author: 'bot',
          body: comment,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          url: `${dependentIssueUrl}#issuecomment-1`,
        }),
      );
      return { ...created, cacheStore };
    };
    const findDependent = (issues: Issue[]): Issue => {
      const dependent = issues.find((i) => i.url === dependentIssueUrl);
      if (dependent === undefined) {
        throw new Error('dependent issue is missing from the issue list');
      }
      return dependent;
    };
    const dependedIssueUrlsSeenByStartPreparation = async (
      repository: ApiV3CheerioRestIssueRepository,
    ) => ({
      storyObjectMap: (await repository.getStoryObjectMap(project))
        .get(storyOptionId)
        ?.issues.find((i) => i.url === dependentIssueUrl)?.dependedIssueUrls,
      allOpened: (await repository.getAllOpened(project)).find(
        (i) => i.url === dependentIssueUrl,
      )?.dependedIssueUrls,
      refetched: (await repository.getIssueByUrl(dependentIssueUrl))
        ?.dependedIssueUrls,
    });

    it('shows the cleared field to every later read of this cycle and in the issue cache without fetching project items again, and leaves the issue objects handed out before the write unchanged', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
      } = setUpRepositoryWithDependentIssue('OPEN');
      const { issues } = await repository.getAllIssues('proj-dep');
      const dependent = findDependent(issues);

      await repository.clearProjectField(project, dependedFieldId, dependent);

      expect(await dependedIssueUrlsSeenByStartPreparation(repository)).toEqual(
        { storyObjectMap: [], allOpened: [], refetched: [] },
      );
      expect(
        findDependent((await repository.getAllIssues('proj-dep')).issues)
          .dependedIssueUrls,
      ).toEqual([]);
      expect(dependent.dependedIssueUrls).toEqual([blockerIssueUrl]);
      expect(findDependent(issues)).toBe(dependent);
      expect(graphqlProjectItemRepository.clearProjectField.mock.calls).toEqual(
        [['proj-dep', dependedFieldId, 'item-Dependent']],
      );
      expect(
        graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledTimes(1);
      expect(
        graphqlProjectItemRepository.fetchProjectItemsLight,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).not.toHaveBeenCalled();
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl.mock.calls,
      ).toEqual([[dependentIssueUrl, 'proj-dep']]);
      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledTimes(2);
    });

    it('shows the remaining depended issue URLs parsed from the written text to every later read of this cycle and in the issue cache when the field text is updated', async () => {
      const { repository, graphqlProjectItemRepository } =
        setUpRepositoryWithDependentIssue('OPEN');
      const { issues } = await repository.getAllIssues('proj-dep');
      const dependent = findDependent(issues);

      await repository.updateProjectTextField(
        project,
        dependedFieldId,
        dependent,
        ` ${otherBlockerIssueUrl} ,`,
      );

      expect(await dependedIssueUrlsSeenByStartPreparation(repository)).toEqual(
        {
          storyObjectMap: [otherBlockerIssueUrl],
          allOpened: [otherBlockerIssueUrl],
          refetched: [otherBlockerIssueUrl],
        },
      );
      expect(dependent.dependedIssueUrls).toEqual([blockerIssueUrl]);
      expect(
        graphqlProjectItemRepository.updateProjectTextField.mock.calls,
      ).toEqual([
        [
          'proj-dep',
          dependedFieldId,
          'item-Dependent',
          ` ${otherBlockerIssueUrl} ,`,
        ],
      ]);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl.mock.calls,
      ).toEqual([[dependentIssueUrl, 'proj-dep']]);
    });

    it('leaves every read of this cycle and the issue cache unchanged when a different field is cleared', async () => {
      const { repository, cacheStore } =
        setUpRepositoryWithDependentIssue('OPEN');
      const { issues } = await repository.getAllIssues('proj-dep');
      const dependent = findDependent(issues);
      const cacheBeforeClear = cacheStore.get(cacheKey);

      await repository.clearProjectField(project, 'other-field-id', dependent);

      expect(await dependedIssueUrlsSeenByStartPreparation(repository)).toEqual(
        {
          storyObjectMap: [blockerIssueUrl],
          allOpened: [blockerIssueUrl],
          refetched: [blockerIssueUrl],
        },
      );
      expect(cacheStore.get(cacheKey)).toBe(cacheBeforeClear);
    });

    it('shows the cleared field to later reads of the issue list and writes no issue cache when the cache holds no entry for the project', async () => {
      const { repository, localStorageCacheRepository, cacheStore } =
        setUpRepositoryWithDependentIssue('OPEN');
      const { issues } = await repository.getAllIssues('proj-dep');
      const dependent = findDependent(issues);
      cacheStore.delete(cacheKey);
      localStorageCacheRepository.setSingle.mockClear();

      await repository.clearProjectField(project, dependedFieldId, dependent);

      expect(
        findDependent((await repository.getAllIssues('proj-dep')).issues)
          .dependedIssueUrls,
      ).toEqual([]);
      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
      expect(cacheStore.has(cacheKey)).toBe(false);
    });

    it('updates the issue cache, re-fetches no project item list, and performs the live itemId cross-check when this process read no issue list before the write', async () => {
      const earlierProcess = setUpRepositoryWithDependentIssue('OPEN');
      const dependent = findDependent(
        (await earlierProcess.repository.getAllIssues('proj-dep')).issues,
      );
      const laterProcess = setUpRepositoryWithDependentIssue(
        'OPEN',
        earlierProcess.cacheStore,
      );

      await laterProcess.repository.clearProjectField(
        project,
        dependedFieldId,
        dependent,
      );

      expect(
        (await laterProcess.repository.getIssueByUrl(dependentIssueUrl))
          ?.dependedIssueUrls,
      ).toEqual([]);
      expect(
        laterProcess.graphqlProjectItemRepository.fetchProjectItems,
      ).not.toHaveBeenCalled();
      expect(
        laterProcess.graphqlProjectItemRepository.fetchProjectItemByUrl.mock
          .calls,
      ).toEqual([[dependentIssueUrl, 'proj-dep']]);
      expect(laterProcess.projectRepository.getProject).not.toHaveBeenCalled();
    });

    it('rejects with the GitHub error and leaves every read of this cycle and the issue cache unchanged when clearing the field fails', async () => {
      const { repository, graphqlProjectItemRepository, cacheStore } =
        setUpRepositoryWithDependentIssue('OPEN');
      const { issues } = await repository.getAllIssues('proj-dep');
      const dependent = findDependent(issues);
      const cacheBeforeClear = cacheStore.get(cacheKey);
      const clearError = new Error('Something went wrong while executing');
      graphqlProjectItemRepository.clearProjectField.mockRejectedValueOnce(
        clearError,
      );

      await expect(
        repository.clearProjectField(project, dependedFieldId, dependent),
      ).rejects.toBe(clearError);

      expect(await dependedIssueUrlsSeenByStartPreparation(repository)).toEqual(
        {
          storyObjectMap: [blockerIssueUrl],
          allOpened: [blockerIssueUrl],
          refetched: [blockerIssueUrl],
        },
      );
      expect(cacheStore.get(cacheKey)).toBe(cacheBeforeClear);
    });

    describe('with the closed depended issue removal of a fast cycle', () => {
      const runFastCycleRemoval = async (
        blockerState: ProjectItem['state'],
      ) => {
        const setUp = setUpRepositoryWithDependentIssue(blockerState);
        const getIssueOrPullRequestCommentsSpy = jest
          .spyOn(setUp.repository, 'getIssueOrPullRequestComments')
          .mockResolvedValue([]);
        const { issues } = await setUp.repository.getAllIssues('proj-dep');
        await new ClearDependedIssueURLUseCase(
          setUp.repository,
        ).removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue({
          project,
          issues,
        });
        return {
          ...setUp,
          commentReadUrls: getIssueOrPullRequestCommentsSpy.mock.calls.map(
            ([url]) => url,
          ),
        };
      };

      it('makes the dependent of a blocker closed before this cycle dispatchable in the same cycle with one live itemId cross-check, one field clear, one comment read and one comment post as its only GitHub calls after the issue list fetch', async () => {
        const {
          repository,
          commentReadUrls,
          graphqlProjectItemRepository,
          restIssueRepository,
          projectRepository,
        } = await runFastCycleRemoval('CLOSED');

        expect(
          await dependedIssueUrlsSeenByStartPreparation(repository),
        ).toEqual({ storyObjectMap: [], allOpened: [], refetched: [] });
        expect(projectRepository.getProject).toHaveBeenCalledTimes(1);
        expect(
          graphqlProjectItemRepository.fetchProjectItems,
        ).toHaveBeenCalledTimes(1);
        expect(
          graphqlProjectItemRepository.clearProjectField.mock.calls,
        ).toEqual([['proj-dep', dependedFieldId, 'item-Dependent']]);
        expect(
          graphqlProjectItemRepository.updateProjectTextField,
        ).not.toHaveBeenCalled();
        expect(
          graphqlProjectItemRepository.fetchProjectItemByUrl.mock.calls,
        ).toEqual([[dependentIssueUrl, 'proj-dep']]);
        expect(
          graphqlProjectItemRepository.fetchProjectItemsLight,
        ).not.toHaveBeenCalled();
        expect(
          graphqlProjectItemRepository.fetchProjectItemsByIds,
        ).not.toHaveBeenCalled();
        expect(commentReadUrls).toEqual([dependentIssueUrl]);
        expect(restIssueRepository.createComment.mock.calls).toEqual([
          [
            dependentIssueUrl,
            `All depended issues are already closed, dependency field cleared:\n- ${blockerIssueUrl}`,
          ],
        ]);
      });

      it('makes no GitHub call after the issue list fetch and keeps the dependent blocked when its blocker is still open', async () => {
        const {
          repository,
          commentReadUrls,
          graphqlProjectItemRepository,
          restIssueRepository,
          projectRepository,
        } = await runFastCycleRemoval('OPEN');

        expect(
          await dependedIssueUrlsSeenByStartPreparation(repository),
        ).toEqual({
          storyObjectMap: [blockerIssueUrl],
          allOpened: [blockerIssueUrl],
          refetched: [blockerIssueUrl],
        });
        expect(projectRepository.getProject).toHaveBeenCalledTimes(1);
        expect(
          graphqlProjectItemRepository.fetchProjectItems,
        ).toHaveBeenCalledTimes(1);
        expect(
          graphqlProjectItemRepository.clearProjectField,
        ).not.toHaveBeenCalled();
        expect(
          graphqlProjectItemRepository.updateProjectTextField,
        ).not.toHaveBeenCalled();
        expect(
          graphqlProjectItemRepository.fetchProjectItemByUrl,
        ).not.toHaveBeenCalled();
        expect(commentReadUrls).toEqual([]);
        expect(restIssueRepository.createComment).not.toHaveBeenCalled();
      });
    });
  });

  describe('live itemId cross-check logging', () => {
    const dependedFieldId = 'depended-field-id';
    const dependedFieldName = 'Depended Issue URL separated by comma';
    const otherFieldId = 'next-action-date-field-id';
    const crossCheckIssueUrl = 'https://github.com/o/r/issues/42';
    const crossCheckItemId = 'item-cross-check-existing';

    const projectWithDependedField: Project = {
      ...buildTestProject('proj-cross-check'),
      dependedIssueUrlSeparatedByComma: {
        name: dependedFieldName,
        fieldId: dependedFieldId,
      },
    };
    const projectWithoutDependedField: Project = buildTestProject(
      'proj-cross-check-no-field',
    );

    type WriteOperation = {
      operation: 'clear' | 'update';
      write: (
        repository: ApiV3CheerioRestIssueRepository,
        project: Project,
        fieldId: string,
        issue: Issue,
      ) => Promise<unknown>;
    };

    const writeOperations: WriteOperation[] = [
      {
        operation: 'clear',
        write: (repository, project, fieldId, issue) =>
          repository.clearProjectField(project, fieldId, issue),
      },
      {
        operation: 'update',
        write: (repository, project, fieldId, issue) =>
          repository.updateProjectTextField(
            project,
            fieldId,
            issue,
            'new-text-value',
          ),
      },
    ];

    const createRepositoryReadyToWrite = () => {
      const created = createApiV3CheerioRestIssueRepository();
      created.graphqlProjectItemRepository.clearProjectField.mockResolvedValue();
      created.graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();
      return created;
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each(writeOperations)(
      '$operation: logs the live itemId cross-check diagnostic line naming the operation, issue URL and itemId when writing to the depended-issue-URL field',
      async ({ operation, write }) => {
        const consoleLogSpy = jest
          .spyOn(console, 'log')
          .mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createRepositoryReadyToWrite();
        const issue = buildStaleItemTestIssue(
          crossCheckItemId,
          crossCheckIssueUrl,
        );
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue({
          ...buildProjectItem(crossCheckIssueUrl, 'cross-check'),
          id: crossCheckItemId,
        });

        await write(
          repository,
          projectWithDependedField,
          dependedFieldId,
          issue,
        );

        expect(
          graphqlProjectItemRepository.fetchProjectItemByUrl,
        ).toHaveBeenCalledWith(crossCheckIssueUrl, 'proj-cross-check');
        expect(consoleLogSpy).toHaveBeenCalledWith(
          `Depended issue URL field write live itemId cross-check: operation=${operation} issueUrl=${crossCheckIssueUrl} itemId=${crossCheckItemId} liveItemId=${crossCheckItemId}`,
        );
      },
    );

    const nonMatchingFieldScenarios: {
      scenarioName: string;
      project: Project;
      fieldId: string;
    }[] = [
      {
        scenarioName:
          'the field written is a different field on a project that has a depended-issue-URL field configured',
        project: projectWithDependedField,
        fieldId: otherFieldId,
      },
      {
        scenarioName: 'the project has no depended-issue-URL field configured',
        project: projectWithoutDependedField,
        fieldId: dependedFieldId,
      },
    ];

    it.each(
      writeOperations.flatMap((writeOperation) =>
        nonMatchingFieldScenarios.map((scenario) => ({
          ...writeOperation,
          ...scenario,
        })),
      ),
    )(
      '$operation: performs no live fetch and logs neither diagnostic line when $scenarioName',
      async ({ write, project, fieldId }) => {
        const consoleLogSpy = jest
          .spyOn(console, 'log')
          .mockImplementation(() => {});
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createRepositoryReadyToWrite();
        const issue = buildStaleItemTestIssue(
          crossCheckItemId,
          crossCheckIssueUrl,
        );

        await write(repository, project, fieldId, issue);

        expect(
          graphqlProjectItemRepository.fetchProjectItemByUrl,
        ).not.toHaveBeenCalled();
        expect(consoleLogSpy).not.toHaveBeenCalledWith(
          expect.stringContaining(
            'Depended issue URL field write live itemId cross-check',
          ),
        );
        expect(consoleWarnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining('ITEM_ID_MISMATCH'),
        );
      },
    );

    const mismatchScenarios: {
      scenarioName: string;
      liveItem: ProjectItem | null;
      expectedLiveItemId: string;
    }[] = [
      {
        scenarioName: 'the live item id differs from the stale itemId',
        liveItem: {
          ...buildProjectItem(crossCheckIssueUrl, 'cross-check'),
          id: 'item-live-different',
        },
        expectedLiveItemId: 'item-live-different',
      },
      {
        scenarioName: 'fetchProjectItemByUrl resolves to null',
        liveItem: null,
        expectedLiveItemId: 'null',
      },
    ];

    it.each(
      writeOperations.flatMap((writeOperation) =>
        mismatchScenarios.map((scenario) => ({
          ...writeOperation,
          ...scenario,
        })),
      ),
    )(
      '$operation: logs ITEM_ID_MISMATCH with both identifiers when $scenarioName',
      async ({ operation, write, liveItem, expectedLiveItemId }) => {
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createRepositoryReadyToWrite();
        const issue = buildStaleItemTestIssue(
          crossCheckItemId,
          crossCheckIssueUrl,
        );
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
          liveItem,
        );

        await write(
          repository,
          projectWithDependedField,
          dependedFieldId,
          issue,
        );

        expect(consoleWarnSpy).toHaveBeenCalledWith(
          `ITEM_ID_MISMATCH: operation=${operation} issueUrl=${crossCheckIssueUrl} itemId=${crossCheckItemId} liveItemId=${expectedLiveItemId}`,
        );
      },
    );

    it.each(writeOperations)(
      '$operation: logs no ITEM_ID_MISMATCH line and still logs the normal diagnostic line when the live item id matches',
      async ({ operation, write }) => {
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => {});
        const consoleLogSpy = jest
          .spyOn(console, 'log')
          .mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createRepositoryReadyToWrite();
        const issue = buildStaleItemTestIssue(
          crossCheckItemId,
          crossCheckIssueUrl,
        );
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue({
          ...buildProjectItem(crossCheckIssueUrl, 'cross-check'),
          id: crossCheckItemId,
        });

        await write(
          repository,
          projectWithDependedField,
          dependedFieldId,
          issue,
        );

        expect(consoleWarnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining('ITEM_ID_MISMATCH'),
        );
        expect(consoleLogSpy).toHaveBeenCalledWith(
          `Depended issue URL field write live itemId cross-check: operation=${operation} issueUrl=${crossCheckIssueUrl} itemId=${crossCheckItemId} liveItemId=${crossCheckItemId}`,
        );
      },
    );

    it.each(writeOperations)(
      '$operation: does not reject and still performs the real mutation when the diagnostic live itemId cross-check fetch rejects',
      async ({ operation, write }) => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const { repository, graphqlProjectItemRepository } =
          createRepositoryReadyToWrite();
        const issue = buildStaleItemTestIssue(
          crossCheckItemId,
          crossCheckIssueUrl,
        );
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockRejectedValue(
          new Error('transient GraphQL error'),
        );

        await expect(
          write(repository, projectWithDependedField, dependedFieldId, issue),
        ).resolves.not.toThrow();

        const realMutationMock =
          operation === 'clear'
            ? graphqlProjectItemRepository.clearProjectField
            : graphqlProjectItemRepository.updateProjectTextField;
        expect(realMutationMock).toHaveBeenCalled();
      },
    );
  });

  describe('getAllIssues cache merge by project item ID', () => {
    const projectId = 'project-item-id-merge';
    const cachedTransferredUrl =
      'https://github.com/example-owner/example-repo/issues/23';
    const fetchedTransferredUrl =
      'https://github.com/example-owner/example-repo-2/issues/527';
    const otherIssueUrl = 'https://github.com/o/r/issues/3';

    const buildFullFetchCache = (issues: object[]) => ({
      lastFetchedAt: '2026-07-07T00:50:00.000Z',
      lastFullFetchAt: '2026-07-07T00:00:00.000Z',
      project: buildTestProject(projectId),
      issues,
      storyIssueUrlByOptionName: {},
      storyOptions: [],
    });

    const buildFetchedItem = (
      itemId: string,
      url: string,
      title: string,
      status: string,
    ): ProjectItem => ({
      ...buildProjectItem(url, title),
      id: itemId,
      customFields: [{ name: 'Status', value: status }],
    });

    const arrangeFullFetch = (
      repository: ReturnType<typeof createApiV3CheerioRestIssueRepository>,
      cachedIssues: object[],
      fetchedIssues: ProjectItem[],
    ): void => {
      repository.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T02:00:00Z'),
      );
      repository.localStorageCacheRepository.getSingle.mockResolvedValue(
        buildFullFetchCache(cachedIssues),
      );
      repository.projectRepository.getProject.mockResolvedValue(
        buildTestProject(projectId),
      );
      repository.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
        { issues: fetchedIssues, inconsistencyMessage: null },
      );
      repository.localStorageCacheRepository.setSingle.mockResolvedValue(
        undefined,
      );
    };

    it('ITEM_ID_MERGE TRANSFERRED_CACHE_MERGE replaces transferred items, keeps fetched values, and preserves cached order', async () => {
      const cases = [
        {
          name: 'transferred item',
          cachedIssues: [
            {
              ...buildCachedIssueRecord(cachedTransferredUrl, 'old title'),
              itemId: 'PVTI_TRANSFERRED',
              status: 'Todo by human',
            },
          ],
          fetchedIssues: [
            buildFetchedItem(
              'PVTI_TRANSFERRED',
              fetchedTransferredUrl,
              'transferred title',
              'Done',
            ),
          ],
          expectedIssues: [
            {
              itemId: 'PVTI_TRANSFERRED',
              url: fetchedTransferredUrl,
              title: 'transferred title',
              status: 'Done',
            },
          ],
        },
        {
          name: 'two items with fetched values',
          cachedIssues: [
            {
              ...buildCachedIssueRecord(
                'https://github.com/o/r/issues/1',
                'old transferred title',
              ),
              itemId: 'PVTI_TRANSFERRED',
              status: 'Todo by human',
            },
            {
              ...buildCachedIssueRecord(otherIssueUrl, 'old other title'),
              itemId: 'PVTI_OTHER',
              status: 'Preparation',
            },
          ],
          fetchedIssues: [
            buildFetchedItem(
              'PVTI_TRANSFERRED',
              'https://github.com/o/r/issues/1',
              'new transferred title',
              'Done',
            ),
            buildFetchedItem(
              'PVTI_OTHER',
              otherIssueUrl,
              'new other title',
              'Awaiting Workspace',
            ),
          ],
          expectedIssues: [
            {
              itemId: 'PVTI_TRANSFERRED',
              url: 'https://github.com/o/r/issues/1',
              title: 'new transferred title',
              status: 'Done',
            },
            {
              itemId: 'PVTI_OTHER',
              url: otherIssueUrl,
              title: 'new other title',
              status: 'Awaiting Workspace',
            },
          ],
        },
        {
          name: 'new item is appended after cached order',
          cachedIssues: [
            {
              ...buildCachedIssueRecord(
                'https://github.com/o/r/issues/10',
                'cached first',
              ),
              itemId: 'PVTI_FIRST',
            },
            {
              ...buildCachedIssueRecord(
                'https://github.com/o/r/issues/11',
                'cached second',
              ),
              itemId: 'PVTI_SECOND',
            },
          ],
          fetchedIssues: [
            buildFetchedItem(
              'PVTI_NEW',
              'https://github.com/o/r/issues/12',
              'fetched new',
              'Done',
            ),
            buildFetchedItem(
              'PVTI_SECOND',
              'https://github.com/o/r/issues/11',
              'fetched second',
              'Done',
            ),
            buildFetchedItem(
              'PVTI_FIRST',
              'https://github.com/o/r/issues/10',
              'fetched first',
              'Done',
            ),
          ],
          expectedIssues: [
            {
              itemId: 'PVTI_FIRST',
              url: 'https://github.com/o/r/issues/10',
              title: 'fetched first',
              status: 'Done',
            },
            {
              itemId: 'PVTI_SECOND',
              url: 'https://github.com/o/r/issues/11',
              title: 'fetched second',
              status: 'Done',
            },
            {
              itemId: 'PVTI_NEW',
              url: 'https://github.com/o/r/issues/12',
              title: 'fetched new',
              status: 'Done',
            },
          ],
        },
      ];
      const observedIssues = [];

      for (const testCase of cases) {
        const repository = createApiV3CheerioRestIssueRepository();
        arrangeFullFetch(
          repository,
          testCase.cachedIssues,
          testCase.fetchedIssues,
        );
        if (testCase.name === 'transferred item') {
          repository.graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
            buildFetchedItem(
              'PVTI_TRANSFERRED',
              cachedTransferredUrl,
              'old title refreshed',
              'Todo by human',
            ),
          );
        }

        const result = await repository.repository.getAllIssues(projectId);
        observedIssues.push({
          name: testCase.name,
          issues: result.issues.map((issue) => ({
            itemId: issue.itemId,
            url: issue.url,
            title: issue.title,
            status: issue.status,
          })),
        });
      }

      expect(observedIssues).toEqual(
        cases.map(({ name, expectedIssues }) => ({
          name,
          issues: expectedIssues,
        })),
      );
    });

    it('TRANSFERRED_CACHE_MERGE replaces a transferred item in the incremental fetch path', async () => {
      const repository = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject(projectId);
      repository.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:45:00Z'),
      );
      repository.localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(cachedTransferredUrl, 'old title'),
            itemId: 'PVTI_TRANSFERRED',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      repository.projectRepository.getProject.mockResolvedValue(project);
      repository.graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue(
        {
          lightItems: [
            buildLightItem(
              'PVTI_TRANSFERRED',
              fetchedTransferredUrl,
              '2026-07-07T00:40:00.000Z',
            ),
          ],
          inconsistencyMessage: null,
        },
      );
      repository.graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue(
        [
          buildFetchedItem(
            'PVTI_TRANSFERRED',
            fetchedTransferredUrl,
            'transferred title',
            'Done',
          ),
        ],
      );
      repository.localStorageCacheRepository.setSingle.mockResolvedValue(
        undefined,
      );

      const result = await repository.repository.getAllIssues(projectId);

      expect(result.issues).toEqual([
        expect.objectContaining({
          itemId: 'PVTI_TRANSFERRED',
          url: fetchedTransferredUrl,
          title: 'transferred title',
          status: 'Done',
        }),
      ]);
    });

    it('ITEM_ID_MERGE preserves a concurrently appended item unchanged while the full fetch is in flight', async () => {
      const cache = buildRacyLocalStorageCacheRepository();
      const project = buildTestProject(projectId);
      const cacheKey = `allIssues-${projectId}`;
      const concurrentIssue = buildIssueArgument(
        'PVTI_OTHER',
        otherIssueUrl,
        'concurrently appended issue',
      );
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-07T00:50:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      projectRepository.getProject.mockResolvedValue(project);
      let fetchStarted!: () => void;
      const fetchStartedPromise = new Promise<void>((resolve) => {
        fetchStarted = resolve;
      });
      let resolveFetch!: (value: {
        issues: ProjectItem[];
        inconsistencyMessage: null;
      }) => void;
      const fetchPromise = new Promise<{
        issues: ProjectItem[];
        inconsistencyMessage: null;
      }>((resolve) => {
        resolveFetch = resolve;
      });
      graphqlProjectItemRepository.fetchProjectItems.mockImplementation(() => {
        fetchStarted();
        return fetchPromise;
      });

      const refreshPromise = repository.getAllIssues(projectId);
      await fetchStartedPromise;
      await repository.appendIssueToProjectCache(projectId, concurrentIssue);
      resolveFetch({ issues: [], inconsistencyMessage: null });
      const result = await refreshPromise;

      expect(result.issues).toEqual([concurrentIssue]);
    });

    it('removed during fetch stays absent when the fetched item has the removed item ID', async () => {
      const cache = buildRacyLocalStorageCacheRepository();
      const project = buildTestProject(projectId);
      const cacheKey = `allIssues-${projectId}`;
      const removedItemId = 'PVTI_TRANSFERRED';
      const removedIssue = {
        ...buildCachedIssueRecord(cachedTransferredUrl, 'removed issue'),
        itemId: removedItemId,
      };
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-07T00:50:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [removedIssue],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T02:00:00Z'));
      projectRepository.getProject.mockResolvedValue(project);
      let fetchStarted!: () => void;
      const fetchStartedPromise = new Promise<void>((resolve) => {
        fetchStarted = resolve;
      });
      let resolveFetch!: (value: {
        issues: ProjectItem[];
        inconsistencyMessage: null;
      }) => void;
      const fetchPromise = new Promise<{
        issues: ProjectItem[];
        inconsistencyMessage: null;
      }>((resolve) => {
        resolveFetch = resolve;
      });
      graphqlProjectItemRepository.fetchProjectItems.mockImplementation(() => {
        fetchStarted();
        return fetchPromise;
      });

      const refreshPromise = repository.getAllIssues(projectId);
      await fetchStartedPromise;
      await new ProjectIssuesCacheRepository(cache).removeIssueByItemId(
        projectId,
        removedItemId,
      );
      resolveFetch({
        issues: [
          buildFetchedItem(
            removedItemId,
            fetchedTransferredUrl,
            'refetched removed issue',
            'Done',
          ),
        ],
        inconsistencyMessage: null,
      });
      const result = await refreshPromise;

      expect(result.issues).toEqual([]);
    });
  });

  const wait = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));

  const buildRacyLocalStorageCacheRepository =
    (): ProjectIssuesCacheDependencies => {
      const store = new Map<string, string>();
      const lockTailByKey = new Map<string, Promise<unknown>>();
      return withInMemoryPendingPatches({
        getSingle: async (key: string) => {
          await wait(20);
          const stored = store.get(key);
          if (stored === undefined) return null;
          const parsed: unknown = JSON.parse(stored);
          return parsed;
        },
        setSingle: async (key: string, value: unknown) => {
          await wait(20);
          store.set(key, JSON.stringify(value));
        },
        withLock: <T>(key: string, fn: () => Promise<T>): Promise<T> => {
          const previousTail = lockTailByKey.get(key) ?? Promise.resolve();
          const runResult = previousTail.then(fn, fn);
          lockTailByKey.set(
            key,
            runResult.then(
              () => undefined,
              () => undefined,
            ),
          );
          return runResult;
        },
      });
    };

  const buildIssueArgument = (
    itemId: string,
    url: string,
    title: string,
  ): Issue => ({
    nameWithOwner: 'o/r',
    url,
    title,
    number: 1,
    state: 'OPEN',
    labels: [],
    assignees: [],
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    status: null,
    story: null,
    org: 'o',
    repo: 'r',
    body: '',
    itemId,
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    author: '',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    isRepoArchived: false,
    stateReason: null,
  });

  describe('applyDependedIssueUrlFieldWriteToLaterReads concurrent writes', () => {
    it('two concurrent updateProjectTextField writes for the same project but different issues both persist their dependedIssueUrls cache update', async () => {
      const projectId = 'proj-lock-race';
      const dependedFieldId = 'depended-field-race';
      const cacheKey = `allIssues-${projectId}`;
      const project: Project = {
        ...buildTestProject(projectId),
        dependedIssueUrlSeparatedByComma: {
          name: 'Depended Issue URL separated by comma',
          fieldId: dependedFieldId,
        },
      };
      const cache = buildRacyLocalStorageCacheRepository();
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/201',
              'Issue A',
            ),
            itemId: 'item-race-a',
          },
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/202',
              'Issue B',
            ),
            itemId: 'item-race-b',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      const apiV3IssueRepository = mock<ApiV3IssueRepository>();
      const restIssueRepository = mock<RestIssueRepository>();
      const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
      const projectRepository = mock<ProjectRepository>();
      const dateRepository = mock<DateRepository>();
      const localStorageRepository = mock<LocalStorageRepository>();
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue(
        undefined,
      );
      const repository = new ApiV3CheerioRestIssueRepository(
        apiV3IssueRepository,
        restIssueRepository,
        graphqlProjectItemRepository,
        cache,
        projectRepository,
        dateRepository,
        localStorageRepository,
        'dummy',
      );
      const issueA = buildIssueArgument(
        'item-race-a',
        'https://github.com/o/r/issues/201',
        'Issue A',
      );
      const issueB = buildIssueArgument(
        'item-race-b',
        'https://github.com/o/r/issues/202',
        'Issue B',
      );

      await Promise.all([
        repository.updateProjectTextField(
          project,
          dependedFieldId,
          issueA,
          'https://github.com/o/r/issues/301',
        ),
        repository.updateProjectTextField(
          project,
          dependedFieldId,
          issueB,
          'https://github.com/o/r/issues/302',
        ),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const dependedByItemId = new Map(
        (finalCache?.issues ?? []).map((i) => [i.itemId, i.dependedIssueUrls]),
      );

      expect(dependedByItemId.get('item-race-a')).toEqual([
        'https://github.com/o/r/issues/301',
      ]);
      expect(dependedByItemId.get('item-race-b')).toEqual([
        'https://github.com/o/r/issues/302',
      ]);
    });
  });

  describe('getAllIssues concurrent cache refresh writes across two processes (issue 2659 — cache lock)', () => {
    const wait = (milliseconds: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, milliseconds));

    const buildRacyLocalStorageCacheRepository =
      (): ProjectIssuesCacheDependencies => {
        const store = new Map<string, string>();
        const lockTailByKey = new Map<string, Promise<unknown>>();
        return withInMemoryPendingPatches({
          getSingle: async (key: string) => {
            await wait(20);
            const stored = store.get(key);
            if (stored === undefined) return null;
            const parsed: unknown = JSON.parse(stored);
            return parsed;
          },
          setSingle: async (key: string, value: unknown) => {
            await wait(20);
            store.set(key, JSON.stringify(value));
          },
          withLock: <T>(key: string, fn: () => Promise<T>): Promise<T> => {
            const previousTail = lockTailByKey.get(key) ?? Promise.resolve();
            const runResult = previousTail.then(fn, fn);
            lockTailByKey.set(
              key,
              runResult.then(
                () => undefined,
                () => undefined,
              ),
            );
            return runResult;
          },
        });
      };

    const buildProcessRepository = (cache: ProjectIssuesCacheDependencies) => {
      const apiV3IssueRepository = mock<ApiV3IssueRepository>();
      const restIssueRepository = mock<RestIssueRepository>();
      const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
      const projectRepository = mock<ProjectRepository>();
      const dateRepository = mock<DateRepository>();
      const localStorageRepository = mock<LocalStorageRepository>();
      const repository = new ApiV3CheerioRestIssueRepository(
        apiV3IssueRepository,
        restIssueRepository,
        graphqlProjectItemRepository,
        cache,
        projectRepository,
        dateRepository,
        localStorageRepository,
        'dummy',
      );
      return {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      };
    };

    it('incremental-fetch write path: two concurrent getAllIssues calls for the same project each merging a different changed issue both persist their issue in the final on-disk cache', async () => {
      const projectId = 'proj-incremental-race';
      const cacheKey = `allIssues-${projectId}`;
      const project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [
          buildCachedIssueRecord(
            'https://github.com/o/r/issues/1',
            'existing issue',
          ),
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });

      const processA = buildProcessRepository(cache);
      processA.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:45:00Z'),
      );
      processA.projectRepository.getProject.mockResolvedValue(project);
      processA.graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue(
        {
          lightItems: [
            buildLightItem(
              'item-processA',
              'https://github.com/o/r/issues/200',
              '2026-07-07T00:44:00.000Z',
            ),
          ],
          inconsistencyMessage: null,
        },
      );
      processA.graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue(
        [
          buildProjectItem(
            'https://github.com/o/r/issues/200',
            'processA-issue',
          ),
        ],
      );

      const processB = buildProcessRepository(cache);
      processB.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:45:05Z'),
      );
      processB.projectRepository.getProject.mockResolvedValue(project);
      processB.graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue(
        {
          lightItems: [
            buildLightItem(
              'item-processB',
              'https://github.com/o/r/issues/201',
              '2026-07-07T00:44:30.000Z',
            ),
          ],
          inconsistencyMessage: null,
        },
      );
      processB.graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue(
        [
          buildProjectItem(
            'https://github.com/o/r/issues/201',
            'processB-issue',
          ),
        ],
      );

      await Promise.all([
        processA.repository.getAllIssues(projectId),
        processB.repository.getAllIssues(projectId),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const issuesByUrl = new Map(
        (finalCache?.issues ?? []).map((issue) => [issue.url, issue.title]),
      );
      expect(issuesByUrl.get('https://github.com/o/r/issues/1')).toBe(
        'existing issue',
      );
      expect(issuesByUrl.get('https://github.com/o/r/issues/200')).toBe(
        'processA-issue',
      );
      expect(issuesByUrl.get('https://github.com/o/r/issues/201')).toBe(
        'processB-issue',
      );
    });

    it('full-fetch write path: two concurrent getAllIssues calls for the same project each fetching a different project item both persist their issue in the final on-disk cache', async () => {
      const projectId = 'proj-full-race';
      const project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();

      const processA = buildProcessRepository(cache);
      processA.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:00:00Z'),
      );
      processA.projectRepository.getProject.mockResolvedValue(project);
      processA.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
        {
          issues: [
            buildProjectItem(
              'https://github.com/o/r/issues/300',
              'processA-issue',
            ),
          ],
          inconsistencyMessage: null,
        },
      );

      const processB = buildProcessRepository(cache);
      processB.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:00:05Z'),
      );
      processB.projectRepository.getProject.mockResolvedValue(project);
      processB.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
        {
          issues: [
            buildProjectItem(
              'https://github.com/o/r/issues/301',
              'processB-issue',
            ),
          ],
          inconsistencyMessage: null,
        },
      );

      await Promise.all([
        processA.repository.getAllIssues(projectId),
        processB.repository.getAllIssues(projectId),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const issuesByUrl = new Map(
        (finalCache?.issues ?? []).map((issue) => [issue.url, issue.title]),
      );
      expect(issuesByUrl.get('https://github.com/o/r/issues/300')).toBe(
        'processA-issue',
      );
      expect(issuesByUrl.get('https://github.com/o/r/issues/301')).toBe(
        'processB-issue',
      );
    });

    it('full-fetch write path: does not hold the project cache lock across the GitHub network fetch call', async () => {
      const projectId = 'proj-lock-ordering-full';
      const project = buildTestProject(projectId);
      const callOrder: string[] = [];
      const racyCache = buildRacyLocalStorageCacheRepository();
      const instrumentedCache: ProjectIssuesCacheDependencies = {
        ...racyCache,
        withLock: <T>(key: string, fn: () => Promise<T>): Promise<T> => {
          callOrder.push('withLock');
          return racyCache.withLock(key, fn);
        },
      };
      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(instrumentedCache);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItems.mockImplementation(
        async () => {
          callOrder.push('fetch');
          return { issues: [], inconsistencyMessage: null };
        },
      );
      await repository.getAllIssues(projectId);

      expect(callOrder).toEqual(['fetch', 'withLock']);
    });
  });

  const buildProcessRepository = (cache: ProjectIssuesCacheDependencies) => {
    const apiV3IssueRepository = mock<ApiV3IssueRepository>();
    const restIssueRepository = mock<RestIssueRepository>();
    const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
    const projectRepository = mock<ProjectRepository>();
    const dateRepository = mock<DateRepository>();
    const localStorageRepository = mock<LocalStorageRepository>();
    const repository = new ApiV3CheerioRestIssueRepository(
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      cache,
      projectRepository,
      dateRepository,
      localStorageRepository,
      'dummy',
    );
    return {
      repository,
      graphqlProjectItemRepository,
      projectRepository,
      dateRepository,
    };
  };

  describe('getAllIssues concurrent cache refresh racing against removeIssueByItemId for the same project (issue 2677 — cache lock)', () => {
    it('full-fetch write path: a removeIssueByItemId call that fully completes before the stalled fetch resolves is not undone by the refresh write, while the fetch other issue is still persisted', async () => {
      const projectId = 'proj-full-fetch-remove-race';
      const cacheKey = `allIssues-${projectId}`;
      const project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      const staleItemId = 'item-stale-full-fetch';
      const staleIssueUrl = 'https://github.com/o/r/issues/500';
      const newIssueUrl = 'https://github.com/o/r/issues/501';
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-01T00:00:00.000Z',
        lastFullFetchAt: '2026-07-01T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(staleIssueUrl, 'stale issue'),
            itemId: staleItemId,
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });

      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(
        new Date('2026-07-01T02:00:00.000Z'),
      );
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItems.mockImplementation(
        async () => {
          await wait(80);
          return {
            issues: [
              {
                ...buildProjectItem(staleIssueUrl, 'stale issue refetched'),
                id: staleItemId,
              },
              buildProjectItem(newIssueUrl, 'new issue'),
            ],
            inconsistencyMessage: null,
          };
        },
      );

      const removeOnceFetchHasStarted = async (): Promise<void> => {
        await wait(1);
        await new ProjectIssuesCacheRepository(cache).removeIssueByItemId(
          projectId,
          staleItemId,
        );
      };

      await Promise.all([
        repository.getAllIssues(projectId),
        removeOnceFetchHasStarted(),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const itemIds = (finalCache?.issues ?? []).map((issue) => issue.itemId);
      const urls = (finalCache?.issues ?? []).map((issue) => issue.url);
      expect(itemIds).not.toContain(staleItemId);
      expect(urls).toContain(newIssueUrl);
    });

    it('incremental-fetch write path: a removeIssueByItemId call that fully completes before the stalled fetch resolves is not undone by the refresh write, while the fetch other changed issue is still persisted', async () => {
      const projectId = 'proj-incremental-fetch-remove-race';
      const cacheKey = `allIssues-${projectId}`;
      const project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      const staleItemId = 'item-stale-incremental-fetch';
      const staleIssueUrl = 'https://github.com/o/r/issues/700';
      const newIssueUrl = 'https://github.com/o/r/issues/701';
      const untouchedIssueUrl = 'https://github.com/o/r/issues/702';
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(staleIssueUrl, 'stale issue'),
            itemId: staleItemId,
          },
          {
            ...buildCachedIssueRecord(untouchedIssueUrl, 'untouched issue'),
            itemId: 'item-untouched-incremental-fetch',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });

      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockImplementation(
        async () => {
          await wait(80);
          return {
            lightItems: [
              buildLightItem(
                staleItemId,
                staleIssueUrl,
                '2026-07-07T00:44:00.000Z',
              ),
              buildLightItem(
                'item-new-incremental-fetch',
                newIssueUrl,
                '2026-07-07T00:44:30.000Z',
              ),
            ],
            inconsistencyMessage: null,
          };
        },
      );
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([
        {
          ...buildProjectItem(staleIssueUrl, 'stale issue refetched'),
          id: staleItemId,
        },
        buildProjectItem(newIssueUrl, 'new issue'),
      ]);

      const removeOnceFetchHasStarted = async (): Promise<void> => {
        await wait(1);
        await new ProjectIssuesCacheRepository(cache).removeIssueByItemId(
          projectId,
          staleItemId,
        );
      };

      await Promise.all([
        repository.getAllIssues(projectId),
        removeOnceFetchHasStarted(),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const itemIds = (finalCache?.issues ?? []).map((issue) => issue.itemId);
      const urls = (finalCache?.issues ?? []).map((issue) => issue.url);
      expect(itemIds).not.toContain(staleItemId);
      expect(urls).toContain(newIssueUrl);
      expect(urls).toContain(untouchedIssueUrl);
    });

    it('full-fetch write path: a pending single-item FIELD patch survives the writer lock and is applied once', async () => {
      const projectId = 'proj-full-fetch-field-patch-race';
      const cacheKey = `allIssues-${projectId}`;
      const project = buildTestProject(projectId);
      const itemId = 'item-field-patch-race';
      const issueUrl = 'https://github.com/o/r/issues/550';
      const cacheStore = new Map<string, string>();
      const lockTailByKey = new Map<string, Promise<unknown>>();
      let getSingleCallCount = 0;
      let signalWriterRead!: () => void;
      let releaseWriterRead!: () => void;
      const writerRead = new Promise<void>((resolve) => {
        signalWriterRead = resolve;
      });
      const releaseRead = new Promise<void>((resolve) => {
        releaseWriterRead = resolve;
      });
      const cache = withInMemoryPendingPatches({
        getSingle: async (key: string) => {
          getSingleCallCount += 1;
          const stored = cacheStore.get(key);
          const parsed: unknown =
            stored === undefined ? null : JSON.parse(stored);
          if (getSingleCallCount === 2) {
            signalWriterRead();
            await releaseRead;
          }
          return parsed;
        },
        setSingle: async (key: string, value: unknown) => {
          cacheStore.set(key, JSON.stringify(value));
        },
        withLock: <T>(key: string, fn: () => Promise<T>): Promise<T> => {
          const previousTail = lockTailByKey.get(key) ?? Promise.resolve();
          const runResult = previousTail.then(fn, fn);
          lockTailByKey.set(
            key,
            runResult.then(
              () => undefined,
              () => undefined,
            ),
          );
          return runResult;
        },
      });
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-01T00:00:00.000Z',
        lastFullFetchAt: '2026-07-01T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(issueUrl, 'old issue'),
            itemId,
            status: 'OLD',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });

      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(
        new Date('2026-07-01T02:00:00.000Z'),
      );
      projectRepository.getProject.mockResolvedValue(project);
      let signalFetchStarted!: () => void;
      let resolveFetch!: (value: {
        issues: ProjectItem[];
        inconsistencyMessage: null;
      }) => void;
      const fetchStarted = new Promise<void>((resolve) => {
        signalFetchStarted = resolve;
      });
      const fetchResult = new Promise<{
        issues: ProjectItem[];
        inconsistencyMessage: null;
      }>((resolve) => {
        resolveFetch = resolve;
      });
      graphqlProjectItemRepository.fetchProjectItems.mockImplementation(() => {
        signalFetchStarted();
        return fetchResult;
      });

      const refreshPromise = repository.getAllIssues(projectId);
      await fetchStarted;
      resolveFetch({
        issues: [
          {
            ...buildProjectItem(issueUrl, 'old issue from full fetch'),
            id: itemId,
            customFields: [{ name: 'status', value: 'OLD', optionId: null }],
          },
        ],
        inconsistencyMessage: null,
      });
      await writerRead;

      const patchPromise = new ProjectIssuesCacheRepository(
        cache,
      ).patchIssueFields(projectId, itemId, { status: 'NEW' });
      await cache.listPendingPatches(cacheKey);
      releaseWriterRead();

      await refreshPromise;
      const cacheAfterRefresh = await new ProjectIssuesCacheRepository(
        cache,
      ).read(projectId);
      expect(cacheAfterRefresh?.issues).toHaveLength(1);
      expect(cacheAfterRefresh?.issues[0].status).toBe('NEW');

      await patchPromise;
      const cacheAfterFold = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      expect(cacheAfterFold?.issues).toHaveLength(1);
      expect(cacheAfterFold?.issues[0].status).toBe('NEW');
    });
  });

  describe('getAllIssues full-fetch reconciliation racing against appendIssueToProjectCache for the same project (issue 2889 — cache lock)', () => {
    it('full-fetch write path: an appendIssueToProjectCache call that completes while the fetch is still in flight leaves the newly appended issue untouched and never triggers a live check for it', async () => {
      const projectId = 'proj-full-fetch-append-race';
      const cacheKey = `allIssues-${projectId}`;
      const project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      const preExistingIssueUrl = 'https://github.com/o/r/issues/950';
      const concurrentlyAddedIssueUrl = 'https://github.com/o/r/issues/951';
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-01T00:00:00.000Z',
        lastFullFetchAt: '2026-07-01T00:00:00.000Z',
        project,
        issues: [
          buildCachedIssueRecord(preExistingIssueUrl, 'pre-existing issue'),
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });

      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(
        new Date('2026-07-01T02:00:00.000Z'),
      );
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItems.mockImplementation(
        async () => {
          await wait(80);
          return {
            issues: [
              buildProjectItem(
                preExistingIssueUrl,
                'pre-existing issue refetched',
              ),
            ],
            inconsistencyMessage: null,
          };
        },
      );
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);

      const appendOnceFetchHasStarted = async (): Promise<void> => {
        await wait(1);
        const concurrentIssue = buildIssueArgument(
          'item-concurrently-added',
          concurrentlyAddedIssueUrl,
          'concurrently added issue',
        );
        await repository.appendIssueToProjectCache(projectId, concurrentIssue);
      };

      await Promise.all([
        repository.getAllIssues(projectId),
        appendOnceFetchHasStarted(),
      ]);

      const liveCheckItemIds =
        graphqlProjectItemRepository.fetchProjectItemsByIds.mock.calls.flatMap(
          ([itemIds]) => itemIds,
        );
      expect(liveCheckItemIds).not.toContain('item-concurrently-added');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const urls = (finalCache?.issues ?? []).map((issue) => issue.url);
      const titlesByUrl = new Map(
        (finalCache?.issues ?? []).map((issue) => [issue.url, issue.title]),
      );
      expect(urls).toContain(concurrentlyAddedIssueUrl);
      expect(titlesByUrl.get(concurrentlyAddedIssueUrl)).toBe(
        'concurrently added issue',
      );
    });
  });

  describe('getAllIssues concurrent cache refresh racing against updateFieldOptions for the same project (issue 2677 — cache lock)', () => {
    it('full-fetch write path: an updateFieldOptions call that fully completes before the stalled project fetch resolves is not undone by the refresh write', async () => {
      const projectId = 'proj-full-fetch-update-field-options-race';
      const cacheKey = `allIssues-${projectId}`;
      const oldStatusOptions: FieldOption[] = [
        {
          id: 'opt-old-full-fetch',
          name: 'Old Status',
          color: 'GRAY',
          description: '',
        },
      ];
      const newStatusOptions: FieldOption[] = [
        {
          id: 'opt-new-full-fetch',
          name: 'New Status',
          color: 'GREEN',
          description: '',
        },
      ];
      const project: Project = {
        ...buildTestProject(projectId),
        status: {
          name: 'Status',
          fieldId: 'f-status',
          statuses: oldStatusOptions,
        },
      };
      const cache = buildRacyLocalStorageCacheRepository();
      const existingIssueUrl = 'https://github.com/o/r/issues/600';
      const existingItemId = 'item-existing-full-fetch-field-options';
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-01T00:00:00.000Z',
        lastFullFetchAt: '2026-07-01T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(existingIssueUrl, 'existing issue'),
            itemId: existingItemId,
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });

      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(
        new Date('2026-07-01T02:00:00.000Z'),
      );
      projectRepository.getProject.mockImplementation(async () => {
        await wait(80);
        return project;
      });
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem(existingIssueUrl, 'existing issue'),
            id: existingItemId,
          },
        ],
        inconsistencyMessage: null,
      });

      const updateFieldOptionsOnceFetchHasStarted = async (): Promise<void> => {
        await wait(1);
        await new ProjectIssuesCacheRepository(cache).updateFieldOptions(
          projectId,
          project.status.fieldId,
          newStatusOptions,
        );
      };

      await Promise.all([
        repository.getAllIssues(projectId),
        updateFieldOptionsOnceFetchHasStarted(),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const finalStatusOptionIds = (
        finalCache?.project.status.statuses ?? []
      ).map((option) => option.id);
      expect(finalStatusOptionIds).toContain(newStatusOptions[0].id);
      expect(finalCache?.project.status.statuses).not.toEqual(oldStatusOptions);
    });

    it('incremental-fetch write path: an updateFieldOptions call that fully completes before the stalled project fetch resolves is not undone by the refresh write', async () => {
      const projectId = 'proj-incremental-fetch-update-field-options-race';
      const cacheKey = `allIssues-${projectId}`;
      const oldStatusOptions: FieldOption[] = [
        {
          id: 'opt-old-incremental-fetch',
          name: 'Old Status',
          color: 'GRAY',
          description: '',
        },
      ];
      const newStatusOptions: FieldOption[] = [
        {
          id: 'opt-new-incremental-fetch',
          name: 'New Status',
          color: 'GREEN',
          description: '',
        },
      ];
      const project: Project = {
        ...buildTestProject(projectId),
        status: {
          name: 'Status',
          fieldId: 'f-status',
          statuses: oldStatusOptions,
        },
      };
      const cache = buildRacyLocalStorageCacheRepository();
      const untouchedIssueUrl = 'https://github.com/o/r/issues/800';
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-07-07T00:30:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(untouchedIssueUrl, 'untouched issue'),
            itemId: 'item-untouched-incremental-fetch-field-options',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });

      const {
        repository,
        graphqlProjectItemRepository,
        projectRepository,
        dateRepository,
      } = buildProcessRepository(cache);
      dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:45:00Z'));
      projectRepository.getProject.mockImplementation(async () => {
        await wait(80);
        return project;
      });
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });

      const updateFieldOptionsOnceFetchHasStarted = async (): Promise<void> => {
        await wait(1);
        await new ProjectIssuesCacheRepository(cache).updateFieldOptions(
          projectId,
          project.status.fieldId,
          newStatusOptions,
        );
      };

      await Promise.all([
        repository.getAllIssues(projectId),
        updateFieldOptionsOnceFetchHasStarted(),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const finalStatusOptionIds = (
        finalCache?.project.status.statuses ?? []
      ).map((option) => option.id);
      expect(finalStatusOptionIds).toContain(newStatusOptions[0].id);
      expect(finalCache?.project.status.statuses).not.toEqual(oldStatusOptions);
      const urls = (finalCache?.issues ?? []).map((issue) => issue.url);
      expect(urls).toContain(untouchedIssueUrl);
    });

    it.each([
      {
        fetchPathLabel: 'full-fetch',
        projectId: 'proj-full-fetch-update-field-options-race-return-value',
        oldStatusOptionId: 'opt-old-full-fetch-return-value',
        newStatusOptionId: 'opt-new-full-fetch-return-value',
        cacheLastFetchedAt: '2026-07-01T00:00:00.000Z',
        cacheLastFullFetchAt: '2026-07-01T00:00:00.000Z',
        dateRepositoryNow: new Date('2026-07-01T02:00:00.000Z'),
        cachedIssueUrl: 'https://github.com/o/r/issues/601',
        cachedIssueTitle: 'existing issue',
        cachedIssueItemId:
          'item-existing-full-fetch-field-options-return-value',
        configureProjectItemFetchMock: (params: {
          graphqlProjectItemRepository: ReturnType<
            typeof buildProcessRepository
          >['graphqlProjectItemRepository'];
          cachedIssueUrl: string;
          cachedIssueTitle: string;
          cachedIssueItemId: string;
        }): void => {
          params.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
            {
              issues: [
                {
                  ...buildProjectItem(
                    params.cachedIssueUrl,
                    params.cachedIssueTitle,
                  ),
                  id: params.cachedIssueItemId,
                },
              ],
              inconsistencyMessage: null,
            },
          );
        },
      },
      {
        fetchPathLabel: 'incremental-fetch',
        projectId:
          'proj-incremental-fetch-update-field-options-race-return-value',
        oldStatusOptionId: 'opt-old-incremental-fetch-return-value',
        newStatusOptionId: 'opt-new-incremental-fetch-return-value',
        cacheLastFetchedAt: '2026-07-07T00:30:00.000Z',
        cacheLastFullFetchAt: '2026-07-07T00:00:00.000Z',
        dateRepositoryNow: new Date('2026-07-07T00:45:00Z'),
        cachedIssueUrl: 'https://github.com/o/r/issues/801',
        cachedIssueTitle: 'untouched issue',
        cachedIssueItemId:
          'item-untouched-incremental-fetch-field-options-return-value',
        configureProjectItemFetchMock: (params: {
          graphqlProjectItemRepository: ReturnType<
            typeof buildProcessRepository
          >['graphqlProjectItemRepository'];
        }): void => {
          params.graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue(
            { lightItems: [], inconsistencyMessage: null },
          );
        },
      },
    ])(
      '$fetchPathLabel write path: the in-memory return value of getAllIssues reflects a concurrent updateFieldOptions write, not the stale pre-lock project',
      async ({
        projectId,
        oldStatusOptionId,
        newStatusOptionId,
        cacheLastFetchedAt,
        cacheLastFullFetchAt,
        dateRepositoryNow,
        cachedIssueUrl,
        cachedIssueTitle,
        cachedIssueItemId,
        configureProjectItemFetchMock,
      }) => {
        const cacheKey = `allIssues-${projectId}`;
        const oldStatusOptions: FieldOption[] = [
          {
            id: oldStatusOptionId,
            name: 'Old Status',
            color: 'GRAY',
            description: '',
          },
        ];
        const newStatusOptions: FieldOption[] = [
          {
            id: newStatusOptionId,
            name: 'New Status',
            color: 'GREEN',
            description: '',
          },
        ];
        const project: Project = {
          ...buildTestProject(projectId),
          status: {
            name: 'Status',
            fieldId: 'f-status',
            statuses: oldStatusOptions,
          },
        };
        const cache = buildRacyLocalStorageCacheRepository();
        await cache.setSingle(cacheKey, {
          lastFetchedAt: cacheLastFetchedAt,
          lastFullFetchAt: cacheLastFullFetchAt,
          project,
          issues: [
            {
              ...buildCachedIssueRecord(cachedIssueUrl, cachedIssueTitle),
              itemId: cachedIssueItemId,
            },
          ],
          storyIssueUrlByOptionName: {},
          storyOptions: [],
        });

        const {
          repository,
          graphqlProjectItemRepository,
          projectRepository,
          dateRepository,
        } = buildProcessRepository(cache);
        dateRepository.now.mockResolvedValue(dateRepositoryNow);
        projectRepository.getProject.mockImplementation(async () => {
          await wait(80);
          return project;
        });
        configureProjectItemFetchMock({
          graphqlProjectItemRepository,
          cachedIssueUrl,
          cachedIssueTitle,
          cachedIssueItemId,
        });

        const updateFieldOptionsOnceFetchHasStarted =
          async (): Promise<void> => {
            await wait(1);
            await new ProjectIssuesCacheRepository(cache).updateFieldOptions(
              projectId,
              project.status.fieldId,
              newStatusOptions,
            );
          };

        const [getAllIssuesResult] = await Promise.all([
          repository.getAllIssues(projectId),
          updateFieldOptionsOnceFetchHasStarted(),
        ]);

        const returnedStatusOptionIds =
          getAllIssuesResult.project.status.statuses.map((option) => option.id);
        expect(returnedStatusOptionIds).toContain(newStatusOptions[0].id);
        expect(getAllIssuesResult.project.status.statuses).not.toEqual(
          oldStatusOptions,
        );
      },
    );
  });

  describe('appendIssueToProjectCache', () => {
    const newIssue: Issue = {
      nameWithOwner: 'test-org/test-repo',
      number: 99,
      title: 'feature / NewStory',
      state: 'OPEN',
      status: 'Preparation',
      story: 'feature / NewStory',
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      dependedIssueUrls: [],
      completionDate50PercentConfidence: null,
      url: 'https://github.com/test-org/test-repo/issues/99',
      assignees: [],
      labels: ['story'],
      org: 'test-org',
      repo: 'test-repo',
      body: '',
      itemId: 'item-99',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      author: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
    };

    const existingIssue = buildCachedIssueRecord(
      'https://github.com/test-org/test-repo/issues/1',
      'Existing Issue',
    );

    const baseCache = {
      lastFetchedAt: '2026-01-01T00:00:00.000Z',
      lastFullFetchAt: '2026-01-01T00:00:00.000Z',
      project: buildTestProject('proj-cache-test'),
      issues: [existingIssue],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
    };
    const projectWithStoryOptions: Project = {
      ...buildTestProject('proj-cache-test'),
      story: {
        name: 'Story',
        fieldId: 'story-field-id',
        databaseId: 1,
        stories: [
          {
            id: 'new-story-id',
            name: 'feature / NewStory',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow management' },
      },
    };
    const baseCacheWithStoryOptions = {
      ...baseCache,
      project: projectWithStoryOptions,
    };

    it('appends the issue to the cache issues array when cache exists and issue is not present', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(baseCache);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.appendIssueToProjectCache('proj-cache-test', newIssue);

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledTimes(1);
      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        issues: [
          expect.objectContaining({ url: existingIssue.url }),
          expect.objectContaining({ url: newIssue.url, title: newIssue.title }),
        ],
      });
    });

    it('updates storyIssueUrlByOptionName to include the new story issue', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(
        baseCacheWithStoryOptions,
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.appendIssueToProjectCache('proj-cache-test', newIssue);

      const cacheWrite2 =
        localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite2).toMatchObject({
        storyIssueUrlByOptionName: { 'feature / NewStory': newIssue.url },
      });
    });

    it('includes story-labeled issues with null story field in storyIssueUrlByOptionName when title matches a story option name', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      const projectWithStoryOptions: Project = {
        ...buildTestProject('proj-cache-test'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'find-ma-job-id',
              name: 'find ma job',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      const titleMatchIssue: Issue = {
        nameWithOwner: 'test-org/test-repo',
        number: 200,
        title: 'find ma job',
        state: 'OPEN',
        status: 'Preparation',
        story: null,
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        url: 'https://github.com/test-org/test-repo/issues/200',
        assignees: [],
        labels: ['story'],
        org: 'test-org',
        repo: 'test-repo',
        body: '',
        itemId: 'item-200',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
      };
      const cacheWithProject = {
        ...baseCache,
        project: projectWithStoryOptions,
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(cacheWithProject);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.appendIssueToProjectCache(
        'proj-cache-test',
        titleMatchIssue,
      );

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        storyIssueUrlByOptionName: {
          'find ma job': titleMatchIssue.url,
        },
      });
    });

    it('does nothing when the cache is absent', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      localStorageCacheRepository.getSingle.mockResolvedValue(null);

      await repository.appendIssueToProjectCache('proj-cache-test', newIssue);

      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });

    it('does nothing when the issue URL is already present in the cache', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      const cacheWithIssue = {
        ...baseCache,
        issues: [
          existingIssue,
          { ...buildCachedIssueRecord(newIssue.url, newIssue.title) },
        ],
      };
      localStorageCacheRepository.getSingle.mockResolvedValue(cacheWithIssue);

      await repository.appendIssueToProjectCache('proj-cache-test', newIssue);

      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });

    it('resolves storyOptionId from the project story options when the issue carries no storyOptionId but its story name matches an option', async () => {
      const { repository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      const storyOptionId = 'story-option-id-abc';
      const projectWithMatchingStoryOption: Project = {
        ...buildTestProject('proj-cache-test'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: storyOptionId,
              name: 'feature / NewStory',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      const issueWithUnresolvedStoryOptionId: Issue = {
        ...newIssue,
        storyOptionId: undefined,
      };
      localStorageCacheRepository.getSingle.mockResolvedValue({
        ...baseCache,
        project: projectWithMatchingStoryOption,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.appendIssueToProjectCache(
        'proj-cache-test',
        issueWithUnresolvedStoryOptionId,
      );

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        issues: [
          expect.objectContaining({ url: existingIssue.url }),
          expect.objectContaining({
            url: newIssue.url,
            storyOptionId,
          }),
        ],
      });
    });

    const noMatchingStoryOptionCases: { name: string; project: Project }[] = [
      {
        name: 'the project has no story field',
        project: buildTestProject('proj-cache-test'),
      },
      {
        name: 'the story option list is empty',
        project: {
          ...buildTestProject('proj-cache-test'),
          story: {
            name: 'Story',
            fieldId: 'story-field-id',
            databaseId: 1,
            stories: [],
            workflowManagementStory: {
              id: 'wms',
              name: 'workflow management',
            },
          },
        },
      },
      {
        name: 'the story option list has no name match',
        project: {
          ...buildTestProject('proj-cache-test'),
          story: {
            name: 'Story',
            fieldId: 'story-field-id',
            databaseId: 1,
            stories: [
              {
                id: 'unrelated-option-id',
                name: 'feature / UnrelatedStory',
                color: 'BLUE',
                description: '',
              },
            ],
            workflowManagementStory: {
              id: 'wms',
              name: 'workflow management',
            },
          },
        },
      },
    ];

    test.each(noMatchingStoryOptionCases)(
      'leaves storyOptionId unresolved when $name',
      async (tc) => {
        const { repository, localStorageCacheRepository } =
          createApiV3CheerioRestIssueRepository();
        const issueWithUnresolvedStoryOptionId: Issue = {
          ...newIssue,
          storyOptionId: undefined,
        };
        localStorageCacheRepository.getSingle.mockResolvedValue({
          ...baseCache,
          project: tc.project,
        });
        localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

        await repository.appendIssueToProjectCache(
          'proj-cache-test',
          issueWithUnresolvedStoryOptionId,
        );

        const cacheWrite =
          localStorageCacheRepository.setSingle.mock.calls[0][1];
        expect(cacheWrite).toMatchObject({
          issues: [
            expect.objectContaining({ url: existingIssue.url }),
            expect.objectContaining({
              url: newIssue.url,
              storyOptionId: undefined,
            }),
          ],
        });
      },
    );
  });

  describe('appendIssueToProjectCache concurrent writes (hardening lock)', () => {
    it('two concurrent appendIssueToProjectCache calls for the same project but different issues both persist their appended issue in the final on-disk cache', async () => {
      const projectId = 'proj-append-lock-race';
      const cacheKey = `allIssues-${projectId}`;
      const project: Project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/101',
              'Existing Issue',
            ),
            itemId: 'item-append-race-existing',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      const apiV3IssueRepository = mock<ApiV3IssueRepository>();
      const restIssueRepository = mock<RestIssueRepository>();
      const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
      const projectRepository = mock<ProjectRepository>();
      const dateRepository = mock<DateRepository>();
      const localStorageRepository = mock<LocalStorageRepository>();
      const repository = new ApiV3CheerioRestIssueRepository(
        apiV3IssueRepository,
        restIssueRepository,
        graphqlProjectItemRepository,
        cache,
        projectRepository,
        dateRepository,
        localStorageRepository,
        'dummy',
      );
      const issueA = buildIssueArgument(
        'item-append-race-a',
        'https://github.com/o/r/issues/301',
        'Issue A',
      );
      const issueB = buildIssueArgument(
        'item-append-race-b',
        'https://github.com/o/r/issues/302',
        'Issue B',
      );

      await Promise.all([
        repository.appendIssueToProjectCache(projectId, issueA),
        repository.appendIssueToProjectCache(projectId, issueB),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const finalIssueUrls = (finalCache?.issues ?? []).map((i) => i.url);

      expect(finalIssueUrls).toContain(issueA.url);
      expect(finalIssueUrls).toContain(issueB.url);
    });

    it('two concurrent appendIssueToProjectCache calls for the same project and the same issue URL leave exactly one copy of that issue in the final on-disk cache', async () => {
      const projectId = 'proj-append-lock-race-same-url';
      const cacheKey = `allIssues-${projectId}`;
      const project: Project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      await cache.setSingle(cacheKey, {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(
              'https://github.com/o/r/issues/101',
              'Existing Issue',
            ),
            itemId: 'item-append-race-existing',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      const apiV3IssueRepository = mock<ApiV3IssueRepository>();
      const restIssueRepository = mock<RestIssueRepository>();
      const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
      const projectRepository = mock<ProjectRepository>();
      const dateRepository = mock<DateRepository>();
      const localStorageRepository = mock<LocalStorageRepository>();
      const repository = new ApiV3CheerioRestIssueRepository(
        apiV3IssueRepository,
        restIssueRepository,
        graphqlProjectItemRepository,
        cache,
        projectRepository,
        dateRepository,
        localStorageRepository,
        'dummy',
      );
      const sameUrl = 'https://github.com/o/r/issues/303';
      const issueFromProcessA = buildIssueArgument(
        'item-append-race-same-url-a',
        sameUrl,
        'Same Issue (seen by process A)',
      );
      const issueFromProcessB = buildIssueArgument(
        'item-append-race-same-url-b',
        sameUrl,
        'Same Issue (seen by process B)',
      );

      await Promise.all([
        repository.appendIssueToProjectCache(projectId, issueFromProcessA),
        repository.appendIssueToProjectCache(projectId, issueFromProcessB),
      ]);

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const finalIssues = finalCache?.issues ?? [];
      const matchingSameUrlIssues = finalIssues.filter(
        (i) => i.url === sameUrl,
      );

      expect(matchingSameUrlIssues).toHaveLength(1);
      expect(
        finalIssues.some((i) => i.url === 'https://github.com/o/r/issues/101'),
      ).toBe(true);
    });
  });

  describe('removeIssueFromProjectCache', () => {
    const offBoardItemId = 'item-off-board';
    const offBoardIssueUrl = 'https://github.com/o/r/issues/700';
    const remainingItemId = 'item-remaining';
    const remainingIssueUrl = 'https://github.com/o/r/issues/701';

    const seedProjectIssuesCache = async (
      projectId: Project['id'],
    ): Promise<{
      cache: ProjectIssuesCacheDependencies;
      project: Project;
    }> => {
      const project = buildTestProject(projectId);
      const cache = buildRacyLocalStorageCacheRepository();
      await cache.setSingle(`allIssues-${projectId}`, {
        lastFetchedAt: '2026-07-01T00:00:00.000Z',
        lastFullFetchAt: '2026-07-01T00:00:00.000Z',
        project,
        issues: [
          {
            ...buildCachedIssueRecord(offBoardIssueUrl, 'off-board issue'),
            itemId: offBoardItemId,
          },
          {
            ...buildCachedIssueRecord(remainingIssueUrl, 'remaining issue'),
            itemId: remainingItemId,
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      return { cache, project };
    };

    const buildRepositoryReadingOnlyTheCache = (
      cache: ProjectIssuesCacheDependencies,
      project: Project,
    ) => {
      const processRepository = buildProcessRepository(cache);
      processRepository.dateRepository.now.mockResolvedValue(
        new Date('2026-07-01T00:10:00.000Z'),
      );
      processRepository.projectRepository.getProject.mockResolvedValue(project);
      processRepository.graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue(
        { lightItems: [], inconsistencyMessage: null },
      );
      processRepository.graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue(
        [],
      );
      return processRepository;
    };

    it('removes the issue with the given itemId from the on-disk project issues cache and keeps the other cached issues', async () => {
      const projectId = 'proj-remove-from-cache-on-disk';
      const { cache, project } = await seedProjectIssuesCache(projectId);
      const { repository } = buildRepositoryReadingOnlyTheCache(cache, project);

      await repository.removeIssueFromProjectCache(
        projectId,
        buildIssueArgument(offBoardItemId, offBoardIssueUrl, 'off-board issue'),
      );

      const finalCache = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );
      const cachedItemIds = (finalCache?.issues ?? []).map(
        (issue) => issue.itemId,
      );
      expect(cachedItemIds).toEqual([remainingItemId]);
    });

    it('makes later getAllIssues and getAllOpened calls on the same repository instance stop returning the removed issue after an earlier getAllIssues call already returned it', async () => {
      const projectId = 'proj-remove-from-cache-memo';
      const { cache, project } = await seedProjectIssuesCache(projectId);
      const { repository } = buildRepositoryReadingOnlyTheCache(cache, project);
      const issueUrlsBeforeRemoval = (
        await repository.getAllIssues(projectId)
      ).issues.map((issue) => issue.url);

      await repository.removeIssueFromProjectCache(
        projectId,
        buildIssueArgument(offBoardItemId, offBoardIssueUrl, 'off-board issue'),
      );

      const issueUrlsFromGetAllIssuesAfterRemoval = (
        await repository.getAllIssues(projectId)
      ).issues.map((issue) => issue.url);
      const issueUrlsFromGetAllOpenedAfterRemoval = (
        await repository.getAllOpened(project)
      ).map((issue) => issue.url);
      expect(issueUrlsBeforeRemoval).toEqual([
        offBoardIssueUrl,
        remainingIssueUrl,
      ]);
      expect(issueUrlsFromGetAllIssuesAfterRemoval).toEqual([
        remainingIssueUrl,
      ]);
      expect(issueUrlsFromGetAllOpenedAfterRemoval).toEqual([
        remainingIssueUrl,
      ]);
    });
  });

  describe('createNewIssue', () => {
    const newIssueNumber = 99;
    const newIssueUrl = 'https://github.com/o/r/issues/99';
    const existingIssue = buildCachedIssueRecord(
      'https://github.com/o/r/issues/1',
      'Existing Issue',
    );
    const existingStoryIssue = {
      ...buildCachedIssueRecord(
        'https://github.com/o/r/issues/2',
        'feature / OldStory',
      ),
      story: 'feature / OldStory',
      labels: ['story'],
    };
    const baseCache = {
      lastFetchedAt: '2026-01-01T00:00:00.000Z',
      lastFullFetchAt: '2026-01-01T00:00:00.000Z',
      project: buildTestProject('proj-create-test'),
      issues: [existingIssue],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
    };
    const projectWithStoryOptions: Project = {
      ...buildTestProject('proj-create-test'),
      story: {
        name: 'Story',
        fieldId: 'story-field-id',
        databaseId: 1,
        stories: [
          {
            id: 'old-story-id',
            name: 'feature / OldStory',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'new-story-id',
            name: 'feature / NewStory',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow management' },
      },
    };
    const baseCacheWithStoryOptions = {
      ...baseCache,
      project: projectWithStoryOptions,
    };
    const cacheWithNewUrlPresent = {
      ...baseCache,
      issues: [buildCachedIssueRecord(newIssueUrl, 'feature / NewStory')],
    };
    const cacheWithExistingStory = {
      ...baseCache,
      project: projectWithStoryOptions,
      issues: [existingIssue, existingStoryIssue],
      storyIssueUrlByOptionName: {
        'feature / OldStory': 'https://github.com/o/r/issues/2',
      },
    };

    const testCases: {
      name: string;
      cacheValue: unknown;
      projectId: string | undefined;
      storyOptionName: string | undefined;
      expectedSetSingleCalled: boolean;
    }[] = [
      {
        name: 'cache null — no-op',
        cacheValue: null,
        projectId: 'proj-create-test',
        storyOptionName: 'feature / NewStory',
        expectedSetSingleCalled: false,
      },
      {
        name: 'cache exists, URL absent — appends issue and updates storyIssueUrlByOptionName, preserves lastFetchedAt',
        cacheValue: baseCacheWithStoryOptions,
        projectId: 'proj-create-test',
        storyOptionName: 'feature / NewStory',
        expectedSetSingleCalled: true,
      },
      {
        name: 'cache exists, URL already present — no-op',
        cacheValue: cacheWithNewUrlPresent,
        projectId: 'proj-create-test',
        storyOptionName: 'feature / NewStory',
        expectedSetSingleCalled: false,
      },
      {
        name: 'cache exists with existing story issues, new story — appends without affecting existing issues',
        cacheValue: cacheWithExistingStory,
        projectId: 'proj-create-test',
        storyOptionName: 'feature / NewStory',
        expectedSetSingleCalled: true,
      },
      {
        name: 'projectId/storyOptionName not provided — no-op',
        cacheValue: baseCache,
        projectId: undefined,
        storyOptionName: undefined,
        expectedSetSingleCalled: false,
      },
    ];

    test.each(testCases)('$name', async (tc) => {
      const { repository, restIssueRepository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      restIssueRepository.createNewIssue.mockResolvedValue(newIssueNumber);
      localStorageCacheRepository.getSingle.mockResolvedValue(tc.cacheValue);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.createNewIssue(
        'o',
        'r',
        'feature / NewStory',
        'desc',
        [],
        ['story'],
        tc.projectId,
        tc.storyOptionName,
      );

      if (!tc.expectedSetSingleCalled) {
        expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
      } else {
        expect(localStorageCacheRepository.setSingle).toHaveBeenCalledTimes(1);
        expect(
          localStorageCacheRepository.setSingle.mock.calls[0][1],
        ).toMatchObject({
          lastFetchedAt: baseCache.lastFetchedAt,
          lastFullFetchAt: baseCache.lastFullFetchAt,
          storyIssueUrlByOptionName: { 'feature / NewStory': newIssueUrl },
        });
      }
    });

    it('appends the new issue to the issues array when the cache already exists and the URL is absent', async () => {
      const { repository, restIssueRepository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      restIssueRepository.createNewIssue.mockResolvedValue(newIssueNumber);
      localStorageCacheRepository.getSingle.mockResolvedValue(baseCache);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.createNewIssue(
        'o',
        'r',
        'feature / NewStory',
        'desc',
        [],
        ['story'],
        'proj-create-test',
        'feature / NewStory',
      );

      expect(
        localStorageCacheRepository.setSingle.mock.calls[0][1],
      ).toMatchObject({
        issues: [
          expect.objectContaining({ url: existingIssue.url }),
          expect.objectContaining({ url: newIssueUrl }),
        ],
      });
    });

    it('preserves existing issues when appending to a cache that already has issues from another story', async () => {
      const { repository, restIssueRepository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      restIssueRepository.createNewIssue.mockResolvedValue(newIssueNumber);
      localStorageCacheRepository.getSingle.mockResolvedValue(
        cacheWithExistingStory,
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.createNewIssue(
        'o',
        'r',
        'feature / NewStory',
        'desc',
        [],
        ['story'],
        'proj-create-test',
        'feature / NewStory',
      );

      expect(
        localStorageCacheRepository.setSingle.mock.calls[0][1],
      ).toMatchObject({
        issues: [
          expect.objectContaining({ url: existingIssue.url }),
          expect.objectContaining({ url: 'https://github.com/o/r/issues/2' }),
          expect.objectContaining({ url: newIssueUrl }),
        ],
        storyIssueUrlByOptionName: {
          'feature / OldStory': 'https://github.com/o/r/issues/2',
          'feature / NewStory': newIssueUrl,
        },
      });
    });

    it('resolves storyOptionId on the partial issue cache write for a newly created issue with a story pre-selected', async () => {
      const { repository, restIssueRepository, localStorageCacheRepository } =
        createApiV3CheerioRestIssueRepository();
      const storyOptionId = 'story-option-id-abc';
      const projectWithMatchingStoryOption: Project = {
        ...buildTestProject('proj-create-test'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: storyOptionId,
              name: 'feature / NewStory',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      };
      restIssueRepository.createNewIssue.mockResolvedValue(newIssueNumber);
      localStorageCacheRepository.getSingle.mockResolvedValue({
        ...baseCache,
        project: projectWithMatchingStoryOption,
      });
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await repository.createNewIssue(
        'o',
        'r',
        'feature / NewStory',
        'desc',
        [],
        ['story'],
        'proj-create-test',
        'feature / NewStory',
      );

      const cacheWrite = localStorageCacheRepository.setSingle.mock.calls[0][1];
      expect(cacheWrite).toMatchObject({
        issues: [
          expect.objectContaining({ url: existingIssue.url }),
          expect.objectContaining({
            url: newIssueUrl,
            storyOptionId,
          }),
        ],
      });
    });

    it('stores the creation time as the update time of the newly created cached issue so the next getAllIssues keeps the light fetch', async () => {
      const storedRecordsByKey = new Map<string, string>();
      const buildProjectWithNewStoryOption = (): Project => ({
        ...buildTestProject('proj-create-updated-at'),
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [
            {
              id: 'story-option-new-story',
              name: 'feature / NewStory',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow management' },
        },
      });
      const issueCreatedAt = new Date('2026-07-10T00:10:00.000Z');
      const fetchingProcess =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );
      fetchingProcess.dateRepository.now.mockResolvedValue(
        new Date('2026-07-10T00:00:00.000Z'),
      );
      fetchingProcess.projectRepository.getProject.mockResolvedValue(
        buildProjectWithNewStoryOption(),
      );
      fetchingProcess.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
        {
          issues: [buildProjectItem(existingIssue.url, 'Existing Issue')],
          inconsistencyMessage: null,
        },
      );
      const creatingProcess =
        createApiV3CheerioRestIssueRepositoryWithStoredRecords(
          storedRecordsByKey,
        );
      creatingProcess.dateRepository.now.mockResolvedValue(issueCreatedAt);
      creatingProcess.projectRepository.getProject.mockResolvedValue(
        buildProjectWithNewStoryOption(),
      );
      creatingProcess.restIssueRepository.createNewIssue.mockResolvedValue(
        newIssueNumber,
      );
      creatingProcess.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
        {
          issues: [],
          inconsistencyMessage: null,
        },
      );
      creatingProcess.graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue(
        {
          lightItems: [],
          inconsistencyMessage: null,
        },
      );

      await fetchingProcess.repository.getAllIssues('proj-create-updated-at');
      await creatingProcess.repository.createNewIssue(
        'o',
        'r',
        'feature / NewStory',
        'desc',
        [],
        ['story'],
        'proj-create-updated-at',
        'feature / NewStory',
      );
      const result = await creatingProcess.repository.getAllIssues(
        'proj-create-updated-at',
      );

      expect(result.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            url: newIssueUrl,
            createdAt: issueCreatedAt,
            updatedAt: issueCreatedAt,
          }),
        ]),
      );
      expect(
        creatingProcess.graphqlProjectItemRepository.fetchProjectItems,
      ).not.toHaveBeenCalled();
    });
  });

  describe('getIssueByUrl', () => {
    it('returns the cached issue without calling fetchProjectItemByUrl when a fresh cache entry matches the url', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/1';
      const now = new Date('2026-07-07T00:30:00.000Z');
      const lastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt,
          issues: [buildCachedIssueRecord(issueUrl, 'Cached Issue')],
        }),
      );

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result).not.toBeNull();
      expect(result?.url).toBe(issueUrl);
      expect(result?.title).toBe('Cached Issue');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
    });

    it('returns the same found issue as getIssueByUrl for a write pre-read', async () => {
      const { repository, localStorageRepository, dateRepository } =
        createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/1';
      dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:30:00.000Z'),
      );
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json'])
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt: '2026-07-07T00:00:00.000Z',
          issues: [buildCachedIssueRecord(issueUrl, 'Cached Issue')],
        }),
      );

      const issue = await repository.getIssueByUrl(issueUrl);
      const preReadIssue =
        await repository.getIssueByUrlForWritePreRead(issueUrl);

      expect(preReadIssue).toEqual(issue);
    });

    it('bypasses a fresh matching cache entry and reaches fetchProjectItemByUrl when options.bypassCache is true', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/1';
      const now = new Date('2026-07-07T00:30:00.000Z');
      const lastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt,
          issues: [buildCachedIssueRecord(issueUrl, 'Cached Issue')],
        }),
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'Fresh Issue From GraphQL'),
      );

      const result = await repository.getIssueByUrl(issueUrl, {
        bypassCache: true,
      });

      expect(result?.title).toBe('Fresh Issue From GraphQL');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(issueUrl);
      expect(localStorageRepository.listFiles).not.toHaveBeenCalled();
    });

    it('falls back to fetchProjectItemByUrl when the matching cache entry is stale', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/2';
      const now = new Date('2026-07-07T01:01:00.000Z');
      const lastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt,
          issues: [buildCachedIssueRecord(issueUrl, 'Stale Cached Issue')],
        }),
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'Fresh Issue From GraphQL'),
      );

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result?.title).toBe('Fresh Issue From GraphQL');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(issueUrl);
    });

    it('falls back to fetchProjectItemByUrl when no cache entry matches the url', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/3';
      const now = new Date('2026-07-07T00:30:00.000Z');
      const lastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt,
          issues: [
            buildCachedIssueRecord(
              'https://github.com/o/r/issues/99',
              'Other Issue',
            ),
          ],
        }),
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'Issue From GraphQL'),
      );

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result?.title).toBe('Issue From GraphQL');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(issueUrl);
    });

    it('falls back to fetchProjectItemByUrl gracefully when the cache file is malformed', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/4';
      const now = new Date('2026-07-07T00:30:00.000Z');
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue('not valid json{{{');
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'Issue From GraphQL'),
      );

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result?.title).toBe('Issue From GraphQL');
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).toHaveBeenCalledWith(issueUrl);
    });

    it('restores plainCrossRepoIssueReferenceUrls as an empty array when the cached record lacks the field entirely', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/10';
      const now = new Date('2026-07-07T00:30:00.000Z');
      const lastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt,
          issues: [buildCachedIssueRecord(issueUrl, 'Cached Issue No Field')],
        }),
      );

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result).not.toBeNull();
      expect(result?.plainCrossRepoIssueReferenceUrls).toEqual([]);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
    });

    it('restores plainCrossRepoIssueReferenceUrls as an empty array when the cached value is malformed', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/11';
      const now = new Date('2026-07-07T00:30:00.000Z');
      const lastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt,
          issues: [
            {
              ...buildCachedIssueRecord(issueUrl, 'Cached Issue Malformed'),
              plainCrossRepoIssueReferenceUrls: ['ok-url', 123],
            },
          ],
        }),
      );

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result).not.toBeNull();
      expect(result?.plainCrossRepoIssueReferenceUrls).toEqual([]);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
    });

    it('restores a valid plainCrossRepoIssueReferenceUrls string array unchanged', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const issueUrl = 'https://github.com/o/r/issues/12';
      const now = new Date('2026-07-07T00:30:00.000Z');
      const lastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);
      localStorageRepository.listFiles
        .mockReturnValueOnce(['umino'])
        .mockReturnValueOnce(['allIssues-proj1'])
        .mockReturnValueOnce(['latest.json']);
      localStorageRepository.read.mockReturnValue(
        JSON.stringify({
          lastFetchedAt,
          issues: [
            {
              ...buildCachedIssueRecord(issueUrl, 'Cached Issue Valid Field'),
              plainCrossRepoIssueReferenceUrls: [
                'https://github.com/other/repo/issues/5',
              ],
            },
          ],
        }),
      );

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result).not.toBeNull();
      expect(result?.plainCrossRepoIssueReferenceUrls).toEqual([
        'https://github.com/other/repo/issues/5',
      ]);
      expect(
        graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
    });
  });

  describe('addIssueToProject then getIssueByUrl cache update', () => {
    const projectId = 'proj-pending-test';
    const issueUrl = 'https://github.com/o/r/issues/100';

    const testCases: {
      name: string;
      urlInPending: boolean;
      cacheHasProject: boolean;
      freshFetch: boolean;
      expectCacheWrite: boolean;
    }[] = [
      {
        name: 'url in pending + project cache exists + fresh fetch: adds issue to project cache and deletes pending entry',
        urlInPending: true,
        cacheHasProject: true,
        freshFetch: true,
        expectCacheWrite: true,
      },
      {
        name: 'url in pending + project cache is null + fresh fetch: no cache write, no error, deletes pending entry',
        urlInPending: true,
        cacheHasProject: false,
        freshFetch: true,
        expectCacheWrite: false,
      },
      {
        name: 'url not in pending + project cache exists + fresh fetch: no cache update',
        urlInPending: false,
        cacheHasProject: true,
        freshFetch: true,
        expectCacheWrite: false,
      },
      {
        name: 'url in pending + project cache exists + cache hit: deletes pending entry, no cache write',
        urlInPending: true,
        cacheHasProject: true,
        freshFetch: false,
        expectCacheWrite: false,
      },
    ];

    test.each(testCases)('$name', async (tc) => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();

      const now = new Date('2026-07-07T00:30:00.000Z');
      const freshLastFetchedAt = '2026-07-07T00:00:00.000Z';
      dateRepository.now.mockResolvedValue(now);

      const existingCacheIssue = buildCachedIssueRecord(
        'https://github.com/o/r/issues/1',
        'Existing Issue',
      );

      const projectCacheValue = tc.cacheHasProject
        ? {
            lastFetchedAt: freshLastFetchedAt,
            lastFullFetchAt: freshLastFetchedAt,
            project: buildTestProject(projectId),
            issues: [existingCacheIssue],
            storyIssueUrlByOptionName: {},
            storyOptions: [],
          }
        : null;

      if (tc.freshFetch) {
        localStorageRepository.listFiles.mockReturnValue([]);
      } else {
        localStorageRepository.listFiles
          .mockReturnValueOnce(['umino'])
          .mockReturnValueOnce([`allIssues-${projectId}`])
          .mockReturnValueOnce(['latest.json']);
        localStorageRepository.read.mockReturnValue(
          JSON.stringify({
            lastFetchedAt: freshLastFetchedAt,
            issues: [buildCachedIssueRecord(issueUrl, 'Cached Issue')],
          }),
        );
      }

      localStorageCacheRepository.getSingle.mockResolvedValue(
        projectCacheValue,
      );
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      graphqlProjectItemRepository.addIssueToProject.mockResolvedValue(
        'new-item-id',
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'Fresh Issue'),
      );

      if (tc.urlInPending) {
        await repository.addIssueToProject(
          buildTestProject(projectId),
          issueUrl,
        );
        localStorageCacheRepository.setSingle.mockClear();
      }

      const result = await repository.getIssueByUrl(issueUrl);

      expect(result).not.toBeNull();

      if (tc.expectCacheWrite) {
        expect(localStorageCacheRepository.setSingle).toHaveBeenCalledTimes(1);
        const cacheValue =
          localStorageCacheRepository.setSingle.mock.calls[0][1];
        expect(JSON.stringify(cacheValue)).toContain(`"url":"${issueUrl}"`);
      } else {
        expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
      }
    });

    it('does not record pending entry when addIssueToProject throws', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        localStorageRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();

      dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:30:00.000Z'),
      );
      graphqlProjectItemRepository.addIssueToProject.mockRejectedValue(
        new Error('network error'),
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'Fresh Issue'),
      );
      localStorageRepository.listFiles.mockReturnValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue(undefined);

      await expect(
        repository.addIssueToProject(buildTestProject(projectId), issueUrl),
      ).rejects.toThrow('network error');

      await repository.getIssueByUrl(issueUrl);

      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });
  });

  describe('updateBranch', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should return true when the API responds with 202', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Accepted' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.updateBranch(
        'https://github.com/example-org/example-repo/pull/1909',
      );

      expect(result).toBe(true);
    });

    it('should return false when the API responds with 422', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Unprocessable Entity' }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.updateBranch(
        'https://github.com/example-org/example-repo/pull/1909',
      );

      expect(result).toBe(false);
    });

    it('should return false and emit a console.warn rather than throw when GitHub responds with 500', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Internal Server Error', {
          status: 500,
          statusText: 'Internal Server Error',
        }),
      );
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = await repository.updateBranch(
        'https://github.com/example-org/example-repo/pull/1909',
      );

      expect(result).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'transient error updating branch for PR https://github.com/example-org/example-repo/pull/1909',
        ),
      );
    });

    it('throws a plain Error, not GitHubRateLimitError, when the API responds with a non-rate-limited, non-422, sub-500 status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Resource not accessible by integration',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.updateBranch(
        'https://github.com/example-org/example-repo/pull/1909',
      );

      await expect(result).rejects.toThrow(/Failed to update branch for PR/);
      await expect(result).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.updateBranch(
          'https://github.com/example-org/example-repo/pull/1909',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('deletePullRequestBranch', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should resolve without throwing when the API responds with 204', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const { repository } = createApiV3CheerioRestIssueRepository();
      await repository.deletePullRequestBranch(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'feature/x',
      );

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/git/refs/heads/feature%2Fx',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });

    it('should resolve without throwing when the API responds with 422 (branch already deleted)', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Reference does not exist' }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      await expect(
        repository.deletePullRequestBranch(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'feature/x',
        ),
      ).resolves.toBeUndefined();
    });

    it('throws a plain Error, not GitHubRateLimitError, when the API responds with a non-rate-limited, non-422 status', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Resource not accessible by integration',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();
      const result = repository.deletePullRequestBranch(
        'https://github.com/HiromiShikata/test-repository/pull/42',
        'feature/x',
      );

      await expect(result).rejects.toThrow(/Failed to delete branch/);
      await expect(result).rejects.not.toBeInstanceOf(GitHubRateLimitError);
    });

    it('throws GitHubRateLimitError, not a generic Error, when rate-limited with a future reset', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        }),
      );

      const { repository } = createApiV3CheerioRestIssueRepository();

      await expect(
        repository.deletePullRequestBranch(
          'https://github.com/HiromiShikata/test-repository/pull/42',
          'feature/x',
        ),
      ).rejects.toThrow(GitHubRateLimitError);
    });
  });

  describe('updateStatus stale project item handling', () => {
    it('removes the stale item from the cache and clears the memo when updateProjectField fails with "Could not resolve to a node"', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('proj-1');
      const staleIssue: Issue = {
        nameWithOwner: 'o/r',
        url: 'https://github.com/o/r/issues/1',
        title: 'stale',
        number: 1,
        state: 'OPEN',
        labels: [],
        assignees: [],
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        status: 'Done',
        story: null,
        org: 'o',
        repo: 'r',
        body: '',
        itemId: 'PVTI_lAHOAGJHa84AFWnrzg64iA4',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2026-01-01'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        isRepoArchived: false,
        stateReason: null,
      };
      const cachedData = {
        lastFetchedAt: '2026-09-14T16:15:00.000Z',
        lastFullFetchAt: '2026-09-14T16:00:00.000Z',
        project,
        issues: [{ ...staleIssue, updatedAt: '2026-01-01T00:00:00.000Z' }],
      };
      dateRepository.now.mockResolvedValue(
        new Date('2026-09-14T16:18:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedData);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error(
          `Could not resolve to a node with the global id of 'PVTI_lAHOAGJHa84AFWnrzg64iA4'.`,
        ),
      );
      await repository.getAllIssues('proj-1');

      await expect(
        repository.updateStatus(project, staleIssue, 'awaiting-status-id'),
      ).rejects.toThrow(StaleProjectItemError);

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ issues: [] }),
      );
    });

    it('throws the original error when updateProjectField fails with an unrelated error', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('proj-2');
      const issue: Issue = {
        nameWithOwner: 'o/r',
        url: 'https://github.com/o/r/issues/5',
        title: 'issue',
        number: 5,
        state: 'OPEN',
        labels: [],
        assignees: [],
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        status: null,
        story: null,
        org: 'o',
        repo: 'r',
        body: '',
        itemId: 'item-5',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2026-01-01'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        isRepoArchived: false,
        stateReason: null,
      };
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error('Network timeout'),
      );

      await expect(
        repository.updateStatus(project, issue, 'status-id'),
      ).rejects.toThrow('Network timeout');
    });
  });

  describe('clearProjectField stale project item handling', () => {
    it('removes the stale item from the cache and throws StaleProjectItemError when clearProjectField fails with "Could not resolve to a node"', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('proj-clear-stale');
      const staleIssue = buildStaleItemTestIssue(
        'PVTI_clear_stale_1',
        'https://github.com/o/r/issues/11',
      );
      const cachedData = {
        lastFetchedAt: '2026-09-14T16:15:00.000Z',
        lastFullFetchAt: '2026-09-14T16:00:00.000Z',
        project,
        issues: [{ ...staleIssue, updatedAt: '2026-01-01T00:00:00.000Z' }],
      };
      dateRepository.now.mockResolvedValue(
        new Date('2026-09-14T16:18:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedData);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.clearProjectField.mockRejectedValue(
        new Error(
          `Could not resolve to a node with the global id of '${staleIssue.itemId}'.`,
        ),
      );
      await repository.getAllIssues('proj-clear-stale');

      await expect(
        repository.clearProjectField(project, 'some-field-id', staleIssue),
      ).rejects.toThrow(StaleProjectItemError);

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ issues: [] }),
      );
    });

    it.each([
      ['a FORBIDDEN message', new Error('FORBIDDEN')],
      ['an unrelated error message', new Error('Network timeout')],
      ['a non-Error thrown value', 'raw string failure'],
    ])(
      'rethrows unchanged with no cache eviction when clearProjectField fails with %s',
      async (_label, thrown) => {
        const {
          repository,
          graphqlProjectItemRepository,
          localStorageCacheRepository,
        } = createApiV3CheerioRestIssueRepository();
        const project = buildTestProject('proj-clear-other');
        const issue = buildStaleItemTestIssue(
          'item-clear-other',
          'https://github.com/o/r/issues/12',
        );
        graphqlProjectItemRepository.clearProjectField.mockRejectedValue(
          thrown,
        );

        await expect(
          repository.clearProjectField(project, 'some-field-id', issue),
        ).rejects.toBe(thrown);

        expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
      },
    );
  });

  describe('updateProjectTextField stale project item handling', () => {
    it('removes the stale item from the cache and throws StaleProjectItemError when updateProjectTextField fails with "Could not resolve to a node"', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('proj-text-stale');
      const staleIssue = buildStaleItemTestIssue(
        'PVTI_text_stale_1',
        'https://github.com/o/r/issues/21',
      );
      const cachedData = {
        lastFetchedAt: '2026-09-14T16:15:00.000Z',
        lastFullFetchAt: '2026-09-14T16:00:00.000Z',
        project,
        issues: [{ ...staleIssue, updatedAt: '2026-01-01T00:00:00.000Z' }],
      };
      dateRepository.now.mockResolvedValue(
        new Date('2026-09-14T16:18:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedData);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectTextField.mockRejectedValue(
        new Error(
          `Could not resolve to a node with the global id of '${staleIssue.itemId}'.`,
        ),
      );
      await repository.getAllIssues('proj-text-stale');

      await expect(
        repository.updateProjectTextField(
          project,
          'some-field-id',
          staleIssue,
          'text-value',
        ),
      ).rejects.toThrow(StaleProjectItemError);

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ issues: [] }),
      );
    });

    it.each([
      ['a FORBIDDEN message', new Error('FORBIDDEN')],
      ['an unrelated error message', new Error('Network timeout')],
      ['a non-Error thrown value', 'raw string failure'],
    ])(
      'rethrows unchanged with no cache eviction when updateProjectTextField fails with %s',
      async (_label, thrown) => {
        const {
          repository,
          graphqlProjectItemRepository,
          localStorageCacheRepository,
        } = createApiV3CheerioRestIssueRepository();
        const project = buildTestProject('proj-text-other');
        const issue = buildStaleItemTestIssue(
          'item-text-other',
          'https://github.com/o/r/issues/22',
        );
        graphqlProjectItemRepository.updateProjectTextField.mockRejectedValue(
          thrown,
        );

        await expect(
          repository.updateProjectTextField(
            project,
            'some-field-id',
            issue,
            'text-value',
          ),
        ).rejects.toBe(thrown);

        expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
      },
    );
  });

  describe('updateStory stale project item handling', () => {
    const storyProjectForStaleTest: Project & {
      story: NonNullable<Project['story']>;
    } = {
      ...buildTestProject('proj-story-stale'),
      story: {
        name: 'Story',
        fieldId: 'story-field-id-stale',
        databaseId: 1,
        stories: [
          {
            id: 'story-opt-a',
            name: 'regular / workflow improvement',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow management' },
      },
    };

    it('removes the stale item from the cache and throws StaleProjectItemError when updateStory fails with "Could not resolve to a node"', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const staleIssue = buildStaleItemTestIssue(
        'PVTI_story_stale_1',
        'https://github.com/o/r/issues/31',
      );
      const cachedData = {
        lastFetchedAt: '2026-09-14T16:15:00.000Z',
        lastFullFetchAt: '2026-09-14T16:00:00.000Z',
        project: storyProjectForStaleTest,
        issues: [{ ...staleIssue, updatedAt: '2026-01-01T00:00:00.000Z' }],
      };
      dateRepository.now.mockResolvedValue(
        new Date('2026-09-14T16:18:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedData);
      projectRepository.getProject.mockResolvedValue(storyProjectForStaleTest);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error(
          `Could not resolve to a node with the global id of '${staleIssue.itemId}'.`,
        ),
      );
      await repository.getAllIssues('proj-story-stale');

      await expect(
        repository.updateStory(
          storyProjectForStaleTest,
          staleIssue,
          'story-opt-a',
        ),
      ).rejects.toThrow(StaleProjectItemError);

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ issues: [] }),
      );
    });

    it.each([
      ['a FORBIDDEN message', new Error('FORBIDDEN')],
      ['an unrelated error message', new Error('Network timeout')],
      ['a non-Error thrown value', 'raw string failure'],
    ])(
      'rethrows unchanged with no cache eviction when updateStory fails with %s',
      async (_label, thrown) => {
        const {
          repository,
          graphqlProjectItemRepository,
          localStorageCacheRepository,
        } = createApiV3CheerioRestIssueRepository();
        const issue = buildStaleItemTestIssue(
          'item-story-other',
          'https://github.com/o/r/issues/32',
        );
        graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
          thrown,
        );

        await expect(
          repository.updateStory(
            storyProjectForStaleTest,
            issue,
            'story-opt-a',
          ),
        ).rejects.toBe(thrown);

        expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
      },
    );
  });

  describe('updateStoryByProjectItemId stale project item handling', () => {
    const storyProjectForByProjectItemIdStaleTest: Project & {
      story: NonNullable<Project['story']>;
    } = {
      ...buildTestProject('proj-story-by-item-id-stale'),
      story: {
        name: 'Story',
        fieldId: 'story-field-id-by-item-id-stale',
        databaseId: 1,
        stories: [
          {
            id: 'story-opt-by-item-id',
            name: 'regular / workflow improvement',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow management' },
      },
    };

    it.each([
      [
        'Could not resolve to a node with the global id',
        `Could not resolve to a node with the global id of 'PVTI_by_item_id_stale_1'.`,
      ],
      [
        'The item does not exist in the project',
        'The item does not exist in the project.',
      ],
    ])(
      'throws StaleProjectItemError when updateProjectField fails with "%s"',
      async (_label, message) => {
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        graphqlProjectItemRepository.updateProjectField.mockRejectedValueOnce(
          new Error(message),
        );

        await expect(
          repository.updateStoryByProjectItemId(
            storyProjectForByProjectItemIdStaleTest,
            'PVTI_by_item_id_stale_1',
            'story-opt-by-item-id',
          ),
        ).rejects.toThrow(StaleProjectItemError);
      },
    );

    it('rethrows the original error unchanged when updateProjectField fails with an unrelated error', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const unrelatedError = new Error('distinctive-unrelated-failure-9f2b');
      graphqlProjectItemRepository.updateProjectField.mockRejectedValueOnce(
        unrelatedError,
      );

      await expect(
        repository.updateStoryByProjectItemId(
          storyProjectForByProjectItemIdStaleTest,
          'item-by-item-id-other',
          'story-opt-by-item-id',
        ),
      ).rejects.toBe(unrelatedError);
    });
  });

  describe('updateStatus stale project item handling for "item does not exist" message', () => {
    it('removes the stale item from the cache and clears the memo when updateProjectField fails with "The item does not exist in the project"', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('proj-item-does-not-exist');
      const staleIssue = buildStaleItemTestIssue(
        'PVTI_item_does_not_exist_1',
        'https://github.com/o/r/issues/61',
      );
      const cachedData = {
        lastFetchedAt: '2026-09-14T16:15:00.000Z',
        lastFullFetchAt: '2026-09-14T16:00:00.000Z',
        project,
        issues: [{ ...staleIssue, updatedAt: '2026-01-01T00:00:00.000Z' }],
      };
      dateRepository.now.mockResolvedValue(
        new Date('2026-09-14T16:18:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedData);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error('The item does not exist in the project'),
      );
      await repository.getAllIssues('proj-item-does-not-exist');

      await expect(
        repository.updateStatus(project, staleIssue, 'awaiting-status-id'),
      ).rejects.toThrow(StaleProjectItemError);

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ issues: [] }),
      );
    });

    it('removes the stale item from the cache and clears the memo when updateProjectField fails with the realistic wrapped "item does not exist" message', async () => {
      const {
        repository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
      } = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('proj-item-does-not-exist-wrapped');
      const staleIssue = buildStaleItemTestIssue(
        'PVTI_item_does_not_exist_wrapped_1',
        'https://github.com/o/r/issues/62',
      );
      const cachedData = {
        lastFetchedAt: '2026-09-14T16:15:00.000Z',
        lastFullFetchAt: '2026-09-14T16:00:00.000Z',
        project,
        issues: [{ ...staleIssue, updatedAt: '2026-01-01T00:00:00.000Z' }],
      };
      dateRepository.now.mockResolvedValue(
        new Date('2026-09-14T16:18:00.000Z'),
      );
      localStorageCacheRepository.getSingle.mockResolvedValue(cachedData);
      projectRepository.getProject.mockResolvedValue(project);
      graphqlProjectItemRepository.fetchProjectItemsLight.mockResolvedValue({
        lightItems: [],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue([]);
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error(
          'updateProjectField failed: projectId=proj-x, fieldId=field-x, itemId=item-x, value={}\nThe item does not exist in the project',
        ),
      );
      await repository.getAllIssues('proj-item-does-not-exist-wrapped');

      await expect(
        repository.updateStatus(project, staleIssue, 'awaiting-status-id'),
      ).rejects.toThrow(StaleProjectItemError);

      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ issues: [] }),
      );
    });
  });

  describe('updateNextActionHour stale project item handling', () => {
    const buildNextActionHourProject = (
      id: string,
    ): Project & {
      nextActionHour: NonNullable<Project['nextActionHour']>;
    } => ({
      ...buildTestProject(id),
      nextActionHour: {
        name: 'Next Action Hour',
        fieldId: 'f-next-action-hour',
        options: [],
      },
    });

    it.each([
      [
        'a "Could not resolve to a node" message',
        new Error(
          `Could not resolve to a node with the global id of 'PVTI_hour_1'.`,
        ),
      ],
      [
        'a "The item does not exist in the project" message',
        new Error('The item does not exist in the project'),
      ],
    ])(
      'throws StaleProjectItemError when the internal updateProjectField call fails with %s',
      async (_label, thrown) => {
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        const project = buildNextActionHourProject('proj-hour-stale');
        const issue = buildStaleItemTestIssue(
          'PVTI_hour_1',
          'https://github.com/o/r/issues/71',
        );
        graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
          thrown,
        );

        await expect(
          repository.updateNextActionHour(project, issue, 9),
        ).rejects.toThrow(StaleProjectItemError);
      },
    );

    it('rethrows unchanged when the internal updateProjectField call fails with an unrelated error', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const project = buildNextActionHourProject('proj-hour-other');
      const issue = buildStaleItemTestIssue(
        'item-hour-other',
        'https://github.com/o/r/issues/72',
      );
      const thrown = new Error('Network timeout');
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(thrown);

      await expect(
        repository.updateNextActionHour(project, issue, 9),
      ).rejects.toBe(thrown);
    });

    it('throws StaleProjectItemError when the internal updateProjectField call fails with the realistic wrapped "item does not exist" message', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const project = buildNextActionHourProject('proj-hour-wrapped');
      const issue = buildStaleItemTestIssue(
        'item-hour-wrapped',
        'https://github.com/o/r/issues/73',
      );
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error(
          'updateProjectField failed: projectId=proj-x, fieldId=field-x, itemId=item-x, value={}\nThe item does not exist in the project',
        ),
      );

      await expect(
        repository.updateNextActionHour(project, issue, 9),
      ).rejects.toThrow(StaleProjectItemError);
    });
  });

  describe('updateNextActionDate stale project item handling', () => {
    const buildNextActionDateProject = (id: string): Project => ({
      ...buildTestProject(id),
      nextActionDate: {
        name: 'Next Action Date',
        fieldId: 'f-next-action-date',
      },
      nextActionHour: {
        name: 'Next Action Hour',
        fieldId: 'f-next-action-hour',
        options: [],
      },
    });

    it.each([
      [
        'a "Could not resolve to a node" message',
        new Error(
          `Could not resolve to a node with the global id of 'PVTI_date_1'.`,
        ),
      ],
      [
        'a "The item does not exist in the project" message',
        new Error('The item does not exist in the project'),
      ],
    ])(
      'throws StaleProjectItemError when the internal updateProjectField call fails with %s',
      async (_label, thrown) => {
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        const project = buildNextActionDateProject('proj-date-stale');
        graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
          thrown,
        );

        await expect(
          repository.updateNextActionDate(
            'https://github.com/o/r/issues/81',
            project,
            new Date('2026-02-01'),
            'PVTI_date_1',
          ),
        ).rejects.toThrow(StaleProjectItemError);
      },
    );

    it('rethrows unchanged when the internal updateProjectField call fails with an unrelated error', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const project = buildNextActionDateProject('proj-date-other');
      const thrown = new Error('Network timeout');
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(thrown);

      await expect(
        repository.updateNextActionDate(
          'https://github.com/o/r/issues/82',
          project,
          new Date('2026-02-01'),
          'item-date-other',
        ),
      ).rejects.toBe(thrown);
    });

    it('throws StaleProjectItemError when the internal updateProjectField call fails with the realistic wrapped "item does not exist" message', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const project = buildNextActionDateProject('proj-date-wrapped');
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error(
          'updateProjectField failed: projectId=proj-x, fieldId=field-x, itemId=item-x, value={}\nThe item does not exist in the project',
        ),
      );

      await expect(
        repository.updateNextActionDate(
          'https://github.com/o/r/issues/83',
          project,
          new Date('2026-02-01'),
          'item-date-wrapped',
        ),
      ).rejects.toThrow(StaleProjectItemError);
    });
  });

  describe('setIssueAgentField stale project item handling', () => {
    const buildAgentProject = (id: string): Project => ({
      ...buildTestProject(id),
      agent: { name: 'Agent', fieldId: 'f-agent', options: [] },
    });

    it.each([
      [
        'a "Could not resolve to a node" message',
        new Error(
          `Could not resolve to a node with the global id of 'item-agent-1'.`,
        ),
      ],
      [
        'a "The item does not exist in the project" message',
        new Error('The item does not exist in the project'),
      ],
    ])(
      'throws StaleProjectItemError when the internal updateProjectField call fails with %s',
      async (_label, thrown) => {
        const { repository, graphqlProjectItemRepository } =
          createApiV3CheerioRestIssueRepository();
        const project = buildAgentProject('proj-agent-stale');
        const issueUrl = 'https://github.com/o/r/issues/91';
        graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
          buildProjectItem(issueUrl, 'issue-91'),
        );
        graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
          thrown,
        );

        await expect(
          repository.setIssueAgentField(issueUrl, project, 'agent-opt-1'),
        ).rejects.toThrow(StaleProjectItemError);
      },
    );

    it('rethrows unchanged when the internal updateProjectField call fails with an unrelated error', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const project = buildAgentProject('proj-agent-other');
      const issueUrl = 'https://github.com/o/r/issues/92';
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'issue-92'),
      );
      const thrown = new Error('Network timeout');
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(thrown);

      await expect(
        repository.setIssueAgentField(issueUrl, project, 'agent-opt-1'),
      ).rejects.toBe(thrown);
    });

    it('throws StaleProjectItemError when the internal updateProjectField call fails with the realistic wrapped "item does not exist" message', async () => {
      const { repository, graphqlProjectItemRepository } =
        createApiV3CheerioRestIssueRepository();
      const project = buildAgentProject('proj-agent-wrapped');
      const issueUrl = 'https://github.com/o/r/issues/93';
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
        buildProjectItem(issueUrl, 'issue-93'),
      );
      graphqlProjectItemRepository.updateProjectField.mockRejectedValue(
        new Error(
          'updateProjectField failed: projectId=proj-x, fieldId=field-x, itemId=item-x, value={}\nThe item does not exist in the project',
        ),
      );

      await expect(
        repository.setIssueAgentField(issueUrl, project, 'agent-opt-1'),
      ).rejects.toThrow(StaleProjectItemError);
    });
  });

  describe('later reads after single-item row-control writes', () => {
    const projectWithRowControlFields: Project = {
      ...buildTestProject('proj-row'),
      story: {
        name: 'Story',
        fieldId: 'f-story',
        databaseId: 2,
        stories: [
          {
            id: 'story-new',
            name: 'New Story',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'workflow', name: 'Workflow' },
      },
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL separated by comma',
        fieldId: 'f-depended',
      },
      nextActionDate: { name: 'Next Action Date', fieldId: 'f-date' },
      nextActionHour: {
        name: 'Next Action Hour',
        fieldId: 'f-hour',
        options: [],
      },
    };
    const setUpWithOneItem = async () => {
      const created = createApiV3CheerioRestIssueRepository();
      const { repository, graphqlProjectItemRepository } = created;
      created.localStorageCacheRepository.getSingle.mockResolvedValue(null);
      created.localStorageCacheRepository.setSingle.mockResolvedValue();
      created.projectRepository.getProject.mockResolvedValue(
        projectWithRowControlFields,
      );
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem('https://github.com/o/r/issues/1', 'Issue 1'),
            id: 'item-row',
            customFields: [
              { name: 'Story', value: 'Old Story' },
              {
                name: 'Depended Issue URL separated by comma',
                value: 'https://github.com/o/r/issues/2',
              },
              { name: 'Next Action Date', value: '2026-06-20' },
              { name: 'Next Action Hour', value: '9' },
            ],
          },
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();
      graphqlProjectItemRepository.clearProjectField.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      const first = await repository.getAllIssues('proj-row');
      created.localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: projectWithRowControlFields,
        issues: first.issues,
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      });
      return { ...created, issue: first.issues[0] };
    };

    it('replaces the depended issue URLs in the later reads', async () => {
      const { repository, graphqlProjectItemRepository, issue } =
        await setUpWithOneItem();
      expect(issue.dependedIssueUrls).toEqual([
        'https://github.com/o/r/issues/2',
      ]);

      await repository.replaceDependedIssueUrlField(
        projectWithRowControlFields,
        issue,
        'https://github.com/o/r/issues/5',
      );

      expect(
        graphqlProjectItemRepository.updateProjectTextField,
      ).toHaveBeenCalledTimes(1);
      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].dependedIssueUrls).toEqual([
        'https://github.com/o/r/issues/5',
      ]);
    });

    it('clears the depended issue URLs in the later reads when replaced with null', async () => {
      const { repository, issue } = await setUpWithOneItem();

      await repository.replaceDependedIssueUrlField(
        projectWithRowControlFields,
        issue,
        null,
      );

      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].dependedIssueUrls).toEqual([]);
    });

    it.each([
      {
        name: 'replace depended issue URL with null',
        run: (repository: ApiV3CheerioRestIssueRepository, issue: Issue) =>
          repository.replaceDependedIssueUrlField(
            projectWithRowControlFields,
            issue,
            null,
          ),
        expected: { dependedIssueUrls: [] },
      },
      {
        name: 'clear depended issue URL field directly',
        run: (repository: ApiV3CheerioRestIssueRepository, issue: Issue) =>
          repository.clearProjectField(
            projectWithRowControlFields,
            'f-depended',
            issue,
          ),
        expected: { dependedIssueUrls: [] },
      },
      {
        name: 'clear next action date field',
        run: (repository: ApiV3CheerioRestIssueRepository, issue: Issue) =>
          repository.clearProjectField(
            projectWithRowControlFields,
            'f-date',
            issue,
          ),
        expected: { nextActionDate: null },
      },
      {
        name: 'clear next action hour field',
        run: (repository: ApiV3CheerioRestIssueRepository, issue: Issue) =>
          repository.clearProjectField(
            projectWithRowControlFields,
            'f-hour',
            issue,
          ),
        expected: { nextActionHour: null },
      },
    ])(
      'updates later-read cache and returns skipped when GraphQL clear is skipped: $name',
      async ({ run, expected }) => {
        const {
          repository,
          graphqlProjectItemRepository,
          localStorageCacheRepository,
        } = await setUpWithOneItem();
        graphqlProjectItemRepository.clearProjectField.mockResolvedValue(
          'skipped',
        );

        await expect(
          run(
            repository,
            (await repository.getAllIssues('proj-row')).issues[0],
          ),
        ).resolves.toBe('skipped');

        const later = await repository.getAllIssues('proj-row');
        expect(later.issues[0]).toMatchObject(expected);
        expect(localStorageCacheRepository.setSingle).toHaveBeenCalled();
      },
    );

    it('updates the depended issue URL later-read cache and returns skipped when update is skipped', async () => {
      const { repository, graphqlProjectItemRepository, issue } =
        await setUpWithOneItem();
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue(
        'skipped',
      );

      await expect(
        repository.replaceDependedIssueUrlField(
          projectWithRowControlFields,
          issue,
          'https://github.com/o/r/issues/5',
        ),
      ).resolves.toBe('skipped');

      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].dependedIssueUrls).toEqual([
        'https://github.com/o/r/issues/5',
      ]);
    });

    it('updates the text field later-read cache and returns skipped when update is skipped', async () => {
      const { repository, graphqlProjectItemRepository, issue } =
        await setUpWithOneItem();
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue(
        'skipped',
      );

      await expect(
        repository.updateProjectTextField(
          projectWithRowControlFields,
          'f-depended',
          issue,
          'https://github.com/o/r/issues/6',
        ),
      ).resolves.toBe('skipped');

      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].dependedIssueUrls).toEqual([
        'https://github.com/o/r/issues/6',
      ]);
    });

    const skippedWriteCases = [
      {
        name: 'story',
        target: { story: 'New Story' },
        run: (
          repository: ApiV3CheerioRestIssueRepository,
          issue: Issue,
          cacheRefusedWrite?: boolean,
        ) =>
          invokeWriteWithCacheRefusedWrite(repository.updateStory, repository, [
            projectWithRowControlFields,
            issue,
            'story-new',
            ...(cacheRefusedWrite === undefined ? [] : [cacheRefusedWrite]),
          ]),
      },
      {
        name: 'next action date',
        target: { nextActionDate: new Date('2026-07-01T00:00:00.000Z') },
        run: (
          repository: ApiV3CheerioRestIssueRepository,
          issue: Issue,
          cacheRefusedWrite?: boolean,
        ) =>
          invokeWriteWithCacheRefusedWrite(
            repository.updateNextActionDate,
            repository,
            [
              issue.url,
              projectWithRowControlFields,
              new Date('2026-07-01T00:00:00.000Z'),
              issue.itemId,
              ...(cacheRefusedWrite === undefined ? [] : [cacheRefusedWrite]),
            ],
          ),
      },
      {
        name: 'next action hour',
        target: { nextActionHour: 14 },
        run: (
          repository: ApiV3CheerioRestIssueRepository,
          issue: Issue,
          cacheRefusedWrite?: boolean,
        ) =>
          invokeWriteWithCacheRefusedWrite(
            repository.updateNextActionHour,
            repository,
            [
              projectWithRowControlFields,
              issue,
              14,
              ...(cacheRefusedWrite === undefined ? [] : [cacheRefusedWrite]),
            ],
          ),
      },
      {
        name: 'depended issue clear',
        target: { dependedIssueUrls: [] },
        run: (
          repository: ApiV3CheerioRestIssueRepository,
          issue: Issue,
          cacheRefusedWrite?: boolean,
        ) =>
          invokeWriteWithCacheRefusedWrite(
            repository.clearProjectField,
            repository,
            [
              projectWithRowControlFields,
              'f-depended',
              issue,
              ...(cacheRefusedWrite === undefined ? [] : [cacheRefusedWrite]),
            ],
          ),
      },
      {
        name: 'depended issue set',
        target: {
          dependedIssueUrls: ['https://github.com/o/r/issues/6'],
        },
        run: (
          repository: ApiV3CheerioRestIssueRepository,
          issue: Issue,
          cacheRefusedWrite?: boolean,
        ) =>
          invokeWriteWithCacheRefusedWrite(
            repository.updateProjectTextField,
            repository,
            [
              projectWithRowControlFields,
              'f-depended',
              issue,
              'https://github.com/o/r/issues/6',
              ...(cacheRefusedWrite === undefined ? [] : [cacheRefusedWrite]),
            ],
          ),
      },
    ];

    it.each(skippedWriteCases)(
      'caches the refused $name write by default and returns skipped',
      async ({ run, target }) => {
        const { repository, graphqlProjectItemRepository } =
          await setUpWithOneItem();
        graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
          'skipped',
        );
        graphqlProjectItemRepository.clearProjectField.mockResolvedValue(
          'skipped',
        );
        graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue(
          'skipped',
        );

        await expect(
          run(
            repository,
            (await repository.getAllIssues('proj-row')).issues[0],
          ),
        ).resolves.toBe('skipped');

        const later = await repository.getAllIssues('proj-row');
        expect(later.issues[0]).toMatchObject(target);
      },
    );

    it.each(skippedWriteCases)(
      'does not cache the refused $name write when cacheRefusedWrite is false',
      async ({ run, target }) => {
        const { repository, graphqlProjectItemRepository } =
          await setUpWithOneItem();
        graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
          'skipped',
        );
        graphqlProjectItemRepository.clearProjectField.mockResolvedValue(
          'skipped',
        );
        graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue(
          'skipped',
        );

        await expect(
          run(
            repository,
            (await repository.getAllIssues('proj-row')).issues[0],
            false,
          ),
        ).resolves.toBe('skipped');

        const later = await repository.getAllIssues('proj-row');
        expect(later.issues[0]).not.toMatchObject(target);
      },
    );

    it('sets the next action date in the later reads', async () => {
      const { repository, issue } = await setUpWithOneItem();

      await repository.updateNextActionDate(
        issue.url,
        projectWithRowControlFields,
        new Date('2026-07-01T00:00:00.000Z'),
        'item-row',
      );

      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].nextActionDate).toEqual(
        new Date('2026-07-01T00:00:00.000Z'),
      );
    });

    it('clears the next action date in the later reads when the date field is cleared', async () => {
      const { repository, issue } = await setUpWithOneItem();

      await repository.clearProjectField(
        projectWithRowControlFields,
        'f-date',
        issue,
      );

      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].nextActionDate).toBeNull();
    });

    it('sets the next action hour in the later reads', async () => {
      const { repository, issue } = await setUpWithOneItem();

      await repository.updateNextActionHour(
        {
          ...projectWithRowControlFields,
          nextActionHour: {
            name: 'Next Action Hour',
            fieldId: 'f-hour',
            options: [],
          },
        },
        issue,
        14,
      );

      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].nextActionHour).toBe(14);
    });

    it('clears the next action hour in the later reads when the hour field is cleared', async () => {
      const { repository, issue } = await setUpWithOneItem();

      await repository.clearProjectField(
        projectWithRowControlFields,
        'f-hour',
        issue,
      );

      const later = await repository.getAllIssues('proj-row');
      expect(later.issues[0].nextActionHour).toBeNull();
    });
  });

  describe('status writes with skipped GraphQL outcomes', () => {
    const statusProject: Project = {
      ...buildTestProject('proj-status-skipped'),
      status: {
        name: 'Status',
        fieldId: 'f-status',
        statuses: [
          {
            id: 'target-status',
            name: 'Target',
            color: 'GREEN',
            description: '',
          },
        ],
      },
    };
    const statusIssue: Issue = {
      ...buildStaleItemTestIssue(
        'item-status',
        'https://github.com/o/r/issues/1',
      ),
      title: 'Status issue',
      itemId: 'item-status',
      status: 'Previous',
    };
    const statusCache = {
      lastFetchedAt: '2026-01-01T00:00:00.000Z',
      lastFullFetchAt: '2026-01-01T00:00:00.000Z',
      project: statusProject,
      issues: [statusIssue],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    };

    const setUpSkippedStatusWrite = () => {
      const created = createApiV3CheerioRestIssueRepository();
      created.localStorageCacheRepository.getSingle.mockResolvedValue(
        structuredClone(statusCache),
      );
      created.localStorageCacheRepository.setSingle.mockResolvedValue();
      created.graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'skipped',
      );
      return created;
    };

    it('updates the later-read cache to the target status by default and returns skipped', async () => {
      const {
        repository,
        localStorageCacheRepository,
        graphqlProjectItemRepository,
      } = setUpSkippedStatusWrite();

      await expect(
        repository.updateStatus(statusProject, statusIssue, 'target-status'),
      ).resolves.toBe('skipped');

      expect(
        graphqlProjectItemRepository.updateProjectField,
      ).toHaveBeenCalled();
      expect(localStorageCacheRepository.setSingle).toHaveBeenCalledWith(
        'allIssues-proj-status-skipped',
        expect.objectContaining({
          issues: [expect.objectContaining({ status: 'Target' })],
        }),
      );
    });

    it('leaves the previous later-read cache status when refused writes are skipped', async () => {
      const { repository, localStorageCacheRepository } =
        setUpSkippedStatusWrite();
      await expect(
        repository.updateStatus(
          statusProject,
          statusIssue,
          'target-status',
          false,
        ),
      ).resolves.toBe('skipped');

      expect(localStorageCacheRepository.setSingle).not.toHaveBeenCalled();
    });
  });

  describe('row-control writes mirrored into the on-disk project issues cache', () => {
    const cacheKey = 'allIssues-proj-cache';
    const agentOption: FieldOption = {
      id: 'opt-chore',
      name: 'chore',
      color: 'GRAY',
      description: '',
    };
    const developerOption: FieldOption = {
      id: 'opt-developer',
      name: 'developer',
      color: 'BLUE',
      description: '',
    };
    const projectWithAllRowFields: Project = {
      ...buildTestProject('proj-cache'),
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL separated by comma',
        fieldId: 'f-depended',
      },
      nextActionDate: { name: 'Next Action Date', fieldId: 'f-date' },
      nextActionHour: {
        name: 'Next Action Hour',
        fieldId: 'f-hour',
        options: [],
      },
      agent: {
        name: 'Agent',
        fieldId: 'f-agent',
        options: [agentOption, developerOption],
      },
    };
    const buildSeedIssue = (itemId: string, issueNumber: number): Issue => ({
      nameWithOwner: 'o/r',
      number: issueNumber,
      title: `Issue ${itemId}`,
      state: 'OPEN',
      status: null,
      story: null,
      nextActionDate: new Date('2026-06-01T00:00:00.000Z'),
      nextActionHour: 9,
      estimationMinutes: null,
      dependedIssueUrls: ['https://github.com/o/r/issues/2'],
      completionDate50PercentConfidence: null,
      url: `https://github.com/o/r/issues/${issueNumber}`,
      assignees: [],
      labels: [],
      org: 'o',
      repo: 'r',
      body: '',
      itemId,
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      author: 'author',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: 'developer',
      agentOptionId: 'opt-developer',
      stateReason: null,
    });
    const seedItemA = buildSeedIssue('item-a', 1);
    const seedItemB = buildSeedIssue('item-b', 3);
    const seedCache = {
      lastFetchedAt: '2026-01-01T00:00:00.000Z',
      lastFullFetchAt: '2026-01-01T00:00:00.000Z',
      project: projectWithAllRowFields,
      issues: [seedItemA, seedItemB],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    };
    const setUpWithCachedIssues = () => {
      const created = createApiV3CheerioRestIssueRepository();
      const { localStorageCacheRepository, graphqlProjectItemRepository } =
        created;
      localStorageCacheRepository.getSingle.mockImplementation(async (key) =>
        key === cacheKey ? structuredClone(seedCache) : null,
      );
      localStorageCacheRepository.setSingle.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectTextField.mockResolvedValue();
      graphqlProjectItemRepository.clearProjectField.mockResolvedValue();
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        'applied',
      );
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue({
        ...mock<ProjectItem>(),
        id: 'item-a',
        url: seedItemA.url,
        customFields: [],
      });
      return created;
    };
    const cacheWrites = (
      setSingle: jest.MockedFunction<LocalStorageCacheRepository['setSingle']>,
    ) => setSingle.mock.calls.filter(([key]) => key === cacheKey);

    const writeCases: {
      name: string;
      run: (
        repository: ApiV3CheerioRestIssueRepository,
        issue: Issue,
      ) => Promise<unknown>;
      expectedItemAPatch: Partial<Issue>;
    }[] = [
      {
        name: 'depended issue URL replace',
        run: (repository, issue) =>
          repository.replaceDependedIssueUrlField(
            projectWithAllRowFields,
            issue,
            'https://github.com/o/r/issues/5',
          ),
        expectedItemAPatch: {
          dependedIssueUrls: ['https://github.com/o/r/issues/5'],
        },
      },
      {
        name: 'depended issue URL clear',
        run: (repository, issue) =>
          repository.clearProjectField(
            projectWithAllRowFields,
            'f-depended',
            issue,
          ),
        expectedItemAPatch: { dependedIssueUrls: [] },
      },
      {
        name: 'next action date set',
        run: (repository, issue) =>
          repository.updateNextActionDate(
            issue.url,
            projectWithAllRowFields,
            new Date('2026-07-01T00:00:00.000Z'),
            issue.itemId,
          ),
        expectedItemAPatch: {
          nextActionDate: new Date('2026-07-01T00:00:00.000Z'),
        },
      },
      {
        name: 'next action date clear',
        run: (repository, issue) =>
          repository.clearProjectField(
            projectWithAllRowFields,
            'f-date',
            issue,
          ),
        expectedItemAPatch: { nextActionDate: null },
      },
      {
        name: 'next action hour set',
        run: (repository, issue) =>
          repository.updateNextActionHour(
            {
              ...projectWithAllRowFields,
              nextActionHour: {
                name: 'Next Action Hour',
                fieldId: 'f-hour',
                options: [],
              },
            },
            issue,
            14,
          ),
        expectedItemAPatch: { nextActionHour: 14 },
      },
      {
        name: 'next action hour clear',
        run: (repository, issue) =>
          repository.clearProjectField(
            projectWithAllRowFields,
            'f-hour',
            issue,
          ),
        expectedItemAPatch: { nextActionHour: null },
      },
      {
        name: 'agent set',
        run: (repository, issue) =>
          repository.setIssueAgentField(
            issue.url,
            projectWithAllRowFields,
            'opt-chore',
          ),
        expectedItemAPatch: { agent: 'chore', agentOptionId: 'opt-chore' },
      },
      {
        name: 'agent clear',
        run: (repository, issue) =>
          repository.clearProjectField(
            projectWithAllRowFields,
            'f-agent',
            issue,
          ),
        expectedItemAPatch: { agent: null, agentOptionId: null },
      },
    ];

    it.each(writeCases)(
      'writes $name into the cached item only and leaves other items and fields untouched',
      async ({ run, expectedItemAPatch }) => {
        const patchKeys = Object.keys(expectedItemAPatch).filter(
          (key): key is keyof Issue => key in seedItemA,
        );
        expect(patchKeys.length).toBe(Object.keys(expectedItemAPatch).length);
        expect(patchKeys.length).toBeGreaterThan(0);
        for (const key of patchKeys) {
          expect(seedItemA[key]).not.toEqual(expectedItemAPatch[key]);
        }
        const { repository, localStorageCacheRepository } =
          setUpWithCachedIssues();

        await run(repository, seedItemA);

        const writes = cacheWrites(localStorageCacheRepository.setSingle);
        expect(writes).toHaveLength(1);
        expect(writes[0][1]).toEqual({
          ...seedCache,
          issues: [{ ...seedItemA, ...expectedItemAPatch }, seedItemB],
        });
      },
    );

    it('writes no cache entry when the written item is not in the cached issues', async () => {
      const { repository, localStorageCacheRepository } =
        setUpWithCachedIssues();

      await repository.updateNextActionDate(
        seedItemA.url,
        projectWithAllRowFields,
        new Date('2026-07-01T00:00:00.000Z'),
        'item-missing',
      );

      expect(cacheWrites(localStorageCacheRepository.setSingle)).toHaveLength(
        0,
      );
    });
  });

  describe('setIssueAgentField in-process memo mirror', () => {
    const agentOption: FieldOption = {
      id: 'opt-chore',
      name: 'chore',
      color: 'GRAY',
      description: '',
    };
    const projectWithAgent: Project = {
      ...buildTestProject('proj-agent-memo'),
      agent: { name: 'Agent', fieldId: 'f-agent', options: [agentOption] },
    };
    const setUpWithMemoizedItem = async (
      updateOutcome: 'applied' | 'overwrittenByAnotherWriter',
    ) => {
      const created = createApiV3CheerioRestIssueRepository();
      const { repository, graphqlProjectItemRepository } = created;
      created.localStorageCacheRepository.getSingle.mockResolvedValue(null);
      created.localStorageCacheRepository.setSingle.mockResolvedValue();
      created.projectRepository.getProject.mockResolvedValue(projectWithAgent);
      graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [
          {
            ...buildProjectItem('https://github.com/o/r/issues/1', 'Issue 1'),
            id: 'item-agent',
            customFields: [],
          },
        ],
        inconsistencyMessage: null,
      });
      graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue({
        ...mock<ProjectItem>(),
        id: 'item-agent',
        url: 'https://github.com/o/r/issues/1',
        customFields: [],
      });
      graphqlProjectItemRepository.updateProjectField.mockResolvedValue(
        updateOutcome,
      );
      const first = await repository.getAllIssues('proj-agent-memo');
      expect(first.issues[0].agent).toBeNull();
      return created;
    };

    it('reflects an applied agent write in later reads as the option name and option id', async () => {
      const { repository } = await setUpWithMemoizedItem('applied');
      await repository.setIssueAgentField(
        'https://github.com/o/r/issues/1',
        projectWithAgent,
        'opt-chore',
      );

      const later = await repository.getAllIssues('proj-agent-memo');
      expect(later.issues[0].agent).toBe('chore');
      expect(later.issues[0].agentOptionId).toBe('opt-chore');
    });

    it('leaves later reads unchanged when another writer overwrote the agent', async () => {
      const { repository } = await setUpWithMemoizedItem(
        'overwrittenByAnotherWriter',
      );

      await repository.setIssueAgentField(
        'https://github.com/o/r/issues/1',
        projectWithAgent,
        'opt-chore',
      );

      const later = await repository.getAllIssues('proj-agent-memo');
      expect(later.issues[0].agent).toBeNull();
    });

    it('writes no memo or cache mirror when the applied option is not in the project passed in', async () => {
      const { repository, localStorageCacheRepository } =
        await setUpWithMemoizedItem('applied');
      const before = await repository.getAllIssues('proj-agent-memo');
      const cacheCallsBefore =
        localStorageCacheRepository.setSingle.mock.calls.length;

      const outcome = await repository.setIssueAgentField(
        'https://github.com/o/r/issues/1',
        projectWithAgent,
        'opt-missing',
      );

      expect(outcome).toBe('applied');
      expect(
        localStorageCacheRepository.setSingle.mock.calls
          .slice(cacheCallsBefore)
          .filter(([key]) => key === 'allIssues-proj-agent-memo'),
      ).toHaveLength(0);
      const later = await repository.getAllIssues('proj-agent-memo');
      expect(later.issues[0]).toEqual(before.issues[0]);
      expect(later.issues[0].agent).toBeNull();
    });
  });

  describe('getAllIssues shared refresh and batched reconciliation', () => {
    const setUpFullFetch = () => {
      const created = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('project-a');
      created.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T02:00:00Z'),
      );
      created.projectRepository.getProject.mockResolvedValue(project);
      created.localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:00:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      created.localStorageCacheRepository.setSingle.mockResolvedValue();
      return created;
    };

    it('shares one in-flight refresh and keeps the completed result memoized', async () => {
      const created = createApiV3CheerioRestIssueRepository();
      const project = buildTestProject('project-a');
      created.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:00:00Z'),
      );
      created.projectRepository.getProject.mockResolvedValue(project);
      created.localStorageCacheRepository.getSingle.mockResolvedValue(null);
      created.localStorageCacheRepository.setSingle.mockResolvedValue();
      let resolveFetch:
        | ((value: {
            issues: ProjectItem[];
            inconsistencyMessage: null;
          }) => void)
        | undefined;
      created.graphqlProjectItemRepository.fetchProjectItems.mockReturnValue(
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      );

      const first = created.repository.getAllIssues('project-a');
      const second = created.repository.getAllIssues('project-a');
      resolveFetch?.({ issues: [], inconsistencyMessage: null });
      const results = await Promise.all([first, second]);

      expect(
        created.graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledTimes(1);
      expect(results[0]).toEqual(results[1]);
      await created.repository.getAllIssues('project-a');
      expect(
        created.graphqlProjectItemRepository.fetchProjectItems,
      ).toHaveBeenCalledTimes(1);
    });

    it('does not share refreshes between project ids and does not remember a failed refresh', async () => {
      const created = createApiV3CheerioRestIssueRepository();
      created.dateRepository.now.mockResolvedValue(
        new Date('2026-07-07T00:00:00Z'),
      );
      created.localStorageCacheRepository.getSingle.mockResolvedValue(null);
      created.localStorageCacheRepository.setSingle.mockResolvedValue();
      created.projectRepository.getProject.mockImplementation(async (id) =>
        buildTestProject(id),
      );
      const fetchError = new Error('refresh failed');
      created.graphqlProjectItemRepository.fetchProjectItems
        .mockRejectedValueOnce(fetchError)
        .mockResolvedValue({ issues: [], inconsistencyMessage: null });

      await expect(created.repository.getAllIssues('project-a')).rejects.toBe(
        fetchError,
      );
      await expect(
        created.repository.getAllIssues('project-a'),
      ).resolves.toMatchObject({ issues: [] });
      await expect(
        created.repository.getAllIssues('project-b'),
      ).resolves.toMatchObject({ issues: [] });
      expect(
        created.graphqlProjectItemRepository.fetchProjectItems.mock.calls.map(
          ([id]) => id,
        ),
      ).toEqual(['project-a', 'project-a', 'project-b']);
    });

    it('looks up all absent cached item ids with one batched repository call and never fetches by URL', async () => {
      const created = setUpFullFetch();
      const cached = buildCachedIssueRecord(
        'https://github.com/o/r/issues/1',
        'cached',
      );
      cached.itemId = 'item-1';
      created.localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:00:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('project-a'),
        issues: [cached],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      created.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      created.graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue(
        [],
      );

      const result = await created.repository.getAllIssues('project-a');

      expect(
        created.graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(['item-1']);
      expect(
        created.graphqlProjectItemRepository.fetchProjectItemByUrl,
      ).not.toHaveBeenCalled();
      expect(result.issues).toEqual([]);
    });

    it.each([
      {
        name: 'missing batched item is removed',
        returned: [],
        expectedTitle: undefined,
      },
      {
        name: 'archived batched item is removed',
        returned: [
          {
            ...buildProjectItem('https://github.com/o/r/issues/1', 'archived'),
            id: 'item-1',
            isArchivedFromProject: true,
          },
        ],
        expectedTitle: undefined,
      },
      {
        name: 'active batched item replaces the cached item',
        returned: [
          {
            ...buildProjectItem('https://github.com/o/r/issues/1', 'fresh'),
            id: 'item-1',
            isArchivedFromProject: false,
          },
        ],
        expectedTitle: 'fresh',
      },
    ])(
      'applies the full-fetch reconciliation outcome for $name',
      async ({ returned, expectedTitle }) => {
        const created = setUpFullFetch();
        const cached = {
          ...buildCachedIssueRecord(
            'https://github.com/o/r/issues/1',
            'cached',
          ),
          itemId: 'item-1',
        };
        created.localStorageCacheRepository.getSingle.mockResolvedValue({
          lastFetchedAt: '2026-07-07T00:00:00.000Z',
          lastFullFetchAt: '2026-07-07T00:00:00.000Z',
          project: buildTestProject('project-a'),
          issues: [cached],
          storyIssueUrlByOptionName: {},
          storyOptions: [],
        });
        created.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue(
          { issues: [], inconsistencyMessage: null },
        );
        created.graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue(
          returned,
        );

        const result = await created.repository.getAllIssues('project-a');

        expect(result.issues[0]?.title).toBe(expectedTitle);
      },
    );

    it('passes 250 absent cached item ids in one call for the repository to batch into three requests', async () => {
      const created = setUpFullFetch();
      const cachedIssues = Array.from({ length: 250 }, (_, index) => ({
        ...buildCachedIssueRecord(
          `https://github.com/o/r/issues/${index}`,
          `cached-${index}`,
        ),
        itemId: `item-${index}`,
      }));
      created.localStorageCacheRepository.getSingle.mockResolvedValue({
        lastFetchedAt: '2026-07-07T00:00:00.000Z',
        lastFullFetchAt: '2026-07-07T00:00:00.000Z',
        project: buildTestProject('project-a'),
        issues: cachedIssues,
        storyIssueUrlByOptionName: {},
        storyOptions: [],
      });
      created.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValue({
        issues: [],
        inconsistencyMessage: null,
      });
      created.graphqlProjectItemRepository.fetchProjectItemsByIds.mockResolvedValue(
        [],
      );

      await created.repository.getAllIssues('project-a');

      expect(
        created.graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledTimes(1);
      expect(
        created.graphqlProjectItemRepository.fetchProjectItemsByIds,
      ).toHaveBeenCalledWith(cachedIssues.map((issue) => issue.itemId));
    });
  });

  const createApiV3CheerioRestIssueRepository = () => {
    const apiV3IssueRepository = mock<ApiV3IssueRepository>();
    const restIssueRepository = mock<RestIssueRepository>();
    const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
    const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
    stubInMemoryPendingPatches(localStorageCacheRepository);
    localStorageCacheRepository.withLock.mockImplementation((_key, fn) => fn());
    const projectRepository = mock<ProjectRepository>();
    const dateRepository = mock<DateRepository>();
    const localStorageRepository = mock<LocalStorageRepository>();
    const sleep = jest.fn().mockResolvedValue(undefined);

    const repository = new ApiV3CheerioRestIssueRepository(
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      dateRepository,
      localStorageRepository,
      'dummy',
      sleep,
    );
    dateRepository.now.mockResolvedValue(new Date('2026-01-01T00:00:00.000Z'));
    restIssueRepository.getIssue.mockResolvedValue({
      labels: [],
      assignees: [],
      title: 'test-title',
      body: 'test-body',
      number: 38,
      state: 'OPEN',
      created_at: '2024-01-01T00:00:00Z',
    });
    return {
      repository,
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      localStorageRepository,
      projectRepository,
      dateRepository,
      sleep,
    };
  };

  const createApiV3CheerioRestIssueRepositoryWithStoredRecords = (
    storedRecordsByKey: Map<string, string>,
  ) => {
    const created = createApiV3CheerioRestIssueRepository();
    created.localStorageCacheRepository.getSingle.mockImplementation(
      async (key: string) => {
        const stored = storedRecordsByKey.get(key);
        if (stored === undefined) {
          return null;
        }
        const parsed: unknown = JSON.parse(stored);
        return parsed;
      },
    );
    created.localStorageCacheRepository.setSingle.mockImplementation(
      async (key: string, value: unknown) => {
        storedRecordsByKey.set(key, JSON.stringify(value));
      },
    );
    return created;
  };

  it('getAllIssues refreshes the project item list when refresh is requested', async () => {
    const {
      repository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      dateRepository,
    } = createApiV3CheerioRestIssueRepository();
    const project = buildTestProject('refresh-project');
    const itemA = buildProjectItem('https://github.com/o/r/issues/1', 'List A');
    const itemB = buildProjectItem('https://github.com/o/r/issues/2', 'List B');
    dateRepository.now.mockResolvedValue(new Date('2026-07-07T00:00:00Z'));
    localStorageCacheRepository.getSingle.mockResolvedValue(null);
    localStorageCacheRepository.setSingle.mockResolvedValue();
    projectRepository.getProject.mockResolvedValue(project);
    graphqlProjectItemRepository.fetchProjectItems
      .mockResolvedValueOnce({
        issues: [itemA],
        inconsistencyMessage: null,
      })
      .mockResolvedValueOnce({
        issues: [itemB],
        inconsistencyMessage: null,
      });

    const firstResult = await repository.getAllIssues('refresh-project');
    const refreshedResult = await repository.getAllIssues('refresh-project', {
      refresh: true,
    });
    const memoizedResult = await repository.getAllIssues('refresh-project');

    expect(firstResult.issues.map((issue) => issue.url)).toEqual([itemA.url]);
    expect(refreshedResult.issues.map((issue) => issue.url)).toEqual([
      itemB.url,
    ]);
    expect(memoizedResult.issues.map((issue) => issue.url)).toEqual([
      itemB.url,
    ]);
    expect(
      graphqlProjectItemRepository.fetchProjectItems,
    ).toHaveBeenCalledTimes(2);
  });

  it('awaits the newest in-flight refresh instead of returning the older memoized snapshot', async () => {
    const created = createApiV3CheerioRestIssueRepository();
    const project = buildTestProject('generation-project');
    created.dateRepository.now.mockResolvedValue(
      new Date('2026-07-07T00:00:00Z'),
    );
    created.projectRepository.getProject.mockResolvedValue(project);
    created.localStorageCacheRepository.getSingle.mockResolvedValue(null);
    created.localStorageCacheRepository.setSingle.mockResolvedValue();

    const oldItem = buildProjectItem('https://github.com/o/r/issues/1', 'Old');
    const newItem = buildProjectItem('https://github.com/o/r/issues/2', 'New');
    created.graphqlProjectItemRepository.fetchProjectItems.mockResolvedValueOnce(
      { issues: [oldItem], inconsistencyMessage: null },
    );
    await created.repository.getAllIssues('generation-project');

    let resolveFirstRefresh:
      | ((value: { issues: ProjectItem[]; inconsistencyMessage: null }) => void)
      | undefined;
    let resolveSecondRefresh:
      | ((value: { issues: ProjectItem[]; inconsistencyMessage: null }) => void)
      | undefined;
    created.graphqlProjectItemRepository.fetchProjectItems
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstRefresh = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecondRefresh = resolve;
        }),
      );

    const firstRefresh = created.repository.getAllIssues('generation-project', {
      refresh: true,
    });
    const secondRefresh = created.repository.getAllIssues(
      'generation-project',
      {
        refresh: true,
      },
    );
    resolveFirstRefresh?.({ issues: [oldItem], inconsistencyMessage: null });
    await Promise.resolve();
    resolveSecondRefresh?.({ issues: [newItem], inconsistencyMessage: null });

    const [firstResult, secondResult] = await Promise.all([
      firstRefresh,
      secondRefresh,
    ]);
    expect(firstResult.issues.map((issue) => issue.url)).toEqual([newItem.url]);
    expect(secondResult.issues.map((issue) => issue.url)).toEqual([
      newItem.url,
    ]);
  });

  it('delegates getProjectItemById to the GraphQL project item repository', async () => {
    const { repository, graphqlProjectItemRepository } =
      createApiV3CheerioRestIssueRepository();
    const projectItem = {
      itemId: 'project-item-id',
      projectId: 'project-id',
      url: 'https://github.com/o/r/issues/1',
      isPr: false,
    };
    graphqlProjectItemRepository.getProjectItemById.mockResolvedValue(
      projectItem,
    );

    const result = await repository.getProjectItemById('project-item-id');

    expect(result).toBe(projectItem);
    expect(
      graphqlProjectItemRepository.getProjectItemById,
    ).toHaveBeenCalledWith('project-item-id');
  });
});

describeWhenCredentials(
  'ApiV3CheerioRestIssueRepository - getLatestReopenedEventAt live integration',
  () => {
    const apiV3IssueRepository = mock<ApiV3IssueRepository>();
    const restIssueRepository = new RestIssueRepository(
      mock<LocalStorageRepository>(),
      githubToken,
    );
    const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
    const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
    stubInMemoryPendingPatches(localStorageCacheRepository);
    localStorageCacheRepository.withLock.mockImplementation((_key, fn) => fn());
    const projectRepository = mock<ProjectRepository>();
    const dateRepository = mock<DateRepository>();
    const localStorageRepository = mock<LocalStorageRepository>();

    const repository = new ApiV3CheerioRestIssueRepository(
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      dateRepository,
      localStorageRepository,
      githubToken,
    );

    test('reflects a real close+reopen cycle on a disposable sandbox issue as a recent reopened event', async () => {
      const uniqueSuffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const issueNumber = await repository.createNewIssue(
        'HiromiShikata',
        'test-repository',
        `disposable fixture for getLatestReopenedEventAt live test ${uniqueSuffix}`,
        'Created by the ApiV3CheerioRestIssueRepository live integration test. Safe to close.',
        [],
        [],
      );
      const disposableIssueUrl = `https://github.com/HiromiShikata/test-repository/issues/${issueNumber}`;
      const disposableIssue: Issue = {
        nameWithOwner: 'HiromiShikata/test-repository',
        url: disposableIssueUrl,
        title: 'issue',
        number: issueNumber,
        state: 'OPEN',
        labels: [],
        assignees: [],
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        status: null,
        story: null,
        org: 'HiromiShikata',
        repo: 'test-repository',
        body: '',
        itemId: `item-${issueNumber}`,
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date('2026-01-01'),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        isRepoArchived: false,
        stateReason: null,
      };

      try {
        await repository.closeIssueByUrl(disposableIssueUrl, 'not_planned');
        await repository.reopenIssueByUrl(disposableIssueUrl);

        const result =
          await repository.getLatestReopenedEventAt(disposableIssue);

        if (result === null) {
          throw new Error(
            'expected getLatestReopenedEventAt to return a non-null Date after the close+reopen cycle',
          );
        }
        const nowMs = Date.now();
        const resultMs = result.getTime();
        expect(Math.abs(nowMs - resultMs)).toBeLessThan(5 * 60 * 1000);
      } finally {
        await repository.closeIssueByUrl(disposableIssueUrl, 'not_planned');
      }
    }, 30000);
  },
);

describe('ApiV3CheerioRestIssueRepository getIssueByUrl options', () => {
  it('passes projectId and onRequest to fetchProjectItemByUrl', async () => {
    const apiV3IssueRepository = mock<ApiV3IssueRepository>();
    const restIssueRepository = mock<RestIssueRepository>();
    const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
    const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
    const projectRepository = mock<ProjectRepository>();
    const dateRepository = mock<DateRepository>();
    const localStorageRepository = mock<LocalStorageRepository>();
    const repository = new ApiV3CheerioRestIssueRepository(
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      dateRepository,
      localStorageRepository,
      'dummy',
    );
    const issueUrl = 'https://github.com/example/repo/issues/1';
    graphqlProjectItemRepository.fetchProjectItemByUrl.mockResolvedValue(
      buildProjectItem(issueUrl, 'Fresh issue'),
    );
    const onRequest = jest.fn();

    await repository.getIssueByUrl(issueUrl, {
      bypassCache: true,
      projectId: 'project-id',
      onRequest,
    });

    expect(
      graphqlProjectItemRepository.fetchProjectItemByUrl,
    ).toHaveBeenCalledWith(issueUrl, 'project-id', onRequest);
  });
});

describe('CI gate for pull requests in repositories without CI', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const prUrl = 'https://github.com/HiromiShikata/test-repository/pull/42';
  const createRepository = () => {
    const apiV3IssueRepository = mock<ApiV3IssueRepository>();
    const restIssueRepository = mock<RestIssueRepository>();
    const graphqlProjectItemRepository = mock<GraphqlProjectItemRepository>();
    const localStorageCacheRepository = mock<LocalStorageCacheRepository>();
    localStorageCacheRepository.withLock.mockImplementation((_key, fn) => fn());
    const projectRepository = mock<ProjectRepository>();
    const dateRepository = mock<DateRepository>();
    const localStorageRepository = mock<LocalStorageRepository>();
    dateRepository.now.mockResolvedValue(new Date('2026-01-01T00:00:00.000Z'));
    return {
      repository: new ApiV3CheerioRestIssueRepository(
        apiV3IssueRepository,
        restIssueRepository,
        graphqlProjectItemRepository,
        localStorageCacheRepository,
        projectRepository,
        dateRepository,
        localStorageRepository,
        'dummy',
        jest.fn().mockResolvedValue(undefined),
      ),
    };
  };
  const jsonResponse = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const isUrlStub = (
    stub: Response | object | ((url: string) => Response | object) | undefined,
  ): stub is (url: string) => Response | object => typeof stub === 'function';
  const requestUrl = (input: RequestInfo | URL): string =>
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const openPullRequestBody = (): unknown => ({
    html_url: prUrl,
    state: 'open',
    draft: false,
    mergeable: true,
    created_at: '2024-01-01T00:00:00Z',
    head: { ref: 'feature/x', sha: 'sha-1' },
    base: { ref: 'main' },
  });
  type Workflow = { path: string; state?: string; content?: string };
  type GateOptions = {
    workflowList?: Workflow[] | Response | object;
    workflowDirectory?:
      Response | object | ((url: string) => Response | object);
    rootEntries?: unknown[] | Response | object;
    workflows?: Workflow[];
    branchRules?: Response | object;
    branchDetail?: Response | object;
    checkRuns?: Response | object;
    checkSuites?: Response | object;
    statuses?: Response | object;
    workflowFileRead?: Response | object | ((url: string) => Response | object);
    changedFiles?: Response | object | ((url: string) => Response | object);
  };
  const mockGateRest = (options: GateOptions = {}): string[] => {
    const requestedUrls: string[] = [];
    jest
      .spyOn(global, 'fetch')
      .mockImplementation((input: RequestInfo | URL): Promise<Response> => {
        const url = requestUrl(input);
        requestedUrls.push(url);
        if (url === 'https://api.github.com/graphql') {
          return Promise.resolve(
            jsonResponse({
              data: {
                repository: {
                  pullRequest: {
                    url: prUrl,
                    state: 'OPEN',
                    isDraft: false,
                    headRefName: 'feature/x',
                    baseRefName: 'main',
                    mergeable: 'MERGEABLE',
                    headRefOid: 'sha-1',
                    reviewDecision: null,
                    reviewThreads: {
                      pageInfo: { endCursor: null, hasNextPage: false },
                      nodes: [],
                    },
                  },
                },
              },
            }),
          );
        }
        if (/\/pulls\/42$/.test(url)) {
          return Promise.resolve(jsonResponse(openPullRequestBody()));
        }
        if (url.includes('/pulls/42/files')) {
          const changedFiles = options.changedFiles;
          return Promise.resolve(
            changedFiles instanceof Response
              ? changedFiles
              : typeof changedFiles === 'function'
                ? jsonResponse(changedFiles(url))
                : jsonResponse(changedFiles ?? []),
          );
        }
        if (url.includes('/rules/branches/')) {
          return Promise.resolve(
            options.branchRules instanceof Response
              ? options.branchRules
              : jsonResponse(options.branchRules ?? []),
          );
        }
        if (/\/branches\/[^/?]+$/.test(url)) {
          return Promise.resolve(
            options.branchDetail instanceof Response
              ? options.branchDetail
              : jsonResponse(options.branchDetail ?? {}),
          );
        }
        if (url.includes('/commits/sha-1/check-runs')) {
          return Promise.resolve(
            options.checkRuns instanceof Response
              ? options.checkRuns
              : jsonResponse(
                  options.checkRuns ?? { total_count: 0, check_runs: [] },
                ),
          );
        }
        if (url.includes('/commits/sha-1/check-suites')) {
          return Promise.resolve(
            options.checkSuites instanceof Response
              ? options.checkSuites
              : jsonResponse(options.checkSuites ?? { total_count: 0 }),
          );
        }
        if (url.includes('/status')) {
          return Promise.resolve(
            options.statuses instanceof Response
              ? options.statuses
              : jsonResponse(options.statuses ?? { statuses: [] }),
          );
        }
        if (url.includes('/actions/workflows')) {
          if (options.workflowList instanceof Response) {
            return Promise.resolve(options.workflowList);
          }
          if (options.workflowList && !Array.isArray(options.workflowList)) {
            return Promise.resolve(jsonResponse(options.workflowList));
          }
          const page = new URL(url).searchParams.get('page');
          const entries = options.workflowList ?? [];
          const pageEntries =
            page === '2' ? entries.slice(100) : entries.slice(0, 100);
          return Promise.resolve(jsonResponse({ workflows: pageEntries }));
        }
        if (url.includes('/contents/.github/workflows')) {
          if (
            options.workflowFileRead &&
            /\/contents\/\.github\/workflows\/[^?]+/.test(url)
          ) {
            const workflowFileRead = options.workflowFileRead;
            const response: Response | object = isUrlStub(workflowFileRead)
              ? workflowFileRead(url)
              : workflowFileRead;
            return Promise.resolve(
              response instanceof Response ? response : jsonResponse(response),
            );
          }
          if (/\/contents\/\.github\/workflows\/[^?]+/.test(url)) {
            const workflow = (options.workflows ?? []).find((entry) =>
              url.includes(entry.path),
            );
            if (!workflow) return Promise.resolve(jsonResponse({}, 404));
            return Promise.resolve(
              jsonResponse({
                path: workflow.path,
                content: Buffer.from(workflow.content ?? 'on: push\n').toString(
                  'base64',
                ),
                encoding: 'base64',
              }),
            );
          }
          if (options.workflowDirectory instanceof Response) {
            return Promise.resolve(options.workflowDirectory);
          }
          if (options.workflowDirectory) {
            const workflowDirectory: Response | object | undefined = isUrlStub(
              options.workflowDirectory,
            )
              ? options.workflowDirectory(url)
              : options.workflowDirectory;
            return Promise.resolve(
              workflowDirectory instanceof Response
                ? workflowDirectory
                : jsonResponse(workflowDirectory),
            );
          }
          return Promise.resolve(
            jsonResponse(
              (options.workflows ?? []).map((workflow) => ({
                name: workflow.path.split('/').pop(),
                path: workflow.path,
                type: 'file',
              })),
            ),
          );
        }
        if (/\/contents\/[^?]+/.test(url)) {
          const workflow = (options.workflows ?? []).find((entry) =>
            url.includes(entry.path),
          );
          if (!workflow) return Promise.resolve(jsonResponse({}, 404));
          return Promise.resolve(
            jsonResponse({
              path: workflow.path,
              content: Buffer.from(workflow.content ?? 'on: push\n').toString(
                'base64',
              ),
              encoding: 'base64',
            }),
          );
        }
        if (url.includes('/contents')) {
          return Promise.resolve(jsonResponse(options.rootEntries ?? []));
        }
        return Promise.reject(new Error(`unexpected request: ${url}`));
      });
    return requestedUrls;
  };

  it.each([
    { name: 'directory is absent', workflowDirectory: jsonResponse({}, 404) },
    {
      name: 'the only pull-request workflow is disabled',
      workflowList: [
        { path: '.github/workflows/ci.yml', state: 'disabled_manually' },
      ],
      workflows: [
        { path: '.github/workflows/ci.yml', content: 'on: pull_request\n' },
      ],
    },
    {
      name: 'workflow_call is the only trigger',
      workflows: [
        { path: '.github/workflows/ci.yml', content: 'on: workflow_call\n' },
      ],
    },
    {
      name: 'workflow_dispatch is the only trigger',
      workflows: [
        {
          path: '.github/workflows/ci.yml',
          content: 'on: workflow_dispatch\n',
        },
      ],
    },
    {
      name: 'push is the only trigger',
      workflows: [
        { path: '.github/workflows/ci.yml', content: 'on: [push]\n' },
      ],
    },
  ])('passes when $name', async (testCase) => {
    const requestedUrls = mockGateRest(testCase);
    const { repository } = createRepository();
    const status = await repository.getOpenPullRequestCiStatus(prUrl);
    expect(status?.isPassedAllCiJob).toBe(true);
    expect(requestedUrls.some((url) => url.includes('/graphql'))).toBe(false);
  });

  it('rejects when a listed active workflow is missing at the head', async () => {
    const requestedUrls = mockGateRest({
      workflowList: [
        { path: '.github/workflows/deleted.yml', state: 'active' },
      ],
      workflowDirectory: (url) =>
        url.includes('ref=sha-1')
          ? []
          : [{ path: '.github/workflows/deleted.yml', type: 'file' }],
      workflowFileRead: (url) =>
        url.includes('ref=main')
          ? {
              path: '.github/workflows/deleted.yml',
              content: Buffer.from('on: pull_request\n').toString('base64'),
              encoding: 'base64',
            }
          : jsonResponse({}, 404),
    });
    const { repository } = createRepository();
    const status = await repository.getOpenPullRequestCiStatus(prUrl);
    expect(status?.isPassedAllCiJob).toBe(false);
    expect(requestedUrls.some((url) => url.includes('/graphql'))).toBe(false);
  });

  it.each([
    { name: 'pull_request', content: 'on: pull_request\n' },
    { name: 'pull_request_target', content: 'on: pull_request_target\n' },
    {
      name: 'a sequence containing pull_request',
      content: 'on: [push, pull_request]\n',
    },
    {
      name: 'a mapping containing pull_request',
      content: 'on:\n  pull_request:\n    branches: [main]\n',
    },
    {
      name: 'a workflow added at the head but absent from the list',
      content: 'on: pull_request\n',
      workflowList: [],
    },
  ])('rejects an active pull-request workflow with $name', async (testCase) => {
    const requestedUrls = mockGateRest({
      workflowList: testCase.workflowList,
      workflows: [
        { path: '.github/workflows/ci.yml', content: testCase.content },
      ],
    });
    const { repository } = createRepository();
    const status = await repository.getOpenPullRequestCiStatus(prUrl);
    expect(status?.isCiStateSuccess).toBe(false);
    expect(status?.isPassedAllCiJob).toBe(false);
    expect(
      requestedUrls.some((url) => url.includes('/contents/.github/workflows')),
    ).toBe(true);
  });

  it.each([
    { name: 'invalid YAML', content: 'on: [pull_request\n' },
    { name: 'a workflow file read at the head returns 404', fileRead404: true },
  ])('rejects an unreadable workflow with $name', async (testCase) => {
    mockGateRest({
      workflows: testCase.fileRead404
        ? [{ path: '.github/workflows/ci.yml', content: 'on: pull_request\n' }]
        : [{ path: '.github/workflows/ci.yml', content: testCase.content }],
      workflowDirectory: testCase.fileRead404
        ? [{ path: '.github/workflows/ci.yml', type: 'file' }]
        : undefined,
      workflowFileRead: testCase.fileRead404
        ? jsonResponse({}, 404)
        : undefined,
    });
    const { repository } = createRepository();
    const status = await repository.getOpenPullRequestCiStatus(prUrl);
    expect(status?.isCiStateSuccess).toBe(false);
    expect(status?.isPassedAllCiJob).toBe(false);
  });

  it.each([
    { name: 'branch rules are forbidden', branchRules: jsonResponse({}, 403) },
    {
      name: 'branch detail is missing and a pull-request workflow runs',
      branchDetail: jsonResponse({}, 404),
      workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
      workflows: [
        { path: '.github/workflows/ci.yml', content: 'on: pull_request\n' },
      ],
      expectsWarning: false,
    },
    {
      name: 'check-runs and check-suites are missing',
      checkRuns: jsonResponse({}, 404),
      checkSuites: jsonResponse({}, 404),
    },
    { name: 'workflow list is forbidden', workflowList: jsonResponse({}, 403) },
    {
      name: 'workflow list has a server error',
      workflowList: jsonResponse({}, 500),
    },
    {
      name: 'workflow list has an unexpected shape',
      workflowList: { workflows: {} },
    },
  ])('rejects when $name', async (testCase) => {
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    mockGateRest(testCase);
    const { repository } = createRepository();
    const status = await repository.getOpenPullRequestCiStatus(prUrl);
    expect(status?.isCiStateSuccess).toBe(false);
    expect(status?.isPassedAllCiJob).toBe(false);
    if (testCase.expectsWarning !== false) {
      expect(warnSpy).toHaveBeenCalled();
    }
  });

  it.each([
    {
      name: 'one check run',
      checkRuns: {
        total_count: 1,
        check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
      },
    },
    {
      name: 'one commit status',
      statuses: { statuses: [{ context: 'ci', state: 'success' }] },
    },
    {
      name: 'one required check',
      branchDetail: {
        protected: true,
        protection: { required_status_checks: { contexts: ['ci'] } },
      },
    },
  ])('does not make workflow-related requests for $name', async (testCase) => {
    const requestedUrls = mockGateRest(testCase);
    const { repository } = createRepository();
    await repository.getOpenPullRequestCiStatus(prUrl);
    expect(
      requestedUrls.filter(
        (url) =>
          url.includes('/actions/workflows') ||
          url.includes('/contents') ||
          url.includes('/git/'),
      ),
    ).toHaveLength(0);
  });

  it('reads all workflow list pages before rejecting a pull-request workflow on page two', async () => {
    const workflowList = Array.from({ length: 100 }, (_, index) => ({
      path: `.github/workflows/push-${index}.yml`,
      state: 'active',
    }));
    workflowList.push({
      path: '.github/workflows/pull-request.yml',
      state: 'active',
    });
    const requestedUrls = mockGateRest({
      workflowList,
      workflows: [
        {
          path: '.github/workflows/pull-request.yml',
          content: 'on: pull_request\n',
        },
      ],
    });
    const { repository } = createRepository();
    const status = await repository.getOpenPullRequestCiStatus(prUrl);
    expect(status?.isCiStateSuccess).toBe(false);
    expect(
      requestedUrls.filter((url) => url.includes('/actions/workflows')).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('passes when every active pull-request workflow is restricted to unchanged paths', async () => {
    mockGateRest({
      workflows: [
        {
          path: '.github/workflows/docs.yml',
          state: 'active',
          content: 'on:\n  pull_request:\n    paths: [src/**]\n',
        },
      ],
      changedFiles: [{ filename: 'docs/README.md' }],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(true);
  });

  it('rejects when an active pull-request workflow path matches a changed file', async () => {
    mockGateRest({
      workflows: [
        {
          path: '.github/workflows/src.yml',
          state: 'active',
          content: 'on:\n  pull_request:\n    paths: [src/**]\n',
        },
      ],
      changedFiles: [{ filename: 'src/index.ts' }],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
  });

  it('T5-gate: rejects a head-only workflow with both pull request triggers', async () => {
    mockGateRest({
      workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
      workflowDirectory: (url) =>
        url.includes('ref=sha-1')
          ? [{ path: '.github/workflows/ci.yml', type: 'file' }]
          : [],
      workflows: [
        {
          path: '.github/workflows/ci.yml',
          content:
            'on:\n  pull_request:\n    paths: [src/index.ts]\n  pull_request_target:\n    paths: [docs/**]\n',
        },
      ],
      changedFiles: [{ filename: 'src/index.ts' }],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
  });

  it.each([403, 404, 500])(
    'rejects when the workflow list returns HTTP %s',
    async (statusCode) => {
      mockGateRest({ workflowList: jsonResponse({}, statusCode) });
      const { repository } = createRepository();

      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.isPassedAllCiJob).toBe(false);
    },
  );

  it('rejects when an active workflow file cannot be read', async () => {
    mockGateRest({
      workflows: [{ path: '.github/workflows/ci.yml', state: 'active' }],
      workflowDirectory: [{ path: '.github/workflows/ci.yml', type: 'file' }],
      workflowFileRead: jsonResponse({}, 404),
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
  });

  it('rejects when the changed-file list reaches 3,000 files, the GitHub page limit', async () => {
    mockGateRest({
      workflowList: [{ path: '.github/workflows/docs.yml', state: 'active' }],
      workflows: [
        {
          path: '.github/workflows/docs.yml',
          state: 'active',
          content: 'on:\n  pull_request:\n    paths: [docs/**]\n',
        },
      ],
      changedFiles: (url) => {
        const page = new URL(url).searchParams.get('page');
        return page === '31'
          ? []
          : Array.from({ length: 100 }, (_, index) => ({
              filename: `src/file-${page}-${index}.ts`,
            }));
      },
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
  });

  it('passes when the changed-file list has 2,900 files, below the page limit', async () => {
    mockGateRest({
      workflows: [
        {
          path: '.github/workflows/docs.yml',
          state: 'active',
          content: 'on:\n  pull_request:\n    paths: [docs/**]\n',
        },
      ],
      changedFiles: (url) => {
        const page = new URL(url).searchParams.get('page');
        return page === '30'
          ? []
          : Array.from({ length: 100 }, (_, index) => ({
              filename: `src/file-${page}-${index}.ts`,
            }));
      },
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(true);
  });

  it('reads workflows and changed files only after check runs and statuses are both empty', async () => {
    const requestedUrls = mockGateRest({
      workflows: [
        {
          path: '.github/workflows/docs.yml',
          state: 'active',
          content: 'on:\n  pull_request:\n    paths: [src/**]\n',
        },
      ],
      changedFiles: [{ filename: 'docs/README.md' }],
    });
    const { repository } = createRepository();

    await repository.getOpenPullRequestCiStatus(prUrl);

    expect(
      requestedUrls.filter((url) => url.includes('/actions/workflows')),
    ).toHaveLength(1);
    expect(
      requestedUrls.filter((url) => url.includes('/pulls/42/files')),
    ).toHaveLength(1);
  });

  it('does not count a listed workflow that is absent from both head and base', async () => {
    const requestedUrls = mockGateRest({
      workflowList: [
        { path: '.github/workflows/removed.yml', state: 'active' },
      ],
      workflowDirectory: [],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(true);
    expect(
      requestedUrls.some((url) => url.includes('removed.yml?ref=main')),
    ).toBe(false);
  });

  it('evaluates a workflow deleted at head from base content', async () => {
    const requestedUrls = mockGateRest({
      workflowList: [
        { path: '.github/workflows/deleted.yml', state: 'active' },
      ],
      workflowDirectory: (url) =>
        url.includes('ref=sha-1')
          ? []
          : [{ path: '.github/workflows/deleted.yml', type: 'file' }],
      workflowFileRead: (url) =>
        url.includes('ref=main')
          ? {
              path: '.github/workflows/deleted.yml',
              content: Buffer.from('on: pull_request\n').toString('base64'),
              encoding: 'base64',
            }
          : jsonResponse({}, 404),
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
    expect(
      requestedUrls.some((url) => url.includes('deleted.yml?ref=main')),
    ).toBe(true);
  });

  it('rejects when the head rewrites a base pull-request workflow to workflow_dispatch', async () => {
    const requestedUrls = mockGateRest({
      workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
      workflowDirectory: (url) =>
        url.includes('ref=sha-1')
          ? [{ path: '.github/workflows/ci.yml', type: 'file' }]
          : [{ path: '.github/workflows/ci.yml', type: 'file' }],
      workflowFileRead: (url) => ({
        path: '.github/workflows/ci.yml',
        content: Buffer.from(
          url.includes('ref=main')
            ? 'on: pull_request\n'
            : 'on: workflow_dispatch\n',
        ).toString('base64'),
        encoding: 'base64',
      }),
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
    expect(requestedUrls.some((url) => url.includes('ci.yml?ref=main'))).toBe(
      true,
    );
  });

  it('rejects when the head narrows a base matching workflow paths', async () => {
    const requestedUrls = mockGateRest({
      workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
      workflows: [
        {
          path: '.github/workflows/ci.yml',
          content: 'on:\n  pull_request:\n    paths: [docs/**]\n',
        },
      ],
      workflowDirectory: (url) =>
        url.includes('ref=sha-1')
          ? [{ path: '.github/workflows/ci.yml', type: 'file' }]
          : [{ path: '.github/workflows/ci.yml', type: 'file' }],
      workflowFileRead: (url) => ({
        path: '.github/workflows/ci.yml',
        content: Buffer.from(
          url.includes('ref=main')
            ? 'on:\n  pull_request:\n    paths: [src/**]\n'
            : 'on:\n  pull_request:\n    paths: [docs/**]\n',
        ).toString('base64'),
        encoding: 'base64',
      }),
      changedFiles: [{ filename: 'src/index.ts' }],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
    expect(requestedUrls.some((url) => url.includes('ci.yml?ref=main'))).toBe(
      true,
    );
  });

  it('rejects when the head copy changes a nonmatching pull_request_target workflow into a matching pull_request workflow', async () => {
    const requestedUrls = mockGateRest({
      workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
      workflowDirectory: () => [
        { path: '.github/workflows/ci.yml', type: 'file' },
      ],
      workflowFileRead: (url) => ({
        path: '.github/workflows/ci.yml',
        content: Buffer.from(
          url.includes('ref=main')
            ? 'on:\n  pull_request_target:\n    paths: [docs/**]\n'
            : 'on:\n  pull_request:\n    paths: [src/**]\n',
        ).toString('base64'),
        encoding: 'base64',
      }),
      changedFiles: [{ filename: 'src/index.ts' }],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
    expect(requestedUrls.some((url) => url.includes('ci.yml?ref=main'))).toBe(
      true,
    );
  });

  it('evaluates pull_request_target from base content', async () => {
    const requestedUrls = mockGateRest({
      workflowList: [{ path: '.github/workflows/target.yml', state: 'active' }],
      workflowDirectory: (url) =>
        url.includes('ref=sha-1')
          ? []
          : [{ path: '.github/workflows/target.yml', type: 'file' }],
      workflowFileRead: (url) =>
        url.includes('ref=main')
          ? {
              path: '.github/workflows/target.yml',
              content: Buffer.from('on: pull_request_target\n').toString(
                'base64',
              ),
              encoding: 'base64',
            }
          : jsonResponse({}, 404),
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
    expect(
      requestedUrls.some((url) => url.includes('target.yml?ref=main')),
    ).toBe(true);
  });

  it('reads the commit again after an empty check result, so a status posted later rejects the pull request', async () => {
    const { repository } = createRepository();
    mockGateRest({});
    const first = await repository.getOpenPullRequest(prUrl);
    expect(first?.isPassedAllCiJob).toBe(true);

    mockGateRest({
      statuses: {
        statuses: [{ context: 'external-ci', state: 'failure' }],
      },
    });
    const second = await repository.getOpenPullRequest(prUrl);

    expect(second?.isCiStateSuccess).toBe(false);
    expect(second?.isPassedAllCiJob).toBe(false);
  });

  it.each([403, 404])(
    'passes a pull request with one successful check run when branch rules and branch detail answer HTTP %i',
    async (statusCode) => {
      mockGateRest({
        branchRules: jsonResponse({}, statusCode),
        branchDetail: jsonResponse({}, statusCode),
        checkRuns: {
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        },
      });
      const { repository } = createRepository();

      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.isCiStateSuccess).toBe(true);
      expect(status?.isPassedAllCiJob).toBe(true);
    },
  );

  it.each([403, 404, 500])(
    'passes a pull request with one successful check run when the workflow list answers HTTP %i',
    async (statusCode) => {
      mockGateRest({
        workflowList: jsonResponse({}, statusCode),
        checkRuns: {
          total_count: 1,
          check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
        },
      });
      const { repository } = createRepository();

      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.isPassedAllCiJob).toBe(true);
    },
  );

  it.each([
    {
      name: 'branch rules',
      options: { branchRules: jsonResponse({}, 403) },
    },
    {
      name: 'branch detail',
      options: { branchDetail: jsonResponse({}, 403) },
    },
  ])(
    'rejects a pull request with no check when $name answers HTTP 403 on the single path',
    async ({ options }) => {
      mockGateRest(options);
      const { repository } = createRepository();

      const pullRequest = await repository.getOpenPullRequest(prUrl);

      expect(pullRequest?.isPassedAllCiJob).toBe(false);
    },
  );

  it('rejects the pull request when a 404 branch detail makes the required checks unreadable', async () => {
    mockGateRest({ branchDetail: jsonResponse({}, 404) });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
  });

  it('rejects the pull request for every required CI read that fails, including a 404 branch detail', async () => {
    const cases: {
      name: string;
      options: GateOptions;
      expected: boolean;
    }[] = [
      ...[403, 404, 500].map((statusCode) => ({
        name: `workflow list ${statusCode}`,
        options: { workflowList: jsonResponse({}, statusCode) },
        expected: false,
      })),
      ...[403, 404, 500].map((statusCode) => ({
        name: `workflow file ${statusCode}`,
        options: {
          workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
          workflowDirectory: [
            { path: '.github/workflows/ci.yml', type: 'file' },
          ],
          workflowFileRead: jsonResponse({}, statusCode),
        },
        expected: false,
      })),
      ...[403, 404, 500].map((statusCode) => ({
        name: `branch rules ${statusCode}`,
        options: { branchRules: jsonResponse({}, statusCode) },
        expected: false,
      })),
      {
        name: 'branch detail 404',
        options: { branchDetail: jsonResponse({}, 404) },
        expected: false,
      },
      ...[403, 500].map((statusCode) => ({
        name: `branch detail ${statusCode}`,
        options: { branchDetail: jsonResponse({}, statusCode) },
        expected: false,
      })),
      ...[403, 404, 500].map((statusCode) => ({
        name: `changed-file list ${statusCode}`,
        options: {
          workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
          workflows: [
            {
              path: '.github/workflows/ci.yml',
              content: 'on:\n  pull_request:\n    paths: [src/**]\n',
            },
          ],
          changedFiles: jsonResponse({}, statusCode),
        },
        expected: false,
      })),
    ];

    for (const testCase of cases) {
      mockGateRest(testCase.options);
      const { repository } = createRepository();

      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.isPassedAllCiJob).toBe(testCase.expected);
    }
  });

  it('passes when required checks, CI contexts, and pull request workflows are all absent', async () => {
    mockGateRest({
      branchDetail: {},
      checkRuns: { total_count: 0, check_runs: [] },
      statuses: { statuses: [] },
      workflowList: [],
      workflowDirectory: [],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(true);
  });

  it('T3: rejects the CI gate after an earlier ungated branch-rules read was forbidden', async () => {
    mockGateRest({
      branchRules: jsonResponse({}, 403),
      checkRuns: { total_count: 0, check_runs: [] },
      statuses: { statuses: [] },
      workflowList: [],
      workflowDirectory: [],
    });
    const { repository } = createRepository();

    await repository.getOpenPullRequest(prUrl);
    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(false);
  });

  it.each([
    {
      name: 'branch rules',
      options: { branchRules: jsonResponse({}, 403) },
    },
    {
      name: 'commit CI contexts',
      options: { statuses: jsonResponse({}, 403) },
    },
  ])(
    'T4: rejects the gate when the $name read is forbidden, without trusting a cached empty result',
    async (testCase) => {
      mockGateRest({
        ...testCase.options,
        checkRuns: { total_count: 0, check_runs: [] },
        workflowList: [],
        workflowDirectory: [],
      });
      const { repository } = createRepository();

      await expect(
        repository.getOpenPullRequestCiStatus(prUrl),
      ).resolves.toMatchObject({
        isPassedAllCiJob: false,
      });
    },
  );

  it.each([403, 404, 500])(
    'rejects when workflow content cannot be read with HTTP %s',
    async (statusCode) => {
      mockGateRest({
        workflowList: [{ path: '.github/workflows/ci.yml', state: 'active' }],
        workflows: [
          { path: '.github/workflows/ci.yml', content: 'on: pull_request\n' },
        ],
        workflowFileRead: jsonResponse({}, statusCode),
      });
      const { repository } = createRepository();

      const status = await repository.getOpenPullRequestCiStatus(prUrl);

      expect(status?.isPassedAllCiJob).toBe(false);
    },
  );

  it('does not make workflow API calls when checks already exist', async () => {
    const requestedUrls = mockGateRest({
      checkRuns: {
        total_count: 1,
        check_runs: [{ id: 1, name: 'ci', conclusion: 'success' }],
      },
      workflowList: jsonResponse({}, 500),
    });
    const { repository } = createRepository();

    await repository.getOpenPullRequestCiStatus(prUrl);

    expect(
      requestedUrls.filter((url) => url.includes('/actions/workflows')),
    ).toHaveLength(0);
  });

  it('ignores a non-GitHub-Actions CI file when the three CI absence conditions hold', async () => {
    mockGateRest({
      rootEntries: [{ name: '.gitlab-ci.yml', type: 'file' }],
      workflowList: [],
      workflowDirectory: [],
    });
    const { repository } = createRepository();

    const status = await repository.getOpenPullRequestCiStatus(prUrl);

    expect(status?.isPassedAllCiJob).toBe(true);
  });
});
