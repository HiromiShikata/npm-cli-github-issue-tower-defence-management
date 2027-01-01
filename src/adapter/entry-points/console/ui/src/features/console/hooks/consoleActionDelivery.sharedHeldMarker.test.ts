import 'fake-indexeddb/auto';

if (typeof File.prototype.arrayBuffer !== 'function') {
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    value(this: Blob): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    },
    configurable: true,
  });
}

import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { COMMENT_OPERATION_PATH } from '../lib/consoleApi';
import {
  loadCommentDrafts,
  saveCommentDrafts,
} from '../logic/commentDraftStorage';
import {
  deliverPersistedConsoleAction,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const HELD_ID = 'held-1';
const HELD_BODY = `note\n![held upload shot.png](held-attachment:${HELD_ID})`;
const UPLOADED_MARKDOWN =
  '![shot.png](https://github.com/user-attachments/assets/shot-1)';

const response = (body: unknown, ok = true): Response =>
  ({
    ok,
    status: ok ? 200 : 500,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as Response;

const commentAction = (
  id: string,
  body = HELD_BODY,
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `comment-${id}`,
  color: 'green',
  enqueuedAt: 1,
  itemUrl: ITEM_URL,
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: COMMENT_OPERATION_PATH,
  requestBody: { pjcode: 'pj', url: ITEM_URL, body, actionId: id },
});

const putHeldFile = async (): Promise<void> => {
  await attachmentBlobStore.putAttachments(HELD_ID, [
    new File(['png'], 'shot.png', { type: 'image/png' }),
  ]);
};

const heldFileExists = async (): Promise<boolean> =>
  attachmentBlobStore.loadAttachments(HELD_ID, 1).then(
    (files) => files.length === 1,
    () => false,
  );

// Removal of a held file runs in a detached promise; let it finish before asserting.
const settleDetachedWrites = async (): Promise<void> => {
  await whenPersistedWritesSettled();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await whenPersistedWritesSettled();
};

type CommentFetchLog = { uploads: number; commentBodies: string[] };

const installCommentFetch = (): CommentFetchLog => {
  const log: CommentFetchLog = { uploads: 0, commentBodies: [] };
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const requestUrl = String(url);
    if (requestUrl === '/api/upload') {
      log.uploads += 1;
      return response({
        ok: true,
        results: [
          {
            fileName: 'shot.png',
            status: 'uploaded',
            markdown: UPLOADED_MARKDOWN,
          },
        ],
      });
    }
    if (requestUrl === COMMENT_OPERATION_PATH) {
      log.commentBodies.push(
        String((JSON.parse(String(init?.body)) as { body: string }).body),
      );
      return response({ ok: true, commentPosted: true, statusSet: true });
    }
    return response({ ok: true });
  }) as unknown as typeof fetch;
  return log;
};

describe('held attachment files shared by several queued references', () => {
  let originalFetch: typeof fetch;

  beforeEach(async () => {
    localStorage.clear();
    originalFetch = global.fetch;
    await putHeldFile();
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await attachmentBlobStore.deleteAttachments(HELD_ID);
    localStorage.clear();
    await whenPersistedWritesSettled();
  });

  it('keeps the held image for the second queued action when the first is discarded or delivered, and deletes it once no reference remains', async () => {
    const outcomes: {
      name: string;
      settleFirst: (first: ConsoleOfflineQueuedAction) => Promise<void>;
    }[] = [
      {
        name: 'first action discarded',
        settleFirst: async (first) => {
          removePersistedConsoleAction(first.id, 'discarded');
        },
      },
      {
        name: 'first action delivered',
        settleFirst: async (first) => {
          await expect(
            deliverPersistedConsoleAction(first),
          ).resolves.toEqual(expect.objectContaining({ ok: true }));
        },
      },
    ];

    for (const outcome of outcomes) {
      await putHeldFile();
      const log = installCommentFetch();
      const first = commentAction(`first-${outcome.name}`);
      const second = commentAction(`second-${outcome.name}`);
      await persistConsoleActionAndWait(first);
      await persistConsoleActionAndWait(second);

      await outcome.settleFirst(first);
      await settleDetachedWrites();
      expect(await heldFileExists()).toBe(true);

      await expect(deliverPersistedConsoleAction(second)).resolves.toEqual(
        expect.objectContaining({ ok: true }),
      );
      expect(log.uploads).toBeGreaterThanOrEqual(1);
      expect(log.commentBodies.at(-1)).toContain(UPLOADED_MARKDOWN);
      expect(log.commentBodies.at(-1)).not.toContain('held-attachment:');

      await settleDetachedWrites();
      expect(await heldFileExists()).toBe(false);
    }
  });

  it('keeps the held image while only a stored comment draft still references it, and a resend from that draft delivers text and image', async () => {
    const log = installCommentFetch();
    const first = commentAction('draft-first');
    await persistConsoleActionAndWait(first);
    saveCommentDrafts(new Map([[ITEM_URL, HELD_BODY]]));

    removePersistedConsoleAction(first.id, 'discarded');
    await settleDetachedWrites();
    expect(await heldFileExists()).toBe(true);

    const draftBody = loadCommentDrafts().get(ITEM_URL) ?? '';
    expect(draftBody).toContain(`held-attachment:${HELD_ID}`);

    const resend = commentAction('draft-resend', draftBody);
    await persistConsoleActionAndWait(resend);
    await expect(deliverPersistedConsoleAction(resend)).resolves.toEqual(
      expect.objectContaining({ ok: true }),
    );
    expect(log.uploads).toBe(1);
    expect(log.commentBodies).toEqual([
      expect.stringContaining(UPLOADED_MARKDOWN),
    ]);
    expect(log.commentBodies[0]).toContain('note');
  });
});
