import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { postConsoleOperation } from '../lib/consoleApi';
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

  it('returns a direct send to the persistent resend queue with its actionId after no response for 15 seconds', async () => {
    const sendActionIds: unknown[] = [];
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      sendActionIds.push(
        (JSON.parse(String(init?.body)) as { actionId?: unknown }).actionId,
      );
      if (sendActionIds.length > 1) {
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
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 15_000);
    });
    await settle();

    expect(sendActionIds).toEqual([ACTION_ID]);
    expect(
      (await durableSubmitQueueStore.listActions()).map((entry) => ({
        id: entry.id,
        actionId: entry.actionId,
      })),
    ).toEqual([{ id: ACTION_ID, actionId: ACTION_ID }]);
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(sendActionIds).toEqual([ACTION_ID, ACTION_ID]);
  });
});
