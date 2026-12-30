import 'fake-indexeddb/auto';

jest.mock('../lib/clientDiagnosticsTransport', () => ({
  sendClientDiagnostics: jest.fn(() => Promise.resolve()),
}));

import { setImmediate as realSetImmediate } from 'node:timers';
import { ConsoleNetworkError } from '../lib/consoleApi';
import { failedSubmitAutoRetryDelayMs } from '../logic/failedSubmitAutoRetry';
import {
  deliverPersistedConsoleAction,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
  SUBMIT_REQUEST_TIMEOUT_MS,
  setPersistedConsoleActionsForStory,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';
import { CONSOLE_CONNECTIVITY_PROBE_PATH } from './useConsoleConnectivity';

const action = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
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
    actionId: id,
  },
});
const response = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  }) as Response;
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1)
    await new Promise<void>((resolve) => realSetImmediate(resolve));
};

describe('connection cut action delivery', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it.each(['network error', 'timeout'])(
    'checks unknown status within one second and resends the same action after a %s',
    async (failure) => {
      const sends: Array<{ id: string; at: number }> = [];
      const statuses: number[] = [];
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        if (url === '/api/triage') {
          sends.push({
            id: (JSON.parse(String(init?.body)) as { actionId: string })
              .actionId,
            at: Date.now(),
          });
          if (sends.length > 1) return Promise.resolve(response({ ok: true }));
          if (failure === 'network error')
            return Promise.reject(new TypeError('connection reset'));
          return new Promise((_resolve, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            ),
          );
        }
        if (url === CONSOLE_CONNECTIVITY_PROBE_PATH)
          return Promise.resolve(response({ ok: true }));
        statuses.push(Date.now());
        return Promise.resolve(response({ ok: true, state: 'unknown' }));
      }) as unknown as typeof fetch;
      const queued = action(`cut-${failure}`);
      await persistConsoleActionAndWait(queued);
      const delivery = deliverPersistedConsoleAction(queued);
      void delivery.catch(() => undefined);
      await settle();
      if (failure === 'timeout') {
        jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
        await settle();
      }
      const cutAt = Date.now();
      jest.advanceTimersByTime(1000);
      await settle();
      expect(statuses.length).toBeGreaterThan(0);
      expect(statuses[0] - cutAt).toBeLessThanOrEqual(1000);
      expect(sends.map((send) => send.id)).toEqual([queued.id, queued.id]);
      removePersistedConsoleAction(queued.id, 'discarded');
    },
  );

  it('limits rapid sends to three while checking unknown status within one second of each cut', async () => {
    const sends: number[] = [];
    const statuses: number[] = [];
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/triage') {
        sends.push(Date.now());
        return Promise.reject(new TypeError('connection reset'));
      }
      if (url === CONSOLE_CONNECTIVITY_PROBE_PATH)
        return Promise.resolve(response({ ok: true }));
      statuses.push(Date.now());
      return Promise.resolve(response({ ok: true, state: 'unknown' }));
    }) as unknown as typeof fetch;
    const queued = action('rapid');
    await persistConsoleActionAndWait(queued);
    const delivery = deliverPersistedConsoleAction(queued);
    void delivery.catch(() => undefined);
    await settle();
    for (let step = 0; step < 3; step += 1) {
      jest.advanceTimersByTime(1000);
      await settle();
    }
    expect(sends).toHaveLength(3);
    expect(statuses.length).toBeGreaterThanOrEqual(3);
    expect(sends[1] - sends[0]).toBeLessThanOrEqual(1000);
    expect(sends[2] - sends[1]).toBeLessThanOrEqual(1000);
    jest.advanceTimersByTime(1000);
    await settle();
    expect(sends).toHaveLength(3);
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('keeps an action pending after three connection cuts and resends it after 30 seconds', async () => {
    const sends: string[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        sends.push(
          (JSON.parse(String(init?.body)) as { actionId: string }).actionId,
        );
        return Promise.reject(new TypeError('connection reset'));
      }
      if (url === CONSOLE_CONNECTIVITY_PROBE_PATH)
        return Promise.resolve(response({ ok: true }));
      return Promise.resolve(response({ ok: true, state: 'unknown' }));
    }) as unknown as typeof fetch;
    const queued = action('cut-backoff');
    await persistConsoleActionAndWait(queued);
    const delivery = deliverPersistedConsoleAction(queued);
    void delivery.catch(() => undefined);
    await settle();
    for (let step = 0; step < 2; step += 1) {
      jest.advanceTimersByTime(1000);
      await settle();
    }
    expect(sends).toEqual([queued.id, queued.id, queued.id]);
    expect(
      loadPersistedConsoleActions().map((entry) => [
        entry.id,
        entry.failedReason,
      ]),
    ).toEqual([[queued.id, undefined]]);
    jest.advanceTimersByTime(30000);
    await settle();
    expect(sends).toEqual([queued.id, queued.id, queued.id, queued.id]);
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('keeps a network-failed action out of failed state', async () => {
    global.fetch = jest.fn(() =>
      Promise.reject(new TypeError('connection reset')),
    ) as unknown as typeof fetch;
    const queued = action('network-failed');
    await persistConsoleActionAndWait(queued);
    await expect(deliverPersistedConsoleAction(queued)).rejects.toBeInstanceOf(
      ConsoleNetworkError,
    );
    expect(
      loadPersistedConsoleActions().map((entry) => [
        entry.id,
        entry.failedReason,
      ]),
    ).toEqual([[queued.id, undefined]]);
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('does not check status when the connectivity probe is offline', async () => {
    const requests: string[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      requests.push(url);
      if (url === '/api/triage')
        return new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          ),
        );
      return Promise.reject(new TypeError('Failed to fetch'));
    }) as unknown as typeof fetch;
    const queued = action('offline');
    await persistConsoleActionAndWait(queued);
    const delivery = deliverPersistedConsoleAction(queued);
    const rejection =
      expect(delivery).rejects.toBeInstanceOf(ConsoleNetworkError);
    await settle();
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();
    await rejection;
    expect(requests).toContain(CONSOLE_CONNECTIVITY_PROBE_PATH);
    expect(requests).not.toContain('/api/actionstatus');
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('keeps the existing failure for an accepted action whose status becomes unknown', async () => {
    global.fetch = jest.fn((url: string) =>
      Promise.resolve(
        response(
          url === '/api/triage'
            ? { ok: true, state: 'in_progress', actionId: 'accepted-unknown' }
            : { ok: true, state: 'unknown' },
        ),
      ),
    ) as unknown as typeof fetch;
    const queued = action('accepted-unknown');
    await persistConsoleActionAndWait(queued);
    await expect(deliverPersistedConsoleAction(queued)).rejects.toThrow(
      'The server no longer has the accepted action result.',
    );
    expect(loadPersistedConsoleActions()).toEqual([
      expect.objectContaining({
        id: queued.id,
        failedReason: 'The server no longer has the accepted action result.',
      }),
    ]);
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('fails an accepted action with unknown status after an earlier connection cut without resending', async () => {
    const sends: string[] = [];
    const queued = action('cut-then-accepted-unknown');
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/triage') {
        sends.push(url);
        if (sends.length === 1)
          return Promise.reject(new TypeError('connection reset'));
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: queued.id }),
        );
      }
      if (url === CONSOLE_CONNECTIVITY_PROBE_PATH)
        return Promise.resolve(response({ ok: true }));
      return Promise.resolve(response({ ok: true, state: 'unknown' }));
    }) as unknown as typeof fetch;
    await persistConsoleActionAndWait(queued);
    const rejected = jest.fn();
    void deliverPersistedConsoleAction(queued).catch(rejected);
    await settle();
    jest.advanceTimersByTime(1000);
    await settle();
    expect(sends).toHaveLength(2);
    jest.advanceTimersByTime(1000);
    await settle();
    try {
      expect(rejected).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'The server no longer has the accepted action result.',
        }),
      );
      expect(sends).toHaveLength(2);
      expect(loadPersistedConsoleActions()).toEqual([
        expect.objectContaining({
          id: queued.id,
          failedReason: 'The server no longer has the accepted action result.',
        }),
      ]);
    } finally {
      removePersistedConsoleAction(queued.id, 'discarded');
    }
  });

  it.each([
    [0, 30000],
    [1, 60000],
    [2, 120000],
  ])('retains backoff after retry %i as %i ms', (attempt, delay) => {
    expect(failedSubmitAutoRetryDelayMs(attempt)).toBe(delay);
  });
});
