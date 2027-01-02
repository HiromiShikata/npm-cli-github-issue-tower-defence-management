import type { PendingOperationKind } from '../domain/PendingOperation';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';

export type RejectedOperationListEntry = {
  operationId: string;
  kind: PendingOperationKind;
  targetLabel: string;
  reason: string | null;
  failedAt: Date | null;
};

const storyOptionIdOf = (value: object): string | null =>
  'storyOptionId' in value && typeof value.storyOptionId === 'string'
    ? value.storyOptionId
    : null;

export const rejectedOperationListRead =
  ({ localStore }: { localStore: LocalStoreRepositories }) =>
  async (pjcode: string): Promise<RejectedOperationListEntry[]> => {
    const operations =
      await localStore.pendingOperationRepository.listByProject(pjcode);
    const [items, stories, project] = await Promise.all([
      localStore.projectItemRepository.listByProject(pjcode),
      localStore.storyRepository.listByProject(pjcode),
      localStore.projectRepository.load(pjcode),
    ]);
    const itemById = new Map(items.map((item) => [item.projectItemId, item]));
    const storyById = new Map(
      stories.map((story) => [story.storyOptionId, story]),
    );
    return operations
      .filter((operation) => operation.state === 'Rejected')
      .sort(
        (left, right) =>
          (left.rejectedAt?.getTime() ?? Number.POSITIVE_INFINITY) -
            (right.rejectedAt?.getTime() ?? Number.POSITIVE_INFINITY) ||
          left.operationId.localeCompare(right.operationId),
      )
      .map((operation) => {
        const storyOptionId = storyOptionIdOf(operation.value);
        const storyName =
          storyOptionId === null
            ? undefined
            : storyById.get(storyOptionId)?.name;
        const targetLabel =
          operation.projectItemId === null
            ? (storyName ?? project?.name ?? pjcode)
            : (() => {
                const item = itemById.get(operation.projectItemId);
                return item === undefined
                  ? operation.projectItemId
                  : `#${item.number} ${item.title}`;
              })();
        return {
          operationId: operation.operationId,
          kind: operation.kind,
          targetLabel,
          reason: operation.rejectionReason,
          failedAt: operation.rejectedAt ?? null,
        };
      });
  };
