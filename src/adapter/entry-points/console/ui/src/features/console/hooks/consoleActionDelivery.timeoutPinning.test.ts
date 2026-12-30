import { setImmediate as realSetImmediate } from 'node:timers';
import 'fake-indexeddb/auto';

import { ConsoleNetworkError } from '../lib/consoleApi';
import {
  ConsoleSubmitUnansweredError,
  deliverPersistedConsoleAction,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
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
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  }) as Response;

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
};

// A send attempt owns one AbortSignal. A hedged re-send of the same attempt
// reuses that signal, so the number of distinct signals is the number of
// attempts, and the number of POSTs is the attempts plus their hedges.
const attemptCount = (triageSignals: unknown[]): number =>
  new Set(triageSignals).size;

const waitForTriageAttempts = async (
  triageSignals: unknown[],
  expectedCount: number,
): Promise<void> => {
  for (
    let turn = 0;
    turn < 20 && attemptCount(triageSignals) < expectedCount;
    turn += 1
  ) {
    await settle();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
  expect(attemptCount(triageSignals)).toBe(expectedCount);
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

  it('marks the persisted action failed with the unanswered reason after the configured timed-out sends when every status is unknown', async () => {
    const triageBodies: unknown[] = [];
    const triageSignals: unknown[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        triageBodies.push(JSON.parse(String(init?.body)));
        triageSignals.push(init?.signal);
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
    const delivery = flushPersistedConsoleActions();
    await waitForTriageAttempts(triageSignals, 1);
    for (
      let attempt = 0;
      attempt < SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE;
      attempt += 1
    ) {
      jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
      if (attempt + 1 < SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE) {
        await waitForTriageAttempts(triageSignals, attempt + 2);
      } else {
        await settle();
      }
    }

    await expect(delivery).resolves.toBe('drained');
    expect(attemptCount(triageSignals)).toBe(
      SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE,
    );
    expect(
      triageBodies.map((body) => (body as { actionId: string }).actionId),
    ).toEqual(triageBodies.map(() => queuedAction.id));
    expect(loadPersistedConsoleActions()).toEqual([
      expect.objectContaining({
        id: queuedAction.id,
        failedReason: new ConsoleSubmitUnansweredError().message,
      }),
    ]);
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
