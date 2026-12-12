import 'fake-indexeddb/auto';

import {
  deliverConsoleAction,
  SUBMIT_REQUEST_TIMEOUT_MS,
  ConsoleSubmitTimeoutError,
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

  it('rejects with a timeout after one timed-out send when every status is unknown', async () => {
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
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();

    await expect(delivery).rejects.not.toBeInstanceOf(ConsoleSubmitUnansweredError);
    await expect(delivery).rejects.toBeInstanceOf(ConsoleSubmitTimeoutError);
    expect(triageBodies).toHaveLength(1);
    expect(
      triageBodies.map((body) => (body as { actionId: string }).actionId),
    ).toEqual(['action-unknown']);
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
