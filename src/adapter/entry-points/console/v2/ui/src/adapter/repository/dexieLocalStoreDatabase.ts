import Dexie, { type Table } from 'dexie';
import type {
  CommentRow,
  PendingOperationRow,
  ProjectItemDetailRow,
  ProjectItemRow,
  ProjectPreparationLimitListRow,
  ProjectRow,
  ScreenSnapshotRow,
  StoryRow,
  SyncCursorRow,
} from './dexieLocalStoreMapping';

export const V2_LOCAL_DATABASE_NAME = 'tdpm-console-v2';
export const V2_LOCAL_DATABASE_VERSION = 2;

export class DexieLocalStoreDatabase extends Dexie {
  projects!: Table<ProjectRow, string>;
  stories!: Table<StoryRow, [string, string]>;
  projectItems!: Table<ProjectItemRow, [string, string]>;
  projectItemDetails!: Table<ProjectItemDetailRow, string>;
  comments!: Table<CommentRow, [string, string]>;
  pendingOperations!: Table<PendingOperationRow, [string, string]>;
  syncCursors!: Table<SyncCursorRow, string>;
  screenSnapshots!: Table<ScreenSnapshotRow, string>;
  projectPreparationLimitLists!: Table<ProjectPreparationLimitListRow, string>;

  constructor(indexedDB: IDBFactory) {
    super(V2_LOCAL_DATABASE_NAME, { indexedDB });
    this.version(V2_LOCAL_DATABASE_VERSION).stores({
      projects: 'pjcode',
      stories: '[pjcode+storyOptionId], pjcode',
      projectItems: '[pjcode+projectItemId], [pjcode+storyOptionId], pjcode',
      projectItemDetails: 'projectItemId',
      comments: '[projectItemId+commentId], projectItemId',
      pendingOperations:
        '[pjcode+operationId], [pjcode+createdAt+operationId], pjcode',
      syncCursors: 'pjcode',
      screenSnapshots: 'screenUrl',
      projectPreparationLimitLists: 'id',
    });
  }
}
