import { describe, expect, it, vi } from 'vitest';
import type { Comment } from '../domain/Comment';
import type { ProjectItemDetail } from '../domain/ProjectItemDetail';
import type { ServerProjectItemDetailReadResult } from './adapter-interface/serverProjectItemDetailGateway';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import {
  IMAGE_REQUEST_TIMEOUT_MILLISECONDS,
  projectItemDetailSync,
} from './projectItemDetailSync';

const detail: ProjectItemDetail = {
  projectItemId: 'item-a',
  body: 'Body from server',
  updatedAt: new Date('2026-12-25T00:00:00.000Z'),
};
const comments: Comment[] = [
  {
    commentId: 'comment-a',
    projectItemId: 'item-a',
    author: 'owner',
    body: 'Comment from server',
    createdAt: new Date('2026-12-25T00:01:00.000Z'),
  },
];

describe('projectItemDetailSync', () => {
  it('saves the found detail and replaces comments for the requested item', async () => {
    const localStore = createInMemoryLocalStore();
    const result = {
      kind: 'found',
      detail,
      comments,
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = {
      readProjectItemDetail: async (pjcode: string, projectItemId: string) => {
        expect(pjcode).toBe('project-a');
        expect(projectItemId).toBe('item-a');
        return result;
      },
    };

    await expect(
      projectItemDetailSync(gateway, localStore)('project-a', 'item-a'),
    ).resolves.toBe('found');
    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toEqual(detail);
    await expect(
      localStore.commentRepository.listByProjectItem('item-a'),
    ).resolves.toEqual(comments);
  });

  it('stores same-origin image bytes as a data URL in the cached detail', async () => {
    const localStore = createInMemoryLocalStore();
    const result = {
      kind: 'found',
      detail: {
        ...detail,
        body: '![Stored image](/v2/stored-image.png)',
      },
      comments: [],
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = { readProjectItemDetail: async () => result };
    const imageResponse = new Response(Uint8Array.from([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    });

    await projectItemDetailSync(
      gateway,
      localStore,
      async () => imageResponse,
    )('project-a', 'item-a');

    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toMatchObject({
      body: '![Stored image](data:image/png;base64,AQID)',
    });
  });

  it('stores GitHub-hosted detail and comment image bytes as data URLs', async () => {
    const localStore = createInMemoryLocalStore();
    const detailImageUrl =
      'https://user-images.githubusercontent.com/1/detail-image.png';
    const commentImageUrl =
      'https://github.com/example/repo/assets/1/comment-image';
    const result = {
      kind: 'found',
      detail: {
        ...detail,
        url: 'https://github.com/example/repo/issues/item-a',
        body: `![Detail image](${detailImageUrl})`,
      },
      comments: [
        {
          ...comments[0],
          body: `![Comment image](${commentImageUrl})`,
        },
      ],
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = { readProjectItemDetail: async () => result };
    const requested: string[] = [];

    await projectItemDetailSync(gateway, localStore, async (url) => {
      requested.push(String(url));
      return new Response(Uint8Array.from([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    })('project-a', 'item-a');

    expect(requested).toEqual([
      `/v2/api/img?url=${encodeURIComponent(detailImageUrl)}&itemUrl=${encodeURIComponent(result.detail.url as string)}`,
      `/v2/api/img?url=${encodeURIComponent(commentImageUrl)}&itemUrl=${encodeURIComponent(result.detail.url as string)}`,
    ]);
    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toMatchObject({
      body: '![Detail image](data:image/png;base64,AQID)',
    });
    await expect(
      localStore.commentRepository.listByProjectItem('item-a'),
    ).resolves.toMatchObject([
      { body: '![Comment image](data:image/png;base64,AQID)' },
    ]);
  });

  it('does not fetch protocol-relative image URLs from another origin', async () => {
    const localStore = createInMemoryLocalStore();
    const result = {
      kind: 'found',
      detail: {
        ...detail,
        body: '![Remote image](//example.invalid/remote.png)',
      },
      comments: [],
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = { readProjectItemDetail: async () => result };
    const requested: string[] = [];

    await projectItemDetailSync(gateway, localStore, async (url) => {
      requested.push(String(url));
      return new Response(Uint8Array.from([1]), { status: 200 });
    })('project-a', 'item-a');

    expect(requested).toEqual([]);
    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toMatchObject({
      body: '![Remote image](//example.invalid/remote.png)',
    });
  });

  it('does not fetch backslash-normalized image URLs from another origin', async () => {
    const localStore = createInMemoryLocalStore();
    const result = {
      kind: 'found',
      detail: {
        ...detail,
        body: '![Remote image](/\\evil.example/a.png)',
      },
      comments: [],
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = { readProjectItemDetail: async () => result };
    const requested: string[] = [];

    await projectItemDetailSync(gateway, localStore, async (url) => {
      requested.push(new URL(String(url), 'https://app.example/').href);
      return new Response(Uint8Array.from([1]), { status: 200 });
    })('project-a', 'item-a');

    expect(requested).not.toContain('https://evil.example/a.png');
  });

  it('saves the detail without the image when the image request stalls', async () => {
    vi.useFakeTimers();
    const localStore = createInMemoryLocalStore();
    const result = {
      kind: 'found',
      detail: {
        ...detail,
        body: '![Stalled image](/v2/stalled-image.png)',
      },
      comments: [],
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = { readProjectItemDetail: async () => result };
    const stalledFetch = (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      });
    const sync = projectItemDetailSync(
      gateway,
      localStore,
      stalledFetch,
    )('project-a', 'item-a');
    await vi.advanceTimersByTimeAsync(IMAGE_REQUEST_TIMEOUT_MILLISECONDS);
    await expect(sync).resolves.toBe('found');
    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toMatchObject({
      body: '![Stalled image](/v2/stalled-image.png)',
    });
    vi.useRealTimers();
  });

  it('saves detail and comments after one timeout when multiple image requests stall', async () => {
    vi.useFakeTimers();
    const localStore = createInMemoryLocalStore();
    const imageUrls = [
      '/v2/stalled-image-a.png',
      '/v2/stalled-image-b.png',
      '/v2/stalled-image-c.png',
    ];
    const result = {
      kind: 'found',
      detail: {
        ...detail,
        body: imageUrls.map((url) => `![Stalled image](${url})`).join('\n'),
      },
      comments,
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = { readProjectItemDetail: async () => result };
    const stalledFetch = (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      });
    const sync = projectItemDetailSync(
      gateway,
      localStore,
      stalledFetch,
    )('project-a', 'item-a');

    await vi.advanceTimersByTimeAsync(IMAGE_REQUEST_TIMEOUT_MILLISECONDS);

    await expect(sync).resolves.toBe('found');
    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toMatchObject({ body: result.detail.body });
    await expect(
      localStore.commentRepository.listByProjectItem('item-a'),
    ).resolves.toEqual(comments);
    vi.useRealTimers();
  });

  it('removes the local detail and comments when the result is not found', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectItemDetailRepository.save(detail);
    await localStore.commentRepository.replaceForProjectItem(
      'item-a',
      comments,
    );
    const result = {
      kind: 'notFound',
    } satisfies ServerProjectItemDetailReadResult;
    const gateway = { readProjectItemDetail: async () => result };

    await expect(
      projectItemDetailSync(gateway, localStore)('project-a', 'item-a'),
    ).resolves.toBe('notFound');
    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toBeUndefined();
    await expect(
      localStore.commentRepository.listByProjectItem('item-a'),
    ).resolves.toEqual([]);
  });

  it('leaves the local detail and comments unchanged when the result is not reached', async () => {
    const cases: ServerProjectItemDetailReadResult[] = [{ kind: 'notReached' }];
    for (const result of cases) {
      const localStore = createInMemoryLocalStore();
      await localStore.projectItemDetailRepository.save(detail);
      await localStore.commentRepository.replaceForProjectItem(
        'item-a',
        comments,
      );
      const gateway = { readProjectItemDetail: async () => result };

      await expect(
        projectItemDetailSync(gateway, localStore)('project-a', 'item-a'),
      ).resolves.toBe(result.kind);
      await expect(
        localStore.projectItemDetailRepository.find('item-a'),
      ).resolves.toEqual(detail);
      await expect(
        localStore.commentRepository.listByProjectItem('item-a'),
      ).resolves.toEqual(comments);
    }
  });

  it('propagates gateway errors without changing the local store', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectItemDetailRepository.save(detail);
    await localStore.commentRepository.replaceForProjectItem(
      'item-a',
      comments,
    );
    const gatewayError = new Error('server failed');
    const gateway = {
      readProjectItemDetail: async () => {
        throw gatewayError;
      },
    };

    await expect(
      projectItemDetailSync(gateway, localStore)('project-a', 'item-a'),
    ).rejects.toBe(gatewayError);
    await expect(
      localStore.projectItemDetailRepository.find('item-a'),
    ).resolves.toEqual(detail);
    await expect(
      localStore.commentRepository.listByProjectItem('item-a'),
    ).resolves.toEqual(comments);
  });
});
