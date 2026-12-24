import { describe, expect, it } from 'vitest';
import type { Comment } from '../domain/Comment';
import type { ProjectItemDetail } from '../domain/ProjectItemDetail';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { pendingOperationCreate } from './pendingOperationCreate';
import { screenDataReadLatest } from './screenDataReadLatest';
import { screenItemDetailLoad } from './screenItemDetailLoad';
import { screenSnapshotRead } from './screenSnapshotRead';
import { screenSnapshotReload } from './screenSnapshotReload';

const project = { pjcode: 'p', name: 'Project', githubProjectUrl: 'u' };
const detail: ProjectItemDetail = {
  projectItemId: 'item-1',
  body: 'Initial body',
  updatedAt: new Date('2026-12-24T00:00:00Z'),
};
const oldestComment: Comment = {
  commentId: 'comment-oldest',
  projectItemId: 'item-1',
  author: 'owner',
  body: 'Oldest comment',
  createdAt: new Date('2026-12-24T00:00:01Z'),
};
const newestComment: Comment = {
  commentId: 'comment-newest',
  projectItemId: 'item-1',
  author: 'owner',
  body: 'Newest comment',
  createdAt: new Date('2026-12-24T00:00:02Z'),
};

const prepareLocalStore = async () => {
  const localStore = createInMemoryLocalStore();
  await localStore.projectRepository.save(project);
  await localStore.projectItemDetailRepository.save(detail);
  await localStore.commentRepository.replaceForProjectItem('item-1', [
    newestComment,
    oldestComment,
  ]);
  return localStore;
};

describe('screen item detail', () => {
  it('loads item detail and comments oldest first', async () => {
    const localStore = await prepareLocalStore();

    await expect(screenItemDetailLoad(localStore)('item-1')).resolves.toEqual({
      projectItemId: 'item-1',
      detail,
      comments: [oldestComment, newestComment],
    });
    await expect(screenItemDetailLoad(localStore)('missing')).resolves.toEqual({
      projectItemId: 'missing',
      detail: null,
      comments: [],
    });
  });

  it('pins item detail in read, reload, and submit screens', async () => {
    const localStore = await prepareLocalStore();
    const clock = createInMemoryClock();
    const read = await screenDataReadLatest({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/p',
      itemDetailProjectItemId: 'item-1',
    });
    const reload = await screenSnapshotReload({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/p',
      itemDetailProjectItemId: 'item-1',
    });
    const submit = await pendingOperationCreate({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/p',
      itemDetailProjectItemId: 'item-1',
      draft: {
        operationId: 'operation-1',
        kind: 'SetStatus',
        projectItemId: 'item-1',
        change: { field: 'status', status: 'new' },
      },
    });

    if (read.kind !== 'read') throw new Error('Expected a read result');
    if (reload.kind !== 'reloaded') throw new Error('Expected a reload result');
    if (submit.kind !== 'created') throw new Error('Expected a submit result');
    const expectedItemDetail = {
      projectItemId: 'item-1',
      detail,
      comments: [oldestComment, newestComment],
    };
    expect(read.screen.itemDetail).toEqual(expectedItemDetail);
    expect(reload.screen.itemDetail).toEqual(expectedItemDetail);
    expect(submit.screen.itemDetail).toEqual(expectedItemDetail);
    expect(await localStore.screenSnapshotRepository.load('/p')).toEqual(
      submit.screen,
    );
  });

  it('keeps the pinned detail unchanged until a submit or reload', async () => {
    const localStore = await prepareLocalStore();
    const clock = createInMemoryClock();
    const result = await screenDataReadLatest({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/p',
      itemDetailProjectItemId: 'item-1',
    });
    if (result.kind !== 'read') throw new Error('Expected a read result');

    await localStore.projectItemDetailRepository.save({
      ...detail,
      body: 'Updated body',
    });
    await localStore.commentRepository.replaceForProjectItem('item-1', [
      {
        ...newestComment,
        body: 'Updated comment',
      },
    ]);

    const pinned = await screenSnapshotRead({ localStore })('/p');
    if (pinned.kind !== 'pinned') throw new Error('Expected a pinned screen');
    expect(pinned.screen).toEqual(result.screen);
  });

  it('removes comments from the submitted screen for DeleteAllComments', async () => {
    const localStore = await prepareLocalStore();
    const result = await pendingOperationCreate({
      localStore,
      clock: createInMemoryClock(),
    })({
      pjcode: 'p',
      screenUrl: '/p',
      itemDetailProjectItemId: 'item-1',
      draft: {
        operationId: 'operation-delete-comments',
        kind: 'DeleteAllComments',
        projectItemId: 'item-1',
        change: { field: 'none' },
      },
    });
    if (result.kind !== 'created') throw new Error('Expected a submit result');
    expect(result.screen.itemDetail?.comments).toEqual([]);
  });

  it('does not add item detail when no item detail project item is requested', async () => {
    const localStore = await prepareLocalStore();
    const clock = createInMemoryClock();
    const read = await screenDataReadLatest({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/read',
    });
    const reload = await screenSnapshotReload({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/reload',
    });
    const submit = await pendingOperationCreate({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/submit',
      draft: {
        operationId: 'operation-no-detail',
        kind: 'SetStatus',
        projectItemId: 'item-1',
        change: { field: 'status', status: 'new' },
      },
    });

    if (read.kind !== 'read') throw new Error('Expected a read result');
    if (reload.kind !== 'reloaded') throw new Error('Expected a reload result');
    if (submit.kind !== 'created') throw new Error('Expected a submit result');
    expect('itemDetail' in read.screen).toBe(false);
    expect('itemDetail' in reload.screen).toBe(false);
    expect('itemDetail' in submit.screen).toBe(false);
  });
});
