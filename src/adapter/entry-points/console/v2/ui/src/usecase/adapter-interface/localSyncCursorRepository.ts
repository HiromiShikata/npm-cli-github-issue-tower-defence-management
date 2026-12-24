import type { SyncCursor } from '../../domain/SyncCursor';
export type LocalSyncCursorRepository = {
  load: (pjcode: string) => Promise<SyncCursor | undefined>;
  save: (cursor: SyncCursor) => Promise<void>;
};
