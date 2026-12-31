import 'fake-indexeddb/auto';
import { setImmediate as realSetImmediate } from 'node:timers';

import {
  ConsoleSubmitStillInProgressError,
  deliverPersistedConsoleAction,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
  SUBMIT_IN_PROGRESS_MAX_WAIT_MS,
  SUBMIT_REQUEST_TIMEOUT_MS,
  SUBMIT_STATUS_POLL_INTERVAL_MS,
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
  for (let turn = 0; turn < 8; turn += 1) {
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
};

const waitForTriageSends = async (
  triageBodies: unknown[],
  expectedCount: number,
): Promise<void> => {
  for (
    let turn = 0;
    turn < 20 && triageBodies.length < expectedCount;
    turn += 1
  ) {
    await settle();
  }
  expect(triageBodies).toHaveLength(expectedCount);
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

  it('resolves after in-progress polls become completed with one timed-out send and one final resend using the same action id', async () => {
    const triageBodies: unknown[] = [];
    const executionCountByActionId = new Map<string, number>();
    const statuses = ['in_progress', 'in_progress', 'completed'];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        const requestBody = JSON.parse(String(init?.body)) as {
          actionId: string;
        };
        triageBodies.push(requestBody);
        if (triageBodies.length === 1) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        }
        if (!executionCountByActionId.has(requestBody.actionId)) {
          executionCountByActionId.set(requestBody.actionId, 1);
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

    const queuedAction = action('action-in-progress');
    await persistConsoleActionAndWait(queuedAction);
    const delivery = deliverPersistedConsoleAction(queuedAction);
    let settled = false;
    void delivery.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await settle();
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();
    const maxPollSteps =
      Math.ceil(
        SUBMIT_IN_PROGRESS_MAX_WAIT_MS / SUBMIT_STATUS_POLL_INTERVAL_MS,
      ) + 2;
    for (let step = 0; step < maxPollSteps && !settled; step += 1) {
      jest.advanceTimersByTime(SUBMIT_STATUS_POLL_INTERVAL_MS);
      await settle();
    }

    await expect(delivery).resolves.toMatchObject({ ok: true });
    expect(executionCountByActionId.get('action-in-progress')).toBe(1);
    expect([...executionCountByActionId.values()]).toEqual([1]);
    expect(
      triageBodies.map((body) => (body as { actionId: string }).actionId),
    ).toEqual(triageBodies.map(() => 'action-in-progress'));
  });

  it('does not resend when the server reports that the timed-out action already completed', async () => {
    const triageBodies: unknown[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        triageBodies.push(JSON.parse(String(init?.body)));
        return Promise.resolve(response({ ok: true, state: 'completed' }));
      }
      return Promise.reject(new Error(`unexpected request to ${url}`));
    }) as unknown as typeof fetch;

    const queuedAction = action('action-already-completed');
    await persistConsoleActionAndWait(queuedAction);
    const delivery = deliverPersistedConsoleAction(queuedAction);
    await waitForTriageSends(triageBodies, 1);

    await expect(delivery).resolves.toMatchObject({ ok: true });
    expect(triageBodies).toHaveLength(1);
    removePersistedConsoleAction(queuedAction.id, 'discarded');
  });

  it('executes a slow response once when it answers within 15 seconds', async () => {
    const triageBodies: unknown[] = [];
    const executionCountByActionId = new Map<string, number>();
    let resolveResponse: ((response: Response) => void) | undefined;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url === '/api/triage') {
        const requestBody = JSON.parse(String(init?.body)) as {
          actionId: string;
        };
        triageBodies.push(requestBody);
        if (!executionCountByActionId.has(requestBody.actionId)) {
          executionCountByActionId.set(requestBody.actionId, 1);
        }
        return new Promise<Response>((resolve) => {
          resolveResponse = resolve;
        });
      }
      return Promise.reject(new Error(`unexpected request to ${url}`));
    }) as unknown as typeof fetch;

    const queuedAction = action('action-slow-but-answered');
    await persistConsoleActionAndWait(queuedAction);
    const delivery = deliverPersistedConsoleAction(queuedAction);
    await waitForTriageSends(triageBodies, 1);
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS - 1);
    resolveResponse?.(response({ ok: true }));

    await expect(delivery).resolves.toMatchObject({ ok: true });
    expect(executionCountByActionId.get('action-slow-but-answered')).toBe(1);
    expect([...executionCountByActionId.values()]).toEqual([1]);
    removePersistedConsoleAction(queuedAction.id, 'discarded');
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

    const queuedAction = action('action-still-running');
    await persistConsoleActionAndWait(queuedAction);
    const delivery = deliverPersistedConsoleAction(queuedAction);
    let settled = false;
    void delivery.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await settle();
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();
    const maxPollSteps =
      Math.ceil(
        SUBMIT_IN_PROGRESS_MAX_WAIT_MS / SUBMIT_STATUS_POLL_INTERVAL_MS,
      ) + 2;
    for (let step = 0; step < maxPollSteps && !settled; step += 1) {
      jest.advanceTimersByTime(SUBMIT_STATUS_POLL_INTERVAL_MS);
      await settle();
    }

    await expect(delivery).rejects.toBeInstanceOf(
      ConsoleSubmitStillInProgressError,
    );
    await expect(delivery).rejects.toThrow(
      `${SUBMIT_IN_PROGRESS_MAX_WAIT_MS} ms`,
    );
    removePersistedConsoleAction(queuedAction.id, 'discarded');
  });

  it('keeps the submit queued without a failure reason when the in-progress wait is exhausted', async () => {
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

    const queuedAction = action('action-queued-after-in-progress-timeout');
    await persistConsoleActionAndWait(queuedAction);
    const flush = flushPersistedConsoleActions();
    await settle();
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
    await settle();
    const maxPollSteps =
      Math.ceil(
        SUBMIT_IN_PROGRESS_MAX_WAIT_MS / SUBMIT_STATUS_POLL_INTERVAL_MS,
      ) + 2;
    for (let step = 0; step < maxPollSteps; step += 1) {
      jest.advanceTimersByTime(SUBMIT_STATUS_POLL_INTERVAL_MS);
      await settle();
    }

    const outcome = await flush;
    expect(outcome).toBe('offline');
    const persistedActions = loadPersistedConsoleActions();
    expect(persistedActions).toHaveLength(1);
    expect(persistedActions.map((action) => action.id)).toEqual([
      queuedAction.id,
    ]);
    expect(persistedActions.map((action) => action.failedReason)).toEqual([
      undefined,
    ]);
    removePersistedConsoleAction(queuedAction.id, 'discarded');
  });
});
