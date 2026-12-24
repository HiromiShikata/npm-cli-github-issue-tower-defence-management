import type { LocalCommentRepository } from './localCommentRepository';
import type { LocalPendingOperationRepository } from './localPendingOperationRepository';
import type { LocalProjectItemDetailRepository } from './localProjectItemDetailRepository';
import type { LocalProjectItemRepository } from './localProjectItemRepository';
import type { LocalProjectRepository } from './localProjectRepository';
import type { LocalScreenSnapshotRepository } from './localScreenSnapshotRepository';
import type { LocalStoryRepository } from './localStoryRepository';
import type { LocalSyncCursorRepository } from './localSyncCursorRepository';
export type LocalStoreRepositories = {
  projectRepository: LocalProjectRepository;
  storyRepository: LocalStoryRepository;
  projectItemRepository: LocalProjectItemRepository;
  projectItemDetailRepository: LocalProjectItemDetailRepository;
  commentRepository: LocalCommentRepository;
  pendingOperationRepository: LocalPendingOperationRepository;
  syncCursorRepository: LocalSyncCursorRepository;
  screenSnapshotRepository: LocalScreenSnapshotRepository;
};
