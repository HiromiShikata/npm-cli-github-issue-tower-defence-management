import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import {
  postConsoleOperation,
  SUBMIT_HEDGE_DELAY_MS,
} from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

const OPERATION_PATH = '/api/triage';
const ACTION_ID = 'direct-send-timeout';

const action: ConsoleOfflineQueuedAction = {
  id: ACTION_ID,
  actionId: ACTION_ID,
  message: 'Close issue 1',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/example/repository/issues/1',
  projectItemId: 'project-item-1',
  itemNumber: 1,
  repo: 'example/repository',
  nameWithOwner: 'example/repository',
  isPr: false,
  apiPath: OPERATION_PATH,
  requestBody: {
    pjcode: 'example',
    action: 'close',
    issueUrl: 'https://github.com/example/repository/issues/1',
    projectItemId: 'project-item-1',
  },
};

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let round = 0; round < 10; round += 1) {
      await whenPersistedWritesSettled();
      await new Promise<void>((resolve) => realSetImmediate(resolve));
    }
  });
};

describe('useConsoleActionQueue direct send timeout', () => {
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

  it('resends a stalled direct send after the five-second undo window and executes it once', async () => {
    const sendActionIds: unknown[] = [];
    let executionCount = 0;
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      sendActionIds.push(
        (JSON.parse(String(init?.body)) as { actionId?: unknown }).actionId,
      );
      if (sendActionIds.length > 1) {
        executionCount += 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
          text: async () => '{}',
        } as Response);
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleActionQueue());
    act(() => {
      result.current.enqueue({
        message: action.message,
        color: action.color,
        offline: [action],
        advance: jest.fn(),
        commit: async () => {
          await postConsoleOperation(OPERATION_PATH, {
            ...action.requestBody,
            actionId: ACTION_ID,
          });
        },
      });
    });
    await settle();
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 5_000);
    });
    await settle();

    expect(sendActionIds).toEqual([ACTION_ID, ACTION_ID]);
    expect(executionCount).toBe(1);
    expect(await durableSubmitQueueStore.listActions()).toEqual([]);
  });

  it.each([6_000, 12_000])(
    'delivers a stalled direct send once when the replacement response takes %s ms',
    async (responseDelayMs) => {
      const sendActionIds: unknown[] = [];
      const executionCountByActionId = new Map<string, number>();
      global.fetch = jest.fn((_url: string, init?: RequestInit) => {
        const requestBody = JSON.parse(String(init?.body)) as {
          actionId: string;
        };
        sendActionIds.push(
          requestBody.actionId,
        );
        if (sendActionIds.length === 1) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        }
        const isFirstExecution = !executionCountByActionId.has(
          requestBody.actionId,
        );
        if (isFirstExecution) {
          executionCountByActionId.set(requestBody.actionId, 1);
        }
        if (!isFirstExecution) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ ok: true }),
            text: async () => '{}',
          } as Response);
        }
        return new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                ok: true,
                status: 200,
                json: async () => ({ ok: true }),
                text: async () => '{}',
              } as Response),
            responseDelayMs,
          );
        });
      }) as unknown as typeof fetch;

      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue({
          message: action.message,
          color: action.color,
          offline: [action],
          advance: jest.fn(),
          commit: async () => {
            await postConsoleOperation(OPERATION_PATH, {
              ...action.requestBody,
              actionId: ACTION_ID,
            });
          },
        });
      });
      await settle();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 5_000);
      });
      await settle();
      await act(async () => {
        // The async advance lets the hedge fetch run at its own time.
        await jest.advanceTimersByTimeAsync(
          SUBMIT_HEDGE_DELAY_MS + responseDelayMs,
        );
      });
      await settle();

      expect([...new Set(sendActionIds)]).toEqual([ACTION_ID]);
      expect(executionCountByActionId.get(ACTION_ID)).toBe(1);
      expect([...executionCountByActionId.values()]).toEqual([1]);
      expect(await durableSubmitQueueStore.listActions()).toEqual([]);
    },
  );

  it('sends an unsent action within five seconds when connectivity returns', async () => {
    const sendActionIds: unknown[] = [];
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      sendActionIds.push(
        (JSON.parse(String(init?.body)) as { actionId?: unknown }).actionId,
      );
      if (sendActionIds.length === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
        text: async () => '{}',
      } as Response);
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleActionQueue());
    act(() => {
      result.current.enqueue({
        message: action.message,
        color: action.color,
        offline: [action],
        advance: jest.fn(),
        commit: async () => {
          await postConsoleOperation(OPERATION_PATH, {
            ...action.requestBody,
            actionId: ACTION_ID,
          });
        },
      });
    });
    await settle();
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 5_000);
    });
    await settle();
    window.dispatchEvent(new Event('online'));
    await settle();

    expect(sendActionIds).toEqual([ACTION_ID, ACTION_ID]);
  });
});
