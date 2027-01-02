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
  CONSOLE_ACTION_STATUS_PATH,
  deliverConsoleAction,
  deliverPersistedConsoleAction,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  retryFailedPersistedConsoleAction,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const HELD_BODY = 'note\n![held upload shot.png](held-attachment:held-1)';
const UPLOADED_MARKDOWN =
  '![shot.png](https://github.com/user-attachments/assets/shot-1)';

const response = (body: unknown, ok = true): Response =>
  ({
    ok,
    status: ok ? 200 : 500,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as Response;

const legacyFetch = (
  implementation: (
    url: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>,
): typeof fetch => {
  const recordedFetch = jest.fn(implementation);
  return (async (url: RequestInfo | URL, init?: RequestInit) =>
    String(url) === '/api/upload-chunk-status'
      ? new Response('{}', {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        })
      : recordedFetch(url, init)) as typeof fetch;
};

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
  await attachmentBlobStore.putAttachments('held-1', [
    new File(['png'], 'shot.png', { type: 'image/png' }),
  ]);
};

describe('held attachments remain until console action delivery', () => {
  let originalFetch: typeof fetch;

  beforeEach(async () => {
    originalFetch = global.fetch;
    await putHeldFile();
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await attachmentBlobStore.deleteAttachments('held-1');
    localStorage.clear();
    await whenPersistedWritesSettled();
  });

  it('A1 keeps held image files after the accepted in-progress POST resolves', async () => {
    global.fetch = legacyFetch(async (url: RequestInfo | URL) => {
      if (String(url) === '/api/upload')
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
      return response({ ok: true, state: 'in_progress', actionId: 'a1' });
    }) as unknown as typeof fetch;

    await expect(deliverConsoleAction(commentAction('a1'))).resolves.toEqual({
      ok: true,
      state: 'in_progress',
      actionId: 'a1',
    });
    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).resolves.toHaveLength(1);
  });

  it('A2 resends an accepted-then-failed comment with its image and status change once', async () => {
    const commentBodies: string[] = [];
    global.fetch = legacyFetch(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const requestUrl = String(url);
        if (requestUrl === '/api/upload')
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
        if (requestUrl === COMMENT_OPERATION_PATH) {
          commentBodies.push(
            String((JSON.parse(String(init?.body)) as { body: string }).body),
          );
          return commentBodies.length === 1
            ? response({ ok: true, state: 'in_progress', actionId: 'a2' })
            : response({ ok: true, commentPosted: true, statusSet: true });
        }
        if (requestUrl === CONSOLE_ACTION_STATUS_PATH)
          return response({
            ok: true,
            state: 'failed',
            statusCode: 500,
            error: 'GitHub write failed',
            result: { error: 'GitHub write failed', commentPosted: false },
          });
        return response({ ok: true });
      },
    ) as unknown as typeof fetch;

    const queued = commentAction('a2');
    await persistConsoleActionAndWait(queued);
    await expect(deliverPersistedConsoleAction(queued)).rejects.toThrow(
      'GitHub write failed',
    );
    retryFailedPersistedConsoleAction(queued.id);
    await expect(deliverPersistedConsoleAction(queued)).resolves.toEqual(
      expect.objectContaining({ ok: true }),
    );

    expect(commentBodies).toHaveLength(2);
    expect(commentBodies[1]).toContain(UPLOADED_MARKDOWN);
    expect(commentBodies[1].split(UPLOADED_MARKDOWN)).toHaveLength(2);
  });

  it('A3 removes held files only after the accepted action reports completed', async () => {
    global.fetch = legacyFetch(async (url: RequestInfo | URL) => {
      if (String(url) === '/api/upload')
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
      if (String(url) === COMMENT_OPERATION_PATH)
        return response({ ok: true, state: 'in_progress', actionId: 'a3' });
      return response({ ok: true, state: 'completed', result: { ok: true } });
    }) as unknown as typeof fetch;

    const queued = commentAction('a3');
    await persistConsoleActionAndWait(queued);
    await expect(deliverPersistedConsoleAction(queued)).resolves.toEqual(
      expect.objectContaining({ ok: true }),
    );
    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).rejects.toThrow();
  });

  it('A4 keeps files when the accepted action result is lost and later resend succeeds once', async () => {
    const calls: string[] = [];
    global.fetch = legacyFetch(async (url: RequestInfo | URL) => {
      calls.push(String(url));
      if (String(url) === '/api/upload')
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
      if (String(url) === COMMENT_OPERATION_PATH)
        return response({ ok: true, state: 'in_progress', actionId: 'a4' });
      return response({ ok: true, state: 'unknown' });
    }) as unknown as typeof fetch;

    const queued = commentAction('a4');
    await persistConsoleActionAndWait(queued);
    await expect(deliverPersistedConsoleAction(queued)).rejects.toThrow(
      'The server no longer has the accepted action result.',
    );
    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).resolves.toHaveLength(1);
    expect(calls.filter((url) => url === COMMENT_OPERATION_PATH)).toHaveLength(
      1,
    );
  });

  it('A5 preserves held files across persisted queue reload until completion', async () => {
    const queued = commentAction('a5');
    await persistConsoleActionAndWait(queued);
    const reloaded = loadPersistedConsoleActions().find(
      ({ id }) => id === queued.id,
    );
    expect(reloaded).toEqual(expect.objectContaining({ id: queued.id }));
    await expect(
      attachmentBlobStore.loadAttachments('held-1', 1),
    ).resolves.toHaveLength(1);
  });

  it('A6 retains comment text and does not show the create-task recovery wording when files are absent', async () => {
    await attachmentBlobStore.deleteAttachments('held-1');
    global.fetch = legacyFetch(async () =>
      response({ ok: true, posted: true }),
    ) as unknown as typeof fetch;
    const queued = commentAction('a6');
    await persistConsoleActionAndWait(queued);
    const error = await deliverPersistedConsoleAction(queued).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('create the task again');
    const stored = loadPersistedConsoleActions().find(
      ({ id }) => id === queued.id,
    );
    expect(stored?.requestBody.body).toBe(HELD_BODY);
  });

  it('A7 does not post a comment twice when the first failure reports commentPosted true', async () => {
    const action = commentAction('a7', 'already posted text');
    let triageCount = 0;
    global.fetch = legacyFetch(async () => {
      triageCount += 1;
      return triageCount === 1
        ? response(
            { ok: false, error: 'status update failed', commentPosted: true },
            false,
          )
        : response({ ok: true, commentPosted: true, statusSet: true });
    }) as unknown as typeof fetch;

    await persistConsoleActionAndWait(action);
    await expect(deliverPersistedConsoleAction(action)).rejects.toThrow(
      'status update failed',
    );
    retryFailedPersistedConsoleAction(action.id);
    await expect(deliverPersistedConsoleAction(action)).resolves.toEqual(
      expect.objectContaining({ ok: true }),
    );
    expect(triageCount).toBe(2);
  });
});
