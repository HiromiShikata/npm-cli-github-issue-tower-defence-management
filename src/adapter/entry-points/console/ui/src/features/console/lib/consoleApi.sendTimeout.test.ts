import { act, renderHook } from '@testing-library/react';

import { useConsoleActionQueue } from '../hooks/useConsoleActionQueue';
import {
  postConsoleOperation,
  SUBMIT_HEDGE_DELAY_MS,
  SUBMIT_REQUEST_TIMEOUT_MS,
} from './consoleApi';

const OPERATION_PATH = '/api/triage';
const ACTION_ID = 'direct-comment-hedge';

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true }),
  }) as Response;

describe('direct operation send hedge', () => {
  let originalFetch: typeof fetch;
  let originalWebSocket: typeof WebSocket;
  let originalVisibilityState: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalFetch = global.fetch;
    originalWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = undefined as unknown as typeof WebSocket;
    originalVisibilityState = Object.getOwnPropertyDescriptor(
      document,
      'visibilityState',
    );
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    globalThis.WebSocket = originalWebSocket;
    if (originalVisibilityState === undefined) {
      Reflect.deleteProperty(document, 'visibilityState');
    } else {
      Object.defineProperty(
        document,
        'visibilityState',
        originalVisibilityState,
      );
    }
    jest.useRealTimers();
  });

  it('rejects at the timeout ceiling when a hidden page cannot start a hedge', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    global.fetch = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    ) as unknown as typeof fetch;

    let settled = false;
    const outcome = postConsoleOperation(OPERATION_PATH, {
      actionId: ACTION_ID,
      action: 'close',
    }).then(
      () => 'resolved',
      () => {
        settled = true;
        return 'rejected';
      },
    );

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SUBMIT_REQUEST_TIMEOUT_MS);
    });

    expect(settled).toBe(true);
    await expect(outcome).resolves.toBe('rejected');
  });

  it('starts the replacement immediately when the page becomes visible', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    const requestActionIds: string[] = [];
    const executionCountByActionId = new Map<string, number>();
    let answerSecondRequest: (() => void) | undefined;
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      const requestBody = JSON.parse(String(init?.body)) as {
        actionId: string;
      };
      requestActionIds.push(requestBody.actionId);
      if (requestActionIds.length === 1) {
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

    const { unmount } = renderHook(() => useConsoleActionQueue());
    const outcome = postConsoleOperation(OPERATION_PATH, {
      actionId: ACTION_ID,
      action: 'close',
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    });
    expect(requestActionIds).toHaveLength(1);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(requestActionIds).toEqual([ACTION_ID, ACTION_ID]);
    answerSecondRequest?.();
    await expect(outcome).resolves.toMatchObject({ ok: true });
    expect(executionCountByActionId.get(ACTION_ID)).toBe(1);
    unmount();
  });
});
