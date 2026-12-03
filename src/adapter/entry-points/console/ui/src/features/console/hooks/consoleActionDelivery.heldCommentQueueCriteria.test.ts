import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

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
import {
  ATTACHMENT_UPLOAD_OPERATION_PATH,
  COMMENT_OPERATION_PATH,
} from '../lib/consoleApi';
import {
  deliverPersistedConsoleAction,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import { holdAttachmentFiles } from './heldAttachments';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const SHOT_BYTES = 'shot-bytes';

const uploadedMarkdown =
  '![shot.png](https://github.com/user-attachments/assets/uploaded-shot)';

const jsonResponse = (status: number, payload: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

const makeCommentAction = (
  id: string,
  body: string,
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `message-${id}`,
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

const shotFile = (): File =>
  new File([SHOT_BYTES], 'shot.png', { type: 'image/png' });

const readText = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

const holdOffline = async (heldId: string): Promise<string> => {
  const results = JSON.parse(
    await holdAttachmentFiles([shotFile()], attachmentBlobStore, () => heldId),
  ) as { markdown: string }[];
  const markdown = results[0]?.markdown;
  if (markdown === undefined) {
    throw new Error('held markdown was not returned');
  }
  return markdown;
};

const queuedAction = (id: string): ConsoleOfflineQueuedAction | undefined =>
  loadPersistedConsoleActions().find((action) => action.id === id);

describe('a comment with a held image is kept in the offline queue (criteria 1)', () => {
  it('persists the comment with its held reference as an offline queue entry', async () => {
    const heldMarkdown = await holdOffline('queue-held-1');
    const body = `more\n\n${heldMarkdown}`;
    const action = makeCommentAction('queue-comment-1', body);

    await persistConsoleActionAndWait(action, 'direct_comment');
    await whenPersistedWritesSettled();

    expect(queuedAction('queue-comment-1')).toMatchObject({
      apiPath: COMMENT_OPERATION_PATH,
      requestBody: { body },
    });
    removePersistedConsoleAction('queue-comment-1', 'discarded');
    await attachmentBlobStore.deleteAttachments('queue-held-1');
  });
});

describe('a held comment stays in the offline queue unless its delivery succeeds (criteria 2)', () => {
  it.each([
    {
      label: 'delivers and leaves the queue',
      uploadStatus: 200,
      uploadThrows: false,
      deliveredAndRemoved: true,
    },
    {
      label: 'upload server error keeps the action queued',
      uploadStatus: 500,
      uploadThrows: false,
      deliveredAndRemoved: false,
    },
    {
      label: 'network failure during upload keeps the action queued',
      uploadStatus: 0,
      uploadThrows: true,
      deliveredAndRemoved: false,
    },
  ])('$label', async ({ uploadStatus, uploadThrows, deliveredAndRemoved }) => {
    const id = `queue-delivery-${uploadStatus}-${String(uploadThrows)}`;
    const heldId = `held-${id}`;
    const heldMarkdown = await holdOffline(heldId);
    const body = `note\n${heldMarkdown}`;
    await persistConsoleActionAndWait(
      makeCommentAction(id, body),
      'direct_comment',
    );
    const requests: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url === ATTACHMENT_UPLOAD_OPERATION_PATH) {
        if (uploadThrows) {
          throw new TypeError('Failed to fetch');
        }
        if (uploadStatus !== 200) {
          return jsonResponse(uploadStatus, {
            ok: false,
            error: 'storage unavailable',
          });
        }
        return jsonResponse(200, {
          ok: true,
          results: [
            {
              fileName: 'shot.png',
              status: 'uploaded',
              markdown: uploadedMarkdown,
            },
          ],
        });
      }
      return jsonResponse(200, { ok: true, posted: true });
    }) as unknown as typeof fetch;

    const delivery = deliverPersistedConsoleAction(makeCommentAction(id, body));
    if (deliveredAndRemoved) {
      await delivery;
    } else {
      await expect(delivery).rejects.toThrow();
    }
    await whenPersistedWritesSettled();

    expect({
      case: id,
      stillQueued: queuedAction(id) !== undefined,
      commentRequested: requests.includes(COMMENT_OPERATION_PATH),
    }).toEqual({
      case: id,
      stillQueued: !deliveredAndRemoved,
      commentRequested: deliveredAndRemoved,
    });
    if (!deliveredAndRemoved) {
      const [stillHeld] = await attachmentBlobStore.loadAttachments(heldId, 1);
      expect(stillHeld?.name).toBe('shot.png');
      expect(stillHeld === undefined ? '' : await readText(stillHeld)).toBe(
        SHOT_BYTES,
      );
      removePersistedConsoleAction(id, 'discarded');
    }
    await attachmentBlobStore.deleteAttachments(heldId);
  });
});
