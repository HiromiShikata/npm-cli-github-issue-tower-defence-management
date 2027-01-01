import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { Issue } from '../../../domain/entities/Issue';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import type {
  GraphqlProjectItemRepository,
  ProjectItem,
  ProjectItemByIdOutcome,
} from './GraphqlProjectItemRepository';
import type { RestIssueRepository } from './RestIssueRepository';

const buildProjectItem = (): ProjectItem => ({
  id: 'item-issue',
  nameWithOwner: 'example/repository',
  number: 7,
  title: 'Issue title',
  state: 'OPEN',
  url: 'https://github.com/example/repository/issues/7',
  body: 'Issue body',
  labels: [],
  assignees: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  isRepoArchived: false,
  stateReason: null,
  customFields: [],
});

const buildRepository = () => {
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
    'token',
  );
  return { repository, graphqlProjectItemRepository };
};

describe('ApiV3CheerioRestIssueRepository.readProjectItemOutcomesByIds', () => {
  it('maps issue outcomes and preserves every non-issue outcome', async () => {
    const { repository, graphqlProjectItemRepository } = buildRepository();
    const item = buildProjectItem();
    const convertedIssue = mock<Issue>();
    jest
      .spyOn(repository, 'convertProjectItemToIssue')
      .mockReturnValue(convertedIssue);
    const cases: ProjectItemByIdOutcome[] = [
      { itemId: item.id, outcome: 'issue', item },
      { itemId: 'item-deleted', outcome: 'deleted' },
      { itemId: 'item-other-project', outcome: 'otherProject' },
      { itemId: 'item-draft', outcome: 'draft' },
      { itemId: 'item-unreadable', outcome: 'unreadable' },
    ];
    graphqlProjectItemRepository.fetchProjectItemOutcomesByIds.mockResolvedValue(
      cases,
    );

    const result = await repository.readProjectItemOutcomesByIds(
      'project-id',
      cases.map((outcome) => outcome.itemId),
      jest.fn(),
    );

    expect(result).toEqual([
      { itemId: item.id, outcome: 'issue', issue: convertedIssue },
      ...cases.slice(1),
    ]);
    expect(repository.convertProjectItemToIssue).toHaveBeenCalledWith(item);
  });

  it('passes the project id, item ids and request callback to the GraphQL repository', async () => {
    const { repository, graphqlProjectItemRepository } = buildRepository();
    const onRequest = jest.fn();
    graphqlProjectItemRepository.fetchProjectItemOutcomesByIds.mockResolvedValue(
      [],
    );

    await repository.readProjectItemOutcomesByIds(
      'project-id',
      ['item-a', 'item-b'],
      onRequest,
    );

    expect(
      graphqlProjectItemRepository.fetchProjectItemOutcomesByIds,
    ).toHaveBeenCalledWith('project-id', ['item-a', 'item-b'], onRequest);
  });

  it('returns an empty array for no item ids', async () => {
    const { repository, graphqlProjectItemRepository } = buildRepository();
    graphqlProjectItemRepository.fetchProjectItemOutcomesByIds.mockResolvedValue(
      [],
    );

    const result = await repository.readProjectItemOutcomesByIds(
      'project-id',
      [],
      jest.fn(),
    );

    expect(result).toEqual([]);
  });
});
