import type { Comment } from '../../domain/Comment';
export type LocalCommentRepository = {
  listByProjectItem: (projectItemId: string) => Promise<Comment[]>;
  replaceForProjectItem: (
    projectItemId: string,
    comments: Comment[],
  ) => Promise<void>;
};
