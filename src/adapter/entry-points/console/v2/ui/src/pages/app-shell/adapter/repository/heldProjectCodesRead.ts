import { DexieLocalStoreDatabase } from '../../../../adapter/repository/dexieLocalStoreDatabase';
import type { Project } from '../../../../domain/Project';

export const heldProjectsRead = async (): Promise<Project[]> => {
  const database = new DexieLocalStoreDatabase(globalThis.indexedDB);
  try {
    await database.open();
    const projects = await database.projects.toArray();
    return projects;
  } finally {
    database.close();
  }
};
