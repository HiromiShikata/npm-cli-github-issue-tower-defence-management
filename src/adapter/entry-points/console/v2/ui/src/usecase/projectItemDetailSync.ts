import type { ProjectItemDetail } from '../domain/ProjectItemDetail';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerProjectItemDetailGateway } from './adapter-interface/serverProjectItemDetailGateway';

export const projectItemDetailSync =
  (
    gateway: ServerProjectItemDetailGateway,
    localStore: LocalStoreRepositories,
    onFound?: (detail: ProjectItemDetail) => void,
  ) =>
  async (pjcode: string, projectItemId: string) => {
    const result = await gateway.readProjectItemDetail(pjcode, projectItemId);
    if (result.kind === 'found') {
      await localStore.projectItemDetailRepository.save(result.detail);
      await localStore.commentRepository.replaceForProjectItem(
        projectItemId,
        result.comments,
      );
      onFound?.(result.detail);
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
