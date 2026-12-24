import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ScreenItemDetail } from './screenData';

export const screenItemDetailLoad =
  (localStore: LocalStoreRepositories) =>
  async (projectItemId: string): Promise<ScreenItemDetail> => {
    const detail =
      await localStore.projectItemDetailRepository.find(projectItemId);
    const comments =
      await localStore.commentRepository.listByProjectItem(projectItemId);
    return {
      projectItemId,
      detail: detail ?? null,
      comments: [...comments].sort(
        (left, right) => left.createdAt.getTime() - right.createdAt.getTime(),
      ),
    };
  };
