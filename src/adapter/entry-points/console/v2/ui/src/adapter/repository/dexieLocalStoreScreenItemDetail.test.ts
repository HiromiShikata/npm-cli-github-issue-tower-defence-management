import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Comment } from '../../domain/Comment';
import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';
import type { ScreenData } from '../../usecase/screenData';
import { dexieOpenLocalStore } from './dexieLocalStore';

const date = new Date('2026-12-24T12:34:56.789Z');
const project = {
  pjcode: 'project-a',
  name: 'Project A',
  githubProjectUrl: 'https://github.com/example/project-a',
};
const detail: ProjectItemDetail = {
  projectItemId: 'item-a',
  body: 'Body',
  updatedAt: date,
};
const comment: Comment = {
  commentId: 'comment-a',
  projectItemId: 'item-a',
  author: 'owner',
  body: 'Comment',
  createdAt: date,
};
const screenWithItemDetail: ScreenData = {
  snapshot: {
    screenUrl: '/projects/project-a/item-a',
    revision: 7,
    pinnedAt: date,
  },
  project,
  stories: [],
  items: [],
  rejectedOperationCount: 0,
  itemDetail: {
    projectItemId: 'item-a',
    detail,
    comments: [comment],
  },
};
const screenWithoutItemDetail: ScreenData = {
  snapshot: {
    screenUrl: '/projects/project-a',
    revision: 7,
    pinnedAt: date,
  },
  project,
  stories: [],
  items: [],
  rejectedOperationCount: 0,
};

type LocalStore = Awaited<ReturnType<typeof dexieOpenLocalStore>>;
let store: LocalStore;

describe('dexie screen item detail persistence', () => {
  beforeEach(async () => {
    store = await dexieOpenLocalStore({ indexedDB: new IDBFactory() });
  });
  afterEach(() => store.close());

  it('round-trips a pinned screen with item detail and preserves dates', async () => {
    await store.repositories.screenSnapshotRepository.save(
      screenWithItemDetail,
    );

    const restored = await store.repositories.screenSnapshotRepository.load(
      '/projects/project-a/item-a',
    );
    expect(restored).toEqual(screenWithItemDetail);
    expect(restored?.snapshot.pinnedAt).toBeInstanceOf(Date);
    expect(restored?.itemDetail?.detail?.updatedAt).toBeInstanceOf(Date);
    expect(restored?.itemDetail?.comments[0].createdAt).toBeInstanceOf(Date);
  });

  it('loads a screen stored without item detail without adding the key', async () => {
    await store.repositories.screenSnapshotRepository.save(
      screenWithoutItemDetail,
    );

    const restored = await store.repositories.screenSnapshotRepository.load(
      '/projects/project-a',
    );
    expect(restored).toEqual(screenWithoutItemDetail);
    expect(restored && 'itemDetail' in restored).toBe(false);
  });
});
