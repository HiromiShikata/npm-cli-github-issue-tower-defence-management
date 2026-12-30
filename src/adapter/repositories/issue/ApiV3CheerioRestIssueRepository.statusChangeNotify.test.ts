import { mock } from 'jest-mock-extended';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { StatusChangeNotifier } from '../../../domain/usecases/adapter-interfaces/StatusChangeNotifier';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type { Project } from '../../../domain/entities/Project';
import type { Issue } from '../../../domain/entities/Issue';

const ISSUE_URL = 'https://github.com/acme/widgets/issues/7';
const STATUS_FIELD_ID = 'status-field';
const STORY_FIELD_ID = 'story-field';
const AWAITING_OWNER_ID = 'opt-awaiting-owner';

const project = mock<Project>({
  id: 'project-1',
  status: {
    fieldId: STATUS_FIELD_ID,
    statuses: [{ id: AWAITING_OWNER_ID, name: 'Awaiting Owner' }],
  },
  story: { fieldId: STORY_FIELD_ID },
});

const issue = mock<Issue>({ url: ISSUE_URL, itemId: 'item-7' });

const build = (graphqlProjectItemRepository: GraphqlProjectItemRepository) => {
  const notifier = mock<StatusChangeNotifier>();
  notifier.notifyStatusChanged.mockResolvedValue(undefined);
  const repository = new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    graphqlProjectItemRepository,
    mock<LocalStorageCacheRepository>(),
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    mock<LocalStorageRepository>(),
    'dummy-gh-token',
    undefined,
    undefined,
    notifier,
  );
  return { repository, notifier };
};

describe('ApiV3CheerioRestIssueRepository.updateStatus status-change notification', () => {
  it('notifies the console exactly once with the issue URL after a successful Status write', async () => {
    const graphql = mock<GraphqlProjectItemRepository>();
    graphql.updateProjectField.mockResolvedValue('applied');
    const { repository, notifier } = build(graphql);

    await repository.updateStatus(project, issue, AWAITING_OWNER_ID);

    expect(graphql.updateProjectField).toHaveBeenCalledWith(
      'project-1',
      STATUS_FIELD_ID,
      'item-7',
      { singleSelectOptionId: AWAITING_OWNER_ID },
    );
    expect(notifier.notifyStatusChanged).toHaveBeenCalledTimes(1);
    expect(notifier.notifyStatusChanged).toHaveBeenCalledWith(ISSUE_URL);
  });

  it('sends no notification when the GitHub Status write fails', async () => {
    const graphql = mock<GraphqlProjectItemRepository>();
    graphql.updateProjectField.mockRejectedValue(
      new Error('GitHub write failed'),
    );
    const { repository, notifier } = build(graphql);

    await expect(
      repository.updateStatus(project, issue, AWAITING_OWNER_ID),
    ).rejects.toThrow('GitHub write failed');
    expect(notifier.notifyStatusChanged).not.toHaveBeenCalled();
  });

  it('sends no notification when the Status write was skipped', async () => {
    const graphql = mock<GraphqlProjectItemRepository>();
    graphql.updateProjectField.mockResolvedValue('skipped');
    const { repository, notifier } = build(graphql);

    await repository.updateStatus(project, issue, AWAITING_OWNER_ID);

    expect(notifier.notifyStatusChanged).not.toHaveBeenCalled();
  });

  it('sends no notification for a write of a field other than Status', async () => {
    const graphql = mock<GraphqlProjectItemRepository>();
    graphql.updateProjectField.mockResolvedValue('applied');
    const { repository, notifier } = build(graphql);

    await repository.updateStoryByProjectItemId(
      mock<Project & { story: NonNullable<Project['story']> }>({
        id: 'project-1',
        story: { fieldId: STORY_FIELD_ID },
      }),
      'item-7',
      'story-opt',
    );

    expect(graphql.updateProjectField).toHaveBeenCalledTimes(1);
    expect(notifier.notifyStatusChanged).not.toHaveBeenCalled();
  });
});
