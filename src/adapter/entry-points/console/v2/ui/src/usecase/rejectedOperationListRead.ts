import type { PendingOperationKind } from '../domain/PendingOperation';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';

export type RejectedOperationListEntry = {
  operationId: string;
  kind: PendingOperationKind;
  targetLabel: string;
  reason: string | null;
  failedAt: Date | null;
};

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
        const targetLabel =
          operation.projectItemId === null
            ? operation.kind === 'Story'
              ? ((operation.value.storyOptionId === null
                  ? null
                  : storyById.get(operation.value.storyOptionId)?.name) ??
                project?.name ??
                pjcode)
              : (project?.name ?? pjcode)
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
