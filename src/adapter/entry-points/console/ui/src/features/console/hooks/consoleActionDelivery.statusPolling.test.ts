import 'fake-indexeddb/auto';

import {
  deliverConsoleAction,
  SUBMIT_IN_PROGRESS_MAX_WAIT_MS,
  SUBMIT_REQUEST_TIMEOUT_MS,
  SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE,
  ConsoleSubmitStillInProgressError,
  ConsoleSubmitUnansweredError,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';
import { CONSOLE_CONNECTIVITY_PROBE_PATH } from './useConsoleConnectivity';
import { ConsoleNetworkError } from '../lib/consoleApi';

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

describe('console action status polling after submit timeout', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('resolves after an in-progress action becomes completed and keeps one action id on every triage send', async () => {
    const triageBodies: unknown[] = [];
    const statuses = ['in_progress', 'in_progress', 'completed'];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        triageBodies.push(JSON.parse(String(init?.body)));
        if (triageBodies.length === 1) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        }
        return Promise.resolve(response({ ok: true }));
      }
      if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
        return Promise.resolve(response({ ok: true }));
      }
      if (url === '/api/actionstatus') {
        return Promise.resolve(response({ ok: true, state: statuses.shift() }));
      }
      return Promise.reject(new Error(`unexpected request to ${url}`));
    }) as unknown as typeof fetch;

    const delivery = deliverConsoleAction(action('action-in-progress'));
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();

    await expect(delivery).resolves.toMatchObject({ ok: true });
    expect(triageBodies).not.toHaveLength(0);
    expect(
      triageBodies.map((body) => (body as { actionId: string }).actionId),
    ).toEqual(triageBodies.map(() => 'action-in-progress'));
  });

  it('rejects with the maximum in-progress wait in milliseconds when status never completes', async () => {
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
        return Promise.resolve(response({ ok: true }));
      }
      return Promise.resolve(response({ ok: true, state: 'in_progress' }));
    }) as unknown as typeof fetch;

    const delivery = deliverConsoleAction(action('action-still-running'));
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();
    jest.advanceTimersByTime(SUBMIT_IN_PROGRESS_MAX_WAIT_MS);
    await settle();

    await expect(delivery).rejects.toBeInstanceOf(
      ConsoleSubmitStillInProgressError,
    );
    await expect(delivery).rejects.toThrow(
      `${SUBMIT_IN_PROGRESS_MAX_WAIT_MS} ms`,
    );
  });

  it('rejects after the configured number of timed-out sends when every status is unknown', async () => {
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

    const delivery = deliverConsoleAction(action('action-unknown'));
    for (let attempt = 0; attempt < SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE; attempt += 1) {
      jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
      await settle();
    }

    await expect(delivery).rejects.toBeInstanceOf(ConsoleSubmitUnansweredError);
    expect(triageBodies).toHaveLength(SUBMIT_TIMEOUTS_BEFORE_RETRYABLE_FAILURE);
    expect(
      triageBodies.map((body) => (body as { actionId: string }).actionId),
    ).toEqual(
      triageBodies.map(() => 'action-unknown'),
    );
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

    const delivery = deliverConsoleAction(action('action-offline'));
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();

    await expect(delivery).rejects.toBeInstanceOf(ConsoleNetworkError);
    expect(statusUrls).toEqual([]);
  });
});
