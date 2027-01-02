import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { COMMENT_OPERATION_PATH } from '../lib/consoleApi';
import { saveHeldAttachmentRetryTime } from '../lib/heldAttachmentRetryStorage';
import {
  flushPersistedConsoleActions,
  hasPendingPersistedConsoleActionsAhead,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const HELD_BODY = '![held upload shot.png](held-attachment:held-wait-1)';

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

describe('persisted submit queue with a held upload wait', () => {
  let originalFetch: typeof fetch;
  let postedActionIds: string[];

  beforeEach(() => {
    originalFetch = global.fetch;
    postedActionIds = [];
    const uploadFetch = jest.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { actionId: string };
        postedActionIds.push(body.actionId);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true }),
          json: async () => ({ ok: true }),
        } as Response;
      },
    );
    global.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(url, init)) as typeof fetch;
    saveHeldAttachmentRetryTime('held-wait-1', Date.now() + 4 * 60 * 1000);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const action of loadPersistedConsoleActions()) {
      removePersistedConsoleAction(action.id, 'discarded');
    }
  });

  it('retries a submit held on its upload once the hold has ended, without a later network event', async () => {
    const loadSpy = jest.spyOn(attachmentBlobStore, 'loadAttachments');
    const timeoutSpy = jest.spyOn(global, 'setTimeout');
    try {
      await persistConsoleActionAndWait(
        makeCommentAction('wait-held-retry', HELD_BODY),
        'direct_comment',
      );

      await flushPersistedConsoleActions();
      const callsBeforeRetry = loadSpy.mock.calls.length;
      saveHeldAttachmentRetryTime('held-wait-1', Date.now() - 1);
      const retryTimer = timeoutSpy.mock.calls
        .map(([callback, delay]) => ({ callback, delay: Number(delay) }))
        .find(({ delay }) => delay > 1000 && delay <= 5 * 60 * 1000 + 1000);
      retryTimer?.callback();
      for (
        let attempt = 0;
        attempt < 50 && loadSpy.mock.calls.length === callsBeforeRetry;
        attempt += 1
      ) {
        await new Promise((resolve) => {
          jest.requireActual('timers').setTimeout(resolve, 20);
        });
      }

      expect({
        retryScheduled: retryTimer !== undefined,
        callsBeforeRetry,
        retriedHeldUpload: loadSpy.mock.calls.some(
          ([heldId]) => heldId === 'held-wait-1',
        ),
      }).toEqual({
        retryScheduled: true,
        callsBeforeRetry: 0,
        retriedHeldUpload: true,
      });
    } finally {
      timeoutSpy.mockRestore();
      loadSpy.mockRestore();
      removePersistedConsoleAction('wait-held-retry', 'discarded');
    }
  });

  it('delivers an independent submit behind a waiting held submit and keeps the held one persisted', async () => {
    await persistConsoleActionAndWait(
      makeCommentAction('wait-held', HELD_BODY),
      'direct_comment',
    );
    await persistConsoleActionAndWait(
      makeCommentAction('wait-plain', 'plain comment'),
      'direct_comment',
    );

    const outcome = await flushPersistedConsoleActions();

    expect({
      outcome,
      postedActionIds,
      persistedIds: loadPersistedConsoleActions().map((action) => action.id),
    }).toEqual({
      outcome: 'drained',
      postedActionIds: ['wait-plain'],
      persistedIds: ['wait-held'],
    });
  });

  it('does not report a new submit as blocked by a held submit that waits on its upload', async () => {
    await persistConsoleActionAndWait(
      makeCommentAction('wait-held-2', HELD_BODY),
      'direct_comment',
    );

    expect(hasPendingPersistedConsoleActionsAhead(['wait-new'])).toBe(false);
  });
});
