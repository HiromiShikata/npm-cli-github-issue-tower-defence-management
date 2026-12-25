import { describe, expect, it } from 'vitest';
import type { Comment } from '../domain/Comment';
import type { ProjectItemDetail } from '../domain/ProjectItemDetail';
import type { ServerProjectItemDetailReadResult } from './adapter-interface/serverProjectItemDetailGateway';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { projectItemDetailSync } from './projectItemDetailSync';

const detail: ProjectItemDetail = {
  projectItemId: 'fictional-item',
  body: 'Stored detail',
  updatedAt: new Date('2026-12-25T00:00:00.000Z'),
};

const comments: Comment[] = [
  {
    commentId: 'fictional-comment',
    projectItemId: 'fictional-item',
    author: 'fictional-author',
    body: 'Stored comment',
    createdAt: new Date('2026-12-25T00:01:00.000Z'),
  },
];

describe('projectItemDetailSync stored data reconciliation', () => {
  it('removes stored detail and comments when the server reports notFound', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectItemDetailRepository.save(detail);
    await localStore.commentRepository.replaceForProjectItem(
      detail.projectItemId,
      comments,
    );
    const gateway = {
      readProjectItemDetail:
        async (): Promise<ServerProjectItemDetailReadResult> => ({
          kind: 'notFound',
        }),
    };

    await expect(
      projectItemDetailSync(gateway, localStore)(
        'fictional-project',
        detail.projectItemId,
      ),
    ).resolves.toBe('notFound');
    await expect(
      localStore.projectItemDetailRepository.find(detail.projectItemId),
    ).resolves.toBeUndefined();
    await expect(
      localStore.commentRepository.listByProjectItem(detail.projectItemId),
    ).resolves.toEqual([]);
  });

  it('keeps stored detail and comments when the server cannot be reached', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectItemDetailRepository.save(detail);
    await localStore.commentRepository.replaceForProjectItem(
      detail.projectItemId,
      comments,
    );
    const gateway = {
      readProjectItemDetail:
        async (): Promise<ServerProjectItemDetailReadResult> => ({
          kind: 'notReached',
        }),
    };

    await expect(
      projectItemDetailSync(gateway, localStore)(
        'fictional-project',
        detail.projectItemId,
      ),
    ).resolves.toBe('notReached');
    await expect(
      localStore.projectItemDetailRepository.find(detail.projectItemId),
    ).resolves.toEqual(detail);
    await expect(
      localStore.commentRepository.listByProjectItem(detail.projectItemId),
    ).resolves.toEqual(comments);
  });
});
