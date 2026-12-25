import type { Comment } from '../../domain/Comment';
import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';

export type ServerProjectItemDetailReadResult =
  | { kind: 'found'; detail: ProjectItemDetail; comments: Comment[] }
  | { kind: 'notFound' }
  | { kind: 'notReached' };

export type ServerProjectItemDetailGateway = {
  readProjectItemDetail: (
    pjcode: string,
    projectItemId: string,
  ) => Promise<ServerProjectItemDetailReadResult>;
};
