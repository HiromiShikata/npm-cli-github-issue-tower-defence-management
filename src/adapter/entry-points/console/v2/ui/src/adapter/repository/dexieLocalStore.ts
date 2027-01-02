import type { LocalStoreRepositories } from '../../usecase/adapter-interface/localStoreRepositories';
import {
  DexieLocalStoreDatabase,
  V2_LOCAL_DATABASE_NAME,
  V2_LOCAL_DATABASE_VERSION,
} from './dexieLocalStoreDatabase';
import {
  fromCommentRow,
  fromPendingOperationRow,
  fromProjectItemDetailRow,
  fromProjectItemRow,
  fromProjectRow,
  fromScreenSnapshotRow,
  fromStoryRow,
  fromSyncCursorRow,
  toCommentRow,
  toPendingOperationRow,
  toProjectItemDetailRow,
  toProjectItemRow,
  toProjectRow,
  toScreenSnapshotRow,
  toStoryRow,
  toSyncCursorRow,
} from './dexieLocalStoreMapping';
import { screenSnapshotSaveNotify } from './screenSnapshotSaveEvents';

export type DexieLocalStore = {
  repositories: LocalStoreRepositories;
  close: () => void;
};

export const dexieOpenLocalStore = async (
  options: { indexedDB?: IDBFactory } = {},
): Promise<DexieLocalStore> => {
  const sourceIndexedDB = options.indexedDB ?? globalThis.indexedDB;
  const indexedDB = {
    open: (...arguments_: Parameters<IDBFactory['open']>) => {
      const request = sourceIndexedDB.open(...arguments_);
      if (!('addEventListener' in request)) {
        let onerror: ((event?: Event) => void) | null = null;
        Object.defineProperty(request, 'onerror', {
          configurable: true,
          get: () => onerror,
          set: (handler: ((event?: Event) => void) | null) => {
            onerror =
              handler === null
                ? null
                : (event) =>
                    handler(
                      event ??
                        ({
                          target: { error: (request as IDBRequest).error },
                        } as unknown as Event),
                    );
          },
        });
      }
      return request;
    },
  } as unknown as IDBFactory;
  const database = new DexieLocalStoreDatabase(indexedDB);
  try {
    await database.open();
  } catch (error) {
    database.close();
    throw error;
  }
  const repositories: LocalStoreRepositories = {
    projectRepository: {
      load: async (pjcode) => {
        const row = await database.projects.get(pjcode);
        return row === undefined ? undefined : fromProjectRow(row);
      },
      save: async (project) => {
        await database.projects.put(toProjectRow(project));
      },
    },
    storyRepository: {
      listByProject: async (pjcode) => {
        const rows = (await database.stories.toArray()).filter(
          (row) => row.pjcode === pjcode,
        );
        return rows.map(fromStoryRow);
      },
      replaceAll: async (pjcode, stories) =>
        database.transaction('rw', database.stories, async () => {
          const rows = stories.map((story) => toStoryRow(pjcode, story));
          const current = await database.stories.toArray();
          await database.stories.bulkDelete(
            current
              .filter((row) => row.pjcode === pjcode)
              .map(
                (row) => [row.pjcode, row.storyOptionId] as [string, string],
              ),
          );
          await database.stories.bulkPut(rows);
        }),
    },
    projectItemRepository: {
      listByProject: async (pjcode) => {
        const rows = (await database.projectItems.toArray()).filter(
          (row) => row.pjcode === pjcode,
        );
        return rows.map(fromProjectItemRow);
      },
      replaceAll: async (pjcode, items) =>
        database.transaction('rw', database.projectItems, async () => {
          const rows = items.map((item) => toProjectItemRow(pjcode, item));
          const current = await database.projectItems.toArray();
          await database.projectItems.bulkDelete(
            current
              .filter((row) => row.pjcode === pjcode)
              .map(
                (row) => [row.pjcode, row.projectItemId] as [string, string],
              ),
          );
          await database.projectItems.bulkPut(rows);
        }),
      upsertMany: async (pjcode, items) =>
        database.transaction('rw', database.projectItems, async () => {
          await database.projectItems.bulkPut(
            items.map((item) => toProjectItemRow(pjcode, item)),
          );
        }),
      deleteMany: async (pjcode, projectItemIds) =>
        database.transaction('rw', database.projectItems, async () => {
          await database.projectItems.bulkDelete(
            projectItemIds.map(
              (projectItemId) => [pjcode, projectItemId] as [string, string],
            ),
          );
        }),
    },
    projectItemDetailRepository: {
      find: async (projectItemId) => {
        const row = await database.projectItemDetails.get(projectItemId);
        return row === undefined ? undefined : fromProjectItemDetailRow(row);
      },
      save: async (detail) => {
        await database.projectItemDetails.put(toProjectItemDetailRow(detail));
      },
      delete: async (projectItemId) => {
        await database.projectItemDetails.delete(projectItemId);
      },
    },
    commentRepository: {
      listByProjectItem: async (projectItemId) =>
        (await database.comments.toArray())
          .filter((row) => row.projectItemId === projectItemId)
          .map(fromCommentRow),
      replaceForProjectItem: async (projectItemId, comments) =>
        database.transaction('rw', database.comments, async () => {
          const rows = comments.map(toCommentRow);
          const current = await database.comments.toArray();
          await database.comments.bulkDelete(
            current
              .filter((row) => row.projectItemId === projectItemId)
              .map(
                (row) => [row.projectItemId, row.commentId] as [string, string],
              ),
          );
          await database.comments.bulkPut(rows);
        }),
    },
    pendingOperationRepository: {
      listByProject: async (pjcode) =>
        (await database.pendingOperations.toArray())
          .filter((row) => row.pjcode === pjcode)
          .map(fromPendingOperationRow)
          .sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime() ||
              left.operationId.localeCompare(right.operationId),
          ),
      find: async (pjcode, operationId) => {
        const row = await database.pendingOperations.get([pjcode, operationId]);
        return row === undefined ? undefined : fromPendingOperationRow(row);
      },
      save: async (pjcode, operation) => {
        await database.pendingOperations.put(
          toPendingOperationRow(pjcode, operation),
        );
      },
      delete: async (pjcode, operationId) => {
        await database.pendingOperations.delete([pjcode, operationId]);
      },
      claimQueued: async (pjcode, operation) =>
        database.transaction('rw', database.pendingOperations, async () => {
          const row = await database.pendingOperations.get([
            pjcode,
            operation.operationId,
          ]);
          if (
            row === undefined ||
            fromPendingOperationRow(row).state !== 'Queued'
          )
            return false;
          await database.pendingOperations.put(
            toPendingOperationRow(pjcode, operation),
          );
          return true;
        }),
      deleteIfQueued: async (pjcode, operationId) =>
        database.transaction('rw', database.pendingOperations, async () => {
          const row = await database.pendingOperations.get([
            pjcode,
            operationId,
          ]);
          if (row === undefined) return { kind: 'notFound' as const };
          const { state } = fromPendingOperationRow(row);
          if (state !== 'Queued')
            return { kind: 'refused' as const, from: state };
          await database.pendingOperations.delete([pjcode, operationId]);
          return { kind: 'deleted' as const };
        }),
    },
    syncCursorRepository: {
      load: async (pjcode) => {
        const row = await database.syncCursors.get(pjcode);
        return row === undefined ? undefined : fromSyncCursorRow(row);
      },
      save: async (cursor) => {
        await database.syncCursors.put(toSyncCursorRow(cursor));
      },
    },
    syncPatchRepository: {
      applySyncPatch: async (pjcode, patch) =>
        database.transaction(
          'rw',
          database.projectItems,
          database.stories,
          database.projects,
          database.syncCursors,
          async () => {
            const itemRows = patch.upserts.map((item) =>
              toProjectItemRow(pjcode, item),
            );
            const deletedItemKeys = patch.deletedProjectItemIds.map(
              (projectItemId) => [pjcode, projectItemId] as [string, string],
            );
            const storyRows = patch.storyUpserts.map((story) =>
              toStoryRow(pjcode, story),
            );
            const deletedStoryKeys = patch.deletedStoryOptionIds.map(
              (storyOptionId) => [pjcode, storyOptionId] as [string, string],
            );
            const cursorRow = toSyncCursorRow(patch.cursor);
            await database.projectItems.bulkPut(itemRows);
            await database.projectItems.bulkDelete(deletedItemKeys);
            await database.stories.bulkPut(storyRows);
            await database.stories.bulkDelete(deletedStoryKeys);
            if (patch.project)
              await database.projects.put(toProjectRow(patch.project));
            await database.syncCursors.put(cursorRow);
          },
        ),
    },
    screenSnapshotRepository: {
      load: async (screenUrl) => {
        const row = await database.screenSnapshots.get(screenUrl);
        if (row === undefined || typeof row.rejectedOperationCount !== 'number')
          return undefined;
        return fromScreenSnapshotRow(row);
      },
      save: async (screen) => {
        await database.screenSnapshots.put(toScreenSnapshotRow(screen));
        screenSnapshotSaveNotify(screen);
      },
    },
  };
  return { repositories, close: () => database.close() };
};

export { V2_LOCAL_DATABASE_NAME, V2_LOCAL_DATABASE_VERSION };
