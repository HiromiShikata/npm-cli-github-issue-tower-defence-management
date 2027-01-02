import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectPreparationLimitList } from '../../domain/ProjectPreparationLimit';
import {
  DexieLocalStoreDatabase,
  V2_LOCAL_DATABASE_NAME,
  V2_LOCAL_DATABASE_VERSION,
} from './dexieLocalStoreDatabase';
import { createDexieProjectPreparationLimitRepository } from './dexieProjectPreparationLimitRepository';

const date = (value: string) => new Date(value);
const list = (syncedAt: string): ProjectPreparationLimitList => ({
  projects: [
    {
      pjcode: 'project-a',
      repositoryNameWithOwner: 'owner/repository-a',
      maximumPreparingIssuesCount: 3,
    },
    { pjcode: 'project-b', maximumPreparingIssuesCount: null },
  ],
  syncedAt: date(syncedAt),
});

let database: DexieLocalStoreDatabase;

describe('createDexieProjectPreparationLimitRepository', () => {
  beforeEach(() => {
    database = new DexieLocalStoreDatabase(new IDBFactory());
  });
  afterEach(() => database.close());

  it('loads null before a list is saved and round-trips the held list', async () => {
    await database.open();
    const repository = createDexieProjectPreparationLimitRepository(database);
    const heldList = list('2026-12-25T00:00:00.000Z');

    await expect(repository.load()).resolves.toBeNull();
    await repository.save(heldList);

    await expect(repository.load()).resolves.toEqual(heldList);
  });

  it('replaces the single held list when saving again', async () => {
    await database.open();
    const repository = createDexieProjectPreparationLimitRepository(database);
    const firstList = list('2026-12-24T00:00:00.000Z');
    const secondList = {
      projects: [{ pjcode: 'project-c', maximumPreparingIssuesCount: 0 }],
      syncedAt: date('2026-12-25T00:00:00.000Z'),
    };

    await repository.save(firstList);
    await repository.save(secondList);

    await expect(repository.load()).resolves.toEqual(secondList);
    await expect(database.projectPreparationLimitLists.count()).resolves.toBe(
      1,
    );
  });

  it('creates the current version with the project preparation limit list table', async () => {
    await database.open();

    expect(database.verno).toBe(V2_LOCAL_DATABASE_VERSION);
    expect(database.tables.map((table) => table.name)).toContain(
      'projectPreparationLimitLists',
    );
  });

  it('upgrades a version 1 database without losing its existing project data', async () => {
    const legacyIndexedDB = new IDBFactory();
    const legacyDatabase = new Dexie(V2_LOCAL_DATABASE_NAME, {
      indexedDB: legacyIndexedDB,
    });
    legacyDatabase.version(1).stores({
      projects: 'pjcode',
      stories: '[pjcode+storyOptionId], pjcode',
      projectItems: '[pjcode+projectItemId], [pjcode+storyOptionId], pjcode',
      projectItemDetails: 'projectItemId',
      comments: '[projectItemId+commentId], projectItemId',
      pendingOperations:
        '[pjcode+operationId], [pjcode+createdAt+operationId], pjcode',
      syncCursors: 'pjcode',
      screenSnapshots: 'screenUrl',
    });
    await legacyDatabase.open();
    await legacyDatabase.table('projects').put({
      pjcode: 'project-a',
      name: 'Project A',
      githubProjectUrl: 'https://github.com/example/project-a',
    });
    legacyDatabase.close();

    database = new DexieLocalStoreDatabase(legacyIndexedDB);
    await database.open();
    const repository = createDexieProjectPreparationLimitRepository(database);

    await expect(database.projects.get('project-a')).resolves.toEqual({
      pjcode: 'project-a',
      name: 'Project A',
      githubProjectUrl: 'https://github.com/example/project-a',
    });
    await expect(repository.load()).resolves.toBeNull();
    expect(database.verno).toBe(V2_LOCAL_DATABASE_VERSION);
    expect(database.name).toBe(V2_LOCAL_DATABASE_NAME);
  });
});
