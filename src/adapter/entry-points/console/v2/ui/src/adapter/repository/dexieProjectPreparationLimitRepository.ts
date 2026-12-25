import type { ProjectPreparationLimitList } from '../../domain/ProjectPreparationLimit';
import type { LocalProjectPreparationLimitRepository } from '../../usecase/adapter-interface/localProjectPreparationLimitRepository';
import type { DexieLocalStoreDatabase } from './dexieLocalStoreDatabase';
import {
  fromProjectPreparationLimitListRow,
  toProjectPreparationLimitListRow,
} from './dexieLocalStoreMapping';

export const createDexieProjectPreparationLimitRepository = (
  database: DexieLocalStoreDatabase,
): LocalProjectPreparationLimitRepository => ({
  load: async (): Promise<ProjectPreparationLimitList | null> => {
    const row = await database.projectPreparationLimitLists.get('current');
    return row === undefined ? null : fromProjectPreparationLimitListRow(row);
  },
  save: async (list) => {
    await database.projectPreparationLimitLists.put(
      toProjectPreparationLimitListRow(list),
    );
  },
});
