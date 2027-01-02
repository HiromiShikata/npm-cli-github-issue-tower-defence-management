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
import { COMMENT_OPERATION_PATH } from '../lib/consoleApi';
import {
  deliverConsoleAction,
  flushPersistedConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const HELD_BODY = '![held upload shot.png](held-attachment:held-1)';
const UPLOADED_MARKDOWN =
  '![shot.png](https://github.com/user-attachments/assets/9f0b1c3d)';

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

const jsonResponse = (status: number, payload: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

describe('deliverConsoleAction with held attachments', () => {
  let originalFetch: typeof fetch;

  beforeEach(async () => {
    originalFetch = global.fetch;
    await attachmentBlobStore.putAttachments('held-1', [
      new File(['png'], 'shot.png', { type: 'image/png' }),
    ]);
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await attachmentBlobStore.deleteAttachments('held-1');
  });

  it('uploads the held file, posts the comment with its URL, then discards the stored file', async () => {
    const calls: { url: string; body: unknown }[] = [];
    global.fetch = jest.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body ?? 'null'));
        calls.push({ url: String(url), body });
        if (String(url) === '/api/upload-chunk-status') {
          return jsonResponse(200, {
            ok: true,
            receivedBytes: 0,
            result: null,
          });
        }
        if (String(url) === '/api/upload-chunk') {
          return jsonResponse(200, {
            ok: true,
            receivedBytes: 3,
            result: {
              ok: true,
              results: [
                {
                  fileName: 'shot.png',
                  status: 'uploaded',
                  markdown: UPLOADED_MARKDOWN,
                },
              ],
            },
          });
        }
        return jsonResponse(200, { ok: true, posted: true });
      },
    ) as unknown as typeof fetch;

    await deliverConsoleAction(makeCommentAction('a1', `note\n${HELD_BODY}`));

    expect(calls.map((call) => call.url)).toEqual([
      '/api/upload-chunk-status',
      '/api/upload-chunk',
      COMMENT_OPERATION_PATH,
    ]);
    expect(calls[0]?.body).toMatchObject({
      pjcode: 'pj',
      url: ITEM_URL,
      fileName: 'shot.png',
      uploadKey: 'held-1',
    });
    expect(calls[1]?.body).toMatchObject({
      offset: 0,
      uploadKey: 'held-1',
    });
    expect(calls[2]?.body).toMatchObject({
      body: `note\n${UPLOADED_MARKDOWN}`,
    });
    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).rejects.toThrow();
  });

  it('uploads one held marker once when two screens deliver it concurrently', async () => {
    const chunkCalls: string[] = [];
    let completed = false;
    global.fetch = jest.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const body: unknown = JSON.parse(String(init?.body ?? 'null'));
        if (String(url) === '/api/upload-chunk-status') {
          return jsonResponse(200, {
            ok: true,
            receivedBytes: completed ? 3 : 0,
            result: completed
              ? {
                  ok: true,
                  results: [
                    {
                      fileName: 'shot.png',
                      status: 'uploaded',
                      markdown: UPLOADED_MARKDOWN,
                    },
                  ],
                }
              : null,
          });
        }
        if (String(url) === '/api/upload-chunk') {
          if (
            body !== null &&
            typeof body === 'object' &&
            'uploadKey' in body &&
            typeof body.uploadKey === 'string'
          )
            chunkCalls.push(body.uploadKey);
          completed = true;
          return jsonResponse(200, {
            ok: true,
            receivedBytes: 3,
            result: {
              ok: true,
              results: [
                {
                  fileName: 'shot.png',
                  status: 'uploaded',
                  markdown: UPLOADED_MARKDOWN,
                },
              ],
            },
          });
        }
        return jsonResponse(200, { ok: true, posted: true });
      },
    ) as unknown as typeof fetch;

    await Promise.all([
      deliverConsoleAction(makeCommentAction('a8', HELD_BODY)),
      deliverConsoleAction(makeCommentAction('a9', HELD_BODY)),
    ]);

    expect(chunkCalls).toEqual(['held-1']);
  });

  it('keeps the held file and posts nothing when the upload fails', async () => {
    const calls: string[] = [];
    const uploadFetch = jest.fn(
      async (url: RequestInfo | URL, _init?: RequestInit) => {
        calls.push(String(url));
        return jsonResponse(500, { error: 'upload rejected by server' });
      },
    );
    global.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === '/api/upload-chunk-status'
        ? jsonResponse(404, {})
        : uploadFetch(url, init)) as typeof fetch;

    await expect(
      deliverConsoleAction(makeCommentAction('a2', HELD_BODY)),
    ).rejects.toThrow();

    expect(calls).toEqual(['/api/upload']);
    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).resolves.toHaveLength(1);
  });

  it('keeps the held file when the connection drops during the upload', async () => {
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      if (String(url) === '/api/upload-chunk-status') {
        return jsonResponse(200, { ok: true, receivedBytes: 0, result: null });
      }
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    await expect(
      deliverConsoleAction(makeCommentAction('a3', HELD_BODY)),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).resolves.toHaveLength(1);
  });

  it('flushes a pending operation stored by the previous client version without user interaction', async () => {
    const action = makeCommentAction('a7', HELD_BODY);
    const calls: string[] = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      calls.push(String(url));
      if (String(url) === '/api/upload-chunk-status') {
        return jsonResponse(200, { ok: true, receivedBytes: 0, result: null });
      }
      if (String(url) === '/api/upload-chunk') {
        return jsonResponse(200, {
          ok: true,
          receivedBytes: 3,
          result: {
            ok: true,
            results: [
              {
                fileName: 'shot.png',
                status: 'uploaded',
                markdown: UPLOADED_MARKDOWN,
              },
            ],
          },
        });
      }
      return jsonResponse(200, { ok: true, posted: true });
    }) as unknown as typeof fetch;

    await persistConsoleActionAndWait(action, 'queued_action');
    await expect(flushPersistedConsoleActions()).resolves.toBe('drained');

    expect(calls).toEqual([
      '/api/upload-chunk-status',
      '/api/upload-chunk',
      COMMENT_OPERATION_PATH,
    ]);
  });

  it('does not contact the upload API for a comment without held placeholders', async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return jsonResponse(200, { ok: true, posted: true });
    }) as unknown as typeof fetch;

    await deliverConsoleAction(makeCommentAction('a4', 'plain text'));

    expect(calls).toEqual([COMMENT_OPERATION_PATH]);
  });

  it('deletes the held files of a comment that is discarded from the queue', async () => {
    const action = makeCommentAction('a5', HELD_BODY);
    await persistConsoleActionAndWait(action, 'direct_comment');

    removePersistedConsoleAction(action.id, 'discarded');

    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).rejects.toThrow();
  });

  it('keeps the held files of a comment whose send is undone, because its draft is restored', async () => {
    const action = makeCommentAction('a6', HELD_BODY);
    await persistConsoleActionAndWait(action, 'direct_comment');

    removePersistedConsoleAction(action.id, 'undone');

    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).resolves.toHaveLength(1);
  });
});
