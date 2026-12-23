import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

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
    global.fetch = jest.fn(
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
    ) as unknown as typeof fetch;
    saveHeldAttachmentRetryTime('held-wait-1', Date.now() + 60 * 60 * 1000);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const action of loadPersistedConsoleActions()) {
      removePersistedConsoleAction(action.id, 'discarded');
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
