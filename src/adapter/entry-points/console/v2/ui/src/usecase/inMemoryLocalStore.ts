import type { Comment } from '../domain/Comment';
import type { PendingOperation } from '../domain/PendingOperation';
import type { Project } from '../domain/Project';
import type { ProjectItem } from '../domain/ProjectItem';
import type { ProjectItemDetail } from '../domain/ProjectItemDetail';
import type { Story } from '../domain/Story';
import type { SyncCursor } from '../domain/SyncCursor';
import type { ScreenDataSnapshot } from './adapter-interface/localScreenSnapshotRepository';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ScreenData } from './screenData';
export const createInMemoryLocalStore = (): LocalStoreRepositories => {
  const projects = new Map<string, Project>();
  const stories = new Map<string, Story[]>();
  const items = new Map<string, ProjectItem[]>();
  const details = new Map<string, ProjectItemDetail>();
  const comments = new Map<string, Comment[]>();
  const operations = new Map<string, Map<string, PendingOperation>>();
  const cursors = new Map<string, SyncCursor>();
  const screens = new Map<string, ScreenData>();
  const projectOperations = (pjcode: string) => {
    let value = operations.get(pjcode);
    if (!value) {
      value = new Map();
      operations.set(pjcode, value);
    }
    return value;
  };
  return {
    projectRepository: {
      load: async (pjcode) => projects.get(pjcode),
      save: async (project) => {
        projects.set(project.pjcode, project);
      },
    },
    storyRepository: {
      listByProject: async (pjcode) => [...(stories.get(pjcode) ?? [])],
      replaceAll: async (pjcode, value) => {
        stories.set(pjcode, [...value]);
      },
    },
    projectItemRepository: {
      listByProject: async (pjcode) => [...(items.get(pjcode) ?? [])],
      replaceAll: async (pjcode, value) => {
        items.set(pjcode, [...value]);
      },
      upsertMany: async (pjcode, value) => {
        const current = items.get(pjcode) ?? [];
        const byId = new Map(current.map((item) => [item.projectItemId, item]));
        for (const item of value) byId.set(item.projectItemId, item);
        items.set(pjcode, [...byId.values()]);
      },
      deleteMany: async (pjcode, ids) => {
        const deleted = new Set(ids);
        items.set(
          pjcode,
          (items.get(pjcode) ?? []).filter(
            (item) => !deleted.has(item.projectItemId),
          ),
        );
      },
    },
    projectItemDetailRepository: {
      find: async (id) => details.get(id),
      save: async (detail) => {
        details.set(detail.projectItemId, detail);
      },
    },
    commentRepository: {
      listByProjectItem: async (id) => [...(comments.get(id) ?? [])],
      replaceForProjectItem: async (id, value) => {
        comments.set(id, [...value]);
      },
    },
    pendingOperationRepository: {
      listByProject: async (pjcode) =>
        [...projectOperations(pjcode).values()].sort(
          (a, b) =>
            a.createdAt.getTime() - b.createdAt.getTime() ||
            a.operationId.localeCompare(b.operationId),
        ),
      find: async (pjcode, id) => projectOperations(pjcode).get(id),
      save: async (pjcode, operation) => {
        projectOperations(pjcode).set(operation.operationId, operation);
      },
      delete: async (pjcode, id) => {
        projectOperations(pjcode).delete(id);
      },
    },
    syncCursorRepository: {
      load: async (pjcode) => cursors.get(pjcode),
      save: async (cursor) => {
        cursors.set(cursor.pjcode, cursor);
      },
    },
    syncPatchRepository: {
      applySyncPatch: async (pjcode, patch) => {
        const currentItems = items.get(pjcode) ?? [];
        const nextItemsById = new Map(
          currentItems.map((item) => [item.projectItemId, item]),
        );
        for (const item of patch.upserts) {
          if (Number.isNaN(item.updatedAt.getTime()))
            throw new Error('Malformed row');
          if (
            item.nextActionDate !== null &&
            Number.isNaN(item.nextActionDate.getTime())
          )
            throw new Error('Malformed row');
          nextItemsById.set(item.projectItemId, item);
        }
        if (
          patch.cursor.lastFullSyncAt !== null &&
          Number.isNaN(patch.cursor.lastFullSyncAt.getTime())
        )
          throw new Error('Malformed row');
        const deletedIds = new Set(patch.deletedProjectItemIds);
        const nextItems = [...nextItemsById.values()].filter(
          (item) => !deletedIds.has(item.projectItemId),
        );
        items.set(pjcode, nextItems);
        cursors.set(pjcode, patch.cursor);
      },
    },
    screenSnapshotRepository: {
      load: async (url) => screens.get(url),
      save: async (screen: ScreenDataSnapshot) => {
        screens.set(screen.snapshot.screenUrl, {
          ...screen,
          rejectedOperationCount:
            'rejectedOperationCount' in screen
              ? screen.rejectedOperationCount
              : 0,
        });
      },
    },
  };
};
