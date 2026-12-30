import 'fake-indexeddb/auto';

import {
  deliverConsoleAction,
  SUBMIT_HEDGE_DELAY_MS,
  SUBMIT_REQUEST_TIMEOUT_MS,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const action = (actionId: string): ConsoleOfflineQueuedAction => ({
  id: actionId,
  actionId,
  message: 'post comment',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/example/repository/issues/1',
  projectItemId: 'project-item-1',
  itemNumber: 1,
  itemTitle: null,
  repo: 'example/repository',
  nameWithOwner: 'example/repository',
  isPr: false,
  apiPath: '/api/comment',
  requestBody: {
    pjcode: 'example',
    issueUrl: 'https://github.com/example/repository/issues/1',
    body: 'post comment',
  },
});

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true }),
  }) as Response;

describe('persisted comment delivery hedge', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('keeps the first request open while answering the second request once', async () => {
    const requestActionIds: string[] = [];
    const executionCountByActionId = new Map<string, number>();
    let answerSecondRequest: (() => void) | undefined;
    let firstRequestSignal: AbortSignal | null | undefined;
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      const requestBody = JSON.parse(String(init?.body)) as {
        actionId: string;
      };
      requestActionIds.push(requestBody.actionId);
      if (requestActionIds.length === 1) {
        firstRequestSignal = init?.signal;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      executionCountByActionId.set(
        requestBody.actionId,
        (executionCountByActionId.get(requestBody.actionId) ?? 0) + 1,
      );
      return new Promise<Response>((resolve) => {
        answerSecondRequest = () => resolve(response());
      });
    }) as unknown as typeof fetch;

    const delivery = deliverConsoleAction(action('persisted-comment-hedge'));
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);

    expect(requestActionIds).toEqual([
      'persisted-comment-hedge',
      'persisted-comment-hedge',
    ]);
    expect(firstRequestSignal?.aborted).toBe(false);

    answerSecondRequest?.();
    await expect(delivery).resolves.toMatchObject({ ok: true });
    expect(executionCountByActionId.get('persisted-comment-hedge')).toBe(1);
  });

  it.each([9000])(
    'does not abort the first request before the timeout ceiling when the second response takes %s ms',
    async (responseDelayMs) => {
      const requestActionIds: string[] = [];
      const executionCountByActionId = new Map<string, number>();
      let firstRequestSignal: AbortSignal | null | undefined;
      global.fetch = jest.fn((_url: string, init?: RequestInit) => {
        const requestBody = JSON.parse(String(init?.body)) as {
          actionId: string;
        };
        requestActionIds.push(requestBody.actionId);
        if (requestActionIds.length === 1) {
          firstRequestSignal = init?.signal;
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        }
        executionCountByActionId.set(
          requestBody.actionId,
          (executionCountByActionId.get(requestBody.actionId) ?? 0) + 1,
        );
        return new Promise<Response>((resolve) => {
          setTimeout(() => resolve(response()), responseDelayMs);
        });
      }) as unknown as typeof fetch;

      const delivery = deliverConsoleAction(action('persisted-comment-slow'));
      await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);

      expect(requestActionIds).toHaveLength(2);
      expect(firstRequestSignal?.aborted).toBe(false);

      await jest.advanceTimersByTimeAsync(responseDelayMs);
      await expect(delivery).resolves.toMatchObject({ ok: true });
      expect(firstRequestSignal?.aborted).toBe(false);
      expect(executionCountByActionId.get('persisted-comment-slow')).toBe(1);
      expect(SUBMIT_REQUEST_TIMEOUT_MS).toBeGreaterThan(
        SUBMIT_HEDGE_DELAY_MS + responseDelayMs,
      );
    },
  );
});
