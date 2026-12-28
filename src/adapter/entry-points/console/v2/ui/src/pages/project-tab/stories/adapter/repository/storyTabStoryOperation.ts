import { PROJECT_TARGETED_PENDING_OPERATION_KINDS } from '../../../../../domain/PendingOperation';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import { OFFLINE_STORY_OPTION_ID_PREFIX } from '../../../../../domain/SyncReconciliation';
import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../../../../usecase/adapter-interface/localStoreRepositories';
import type { PendingOperationDraft } from '../../../../../usecase/pendingOperationCreate';
import { pendingOperationCreate } from '../../../../../usecase/pendingOperationCreate';
import {
  itemsAfterStoryDeletion,
  storiesAfterDeletion,
} from '../../domain/storyTabLocalStoryChange';
import { storiesOrderedByColor } from '../../domain/storyTabStoryOrder';

const applyLocalStoryChange = async (
  localStore: LocalStoreRepositories,
  pjcode: string,
  draft: PendingOperationDraft,
  clock: Clock,
): Promise<void> => {
  if (draft.kind === 'StorySortByColor') {
    const stories = await localStore.storyRepository.listByProject(pjcode);
    await localStore.storyRepository.replaceAll(
      pjcode,
      storiesOrderedByColor(stories),
    );
    return;
  }
  if (draft.kind === 'StoryAdd') {
    const stories = await localStore.storyRepository.listByProject(pjcode);
    const nextOrder = stories.reduce(
      (maximum, story) => Math.max(maximum, story.order + 1),
      0,
    );
    await localStore.storyRepository.replaceAll(pjcode, [
      ...stories,
      {
        storyOptionId: `${OFFLINE_STORY_OPTION_ID_PREFIX}${draft.operationId}`,
        name: draft.value.storyName,
        color: draft.value.color,
        description: '',
        order: nextOrder,
      },
    ]);
    return;
  }
  if (draft.kind === 'DeleteStory') {
    const { storyOptionId } = draft.value;
    const stories = await localStore.storyRepository.listByProject(pjcode);
    await localStore.storyRepository.replaceAll(
      pjcode,
      storiesAfterDeletion(stories, storyOptionId),
    );
    const items = await localStore.projectItemRepository.listByProject(pjcode);
    await localStore.projectItemRepository.replaceAll(
      pjcode,
      itemsAfterStoryDeletion(items, storyOptionId),
    );
    return;
  }
  if (draft.kind === 'CreateIssue') {
    const stories = await localStore.storyRepository.listByProject(pjcode);
    const story = stories.find(
      (candidate) => candidate.name === draft.value.storyName,
    );
    const items = await localStore.projectItemRepository.listByProject(pjcode);
    const pending: ProjectItem = {
      projectItemId: `pending-issue-${draft.operationId}`,
      kind: 'Issue',
      number: 0,
      title: draft.value.title,
      status: 'Todo',
      storyOptionId: story?.storyOptionId ?? null,
      agent: draft.value.agentOptionId,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: clock.now(),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    };
    await localStore.projectItemRepository.replaceAll(pjcode, [
      ...items,
      pending,
    ]);
  }
};

export const storyTabStoryOperation =
  ({
    localStore,
    clock,
  }: {
    localStore: LocalStoreRepositories;
    clock: Clock;
  }) =>
  async ({
    pjcode,
    screenUrl,
    draft,
  }: {
    pjcode: string;
    screenUrl: string;
    draft: PendingOperationDraft;
  }) => {
    await applyLocalStoryChange(localStore, pjcode, draft, clock);
    const operationDraft: PendingOperationDraft =
      PROJECT_TARGETED_PENDING_OPERATION_KINDS.includes(
        draft.kind as (typeof PROJECT_TARGETED_PENDING_OPERATION_KINDS)[number],
      )
        ? ({ ...draft, projectItemId: null } as PendingOperationDraft)
        : draft;
    return pendingOperationCreate({ localStore, clock })({
      pjcode,
      screenUrl,
      draft: operationDraft,
    });
  };
