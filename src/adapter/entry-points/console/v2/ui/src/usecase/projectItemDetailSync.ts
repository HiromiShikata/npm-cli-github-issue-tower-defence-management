import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerProjectItemDetailGateway } from './adapter-interface/serverProjectItemDetailGateway';

export const projectItemDetailSync =
  (
    gateway: ServerProjectItemDetailGateway,
    localStore: LocalStoreRepositories,
  ) =>
  async (pjcode: string, projectItemId: string) => {
    const result = await gateway.readProjectItemDetail(pjcode, projectItemId);
    if (result.kind === 'found') {
      await localStore.projectItemDetailRepository.save(result.detail);
      await localStore.commentRepository.replaceForProjectItem(
        projectItemId,
        result.comments,
      );
    }
    if (result.kind === 'notFound') {
      await localStore.projectItemDetailRepository.delete(projectItemId);
      await localStore.commentRepository.replaceForProjectItem(
        projectItemId,
        [],
      );
    }
    return result.kind;
  };
