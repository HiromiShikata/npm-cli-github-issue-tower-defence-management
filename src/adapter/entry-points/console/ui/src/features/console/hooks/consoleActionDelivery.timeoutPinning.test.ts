import 'fake-indexeddb/auto';

import { ConsoleNetworkError } from '../lib/consoleApi';
import {
  ConsoleSubmitUnansweredError,
  deliverPersistedConsoleAction,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
  SUBMIT_REQUEST_TIMEOUT_MS,
  SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';
import { CONSOLE_CONNECTIVITY_PROBE_PATH } from './useConsoleConnectivity';

const action = (actionId: string): ConsoleOfflineQueuedAction => ({
  id: actionId,
  actionId,
  message: 'close issue',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/acme/repo/issues/1',
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'acme/repo',
  isPr: false,
  apiPath: '/api/triage',
  requestBody: {
    pjcode: 'acme',
    action: 'close',
    issueUrl: 'https://github.com/acme/repo/issues/1',
    projectItemId: 'item-1',
    actionId,
  },
});

const response = (body: unknown): Response =>
  ({ ok: true, status: 200, text: async () => JSON.stringify(body) }) as Response;

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
};

describe('console action timeout pinning', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('rejects with ConsoleSubmitUnansweredError after the configured timed-out sends when every status is unknown', async () => {
    const triageBodies: unknown[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        triageBodies.push(JSON.parse(String(init?.body)));
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
        return Promise.resolve(response({ ok: true }));
      }
      return Promise.resolve(response({ ok: true, state: 'unknown' }));
    }) as unknown as typeof fetch;

    const queuedAction = action('action-unknown');
    await persistConsoleActionAndWait(queuedAction);
    const delivery = deliverPersistedConsoleAction(queuedAction);
    await settle();
    for (
      let attempt = 0;
      attempt < SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE;
      attempt += 1
    ) {
      jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
      await settle();
    }

    await expect(delivery).rejects.toBeInstanceOf(ConsoleSubmitUnansweredError);
    expect(triageBodies).toHaveLength(SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE);
    expect(
      triageBodies.map((body) => (body as { actionId: string }).actionId),
    ).toEqual(triageBodies.map(() => queuedAction.id));
    removePersistedConsoleAction(queuedAction.id, 'discarded');
  });

  it('rethrows the network error and does not query action status when the reachability probe fails', async () => {
    const statusUrls: string[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      statusUrls.push(url);
      return Promise.resolve(response({ ok: true, state: 'unknown' }));
    }) as unknown as typeof fetch;

    const queuedAction = action('action-offline');
    await persistConsoleActionAndWait(queuedAction);
    const delivery = deliverPersistedConsoleAction(queuedAction);
    await settle();
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();

    await expect(delivery).rejects.toBeInstanceOf(ConsoleNetworkError);
    expect(statusUrls).toEqual([]);
    removePersistedConsoleAction(queuedAction.id, 'discarded');
  });
});
