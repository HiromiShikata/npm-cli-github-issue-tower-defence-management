import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  type ConsoleOfflinePayload,
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

const CREATE_PATH = '/api/createissue';
const ACTION_ID = 'create-task-1';
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const FIRST_BACKOFF_MS = 30_000;

const failedCreateTask = (
  overrides: Partial<ConsoleOfflineQueuedAction> = {},
): ConsoleOfflineQueuedAction => ({
  id: ACTION_ID,
  actionId: ACTION_ID,
  message: 'Creating task — "x"',
  color: 'blue',
  enqueuedAt: 1,
  itemUrl: '',
  projectItemId: '',
  itemNumber: 0,
  itemTitle: null,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  isPr: false,
  apiPath: CREATE_PATH,
  requestBody: { pjcode: 'acme', title: 'x', nameWithOwner: 'o/r' },
  failedReason: 'GitHub could not be reached to confirm the task creation.',
  ...overrides,
});

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});

const recordedDiagnostics: Array<{
  type: string;
  reason?: string;
  actionId?: string;
}> = [];

jest.mock('../lib/clientDiagnostics', () => {
  const actual = jest.requireActual('../lib/clientDiagnostics');
  return {
    ...actual,
    flushClientDiagnostics: jest.fn(() => Promise.resolve()),
    recordClientDiagnostic: (draft: {
      type: string;
      reason?: string;
      actionId?: string;
    }) => {
      recordedDiagnostics.push(draft);
    },
  };
});

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));

const installCreateFetch = (
  answerFor: (attempt: number) => ReturnType<typeof jsonResponse>,
) => {
  const submitActionIds: unknown[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CREATE_PATH) {
      submitActionIds.push(
        (JSON.parse(String(init?.body)) as { actionId: unknown }).actionId,
      );
      return Promise.resolve(answerFor(submitActionIds.length));
    }
    return Promise.resolve(jsonResponse(200, {}));
  }) as unknown as typeof fetch;
  return submitActionIds;
};

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let round = 0; round < 10; round += 1) {
      await whenPersistedWritesSettled();
      await new Promise<void>((resolve) => {
        realSetImmediate(resolve);
      });
    }
  });
};

const advanceByMs = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
};

describe('useConsoleActionQueue automatic re-send of failed submits', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
    recordedDiagnostics.length = 0;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it('re-sends a failed entry persisted by the previous version on page load with its own actionId and removes it once the server answers', async () => {
    const submitActionIds = installCreateFetch(() =>
      jsonResponse(200, {
        ok: true,
        issueUrl: 'https://github.com/o/r/issues/1',
      }),
    );
    setPersistedConsoleActionsForStory([failedCreateTask()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    expect({
      submitActionIds,
      failedIds: result.current.consoleFailedSubmits.map((s) => s.id),
      queuedIds: result.current.consoleQueuedSubmits.map((s) => s.id),
      stored: (await durableSubmitQueueStore.listActions()).map((a) => a.id),
      autoRetried: recordedDiagnostics
        .filter((d) => d.type === 'submit_auto_retried')
        .map((d) => [d.actionId, d.reason]),
    }).toEqual({
      submitActionIds: [ACTION_ID],
      failedIds: [],
      queuedIds: [],
      stored: [],
      autoRetried: [[ACTION_ID, 'page_load#1']],
    });
  });

  it('re-sends again after the backoff when the server still answers HTTP 500, reusing the same actionId, and removes the entry on success', async () => {
    const submitActionIds = installCreateFetch((attempt) =>
      attempt < 3
        ? jsonResponse(500, { error: 'listing failed' })
        : jsonResponse(200, {
            ok: true,
            issueUrl: 'https://github.com/o/r/issues/1',
          }),
    );
    setPersistedConsoleActionsForStory([failedCreateTask()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const failedAfterFirstAttempt = result.current.consoleFailedSubmits.length;
    await advanceByMs(FIRST_BACKOFF_MS);
    const failedAfterSecondAttempt = result.current.consoleFailedSubmits.length;
    await advanceByMs(FIRST_BACKOFF_MS * 2);

    expect({
      failedAfterFirstAttempt,
      failedAfterSecondAttempt,
      submitActionIds,
      failedAtEnd: result.current.consoleFailedSubmits.length,
      stored: (await durableSubmitQueueStore.listActions()).length,
    }).toEqual({
      failedAfterFirstAttempt: 1,
      failedAfterSecondAttempt: 1,
      submitActionIds: [ACTION_ID, ACTION_ID, ACTION_ID],
      failedAtEnd: 0,
      stored: 0,
    });
  });

  it('keeps re-sending past eight attempts, at most one request per backoff ceiling, with the same actionId, until the server answers', async () => {
    const submitActionIds = installCreateFetch((attempt) =>
      attempt <= 20
        ? jsonResponse(500, { error: 'listing failed' })
        : jsonResponse(200, {
            ok: true,
            issueUrl: 'https://github.com/o/r/issues/1',
          }),
    );
    setPersistedConsoleActionsForStory([failedCreateTask()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    for (let step = 0; step < 24; step += 1) {
      await advanceByMs(FIVE_MINUTES_MS);
    }
    const sendsAfterTwoHours = submitActionIds.length;
    for (let step = 0; step < 24; step += 1) {
      await advanceByMs(FIVE_MINUTES_MS);
    }

    expect({
      moreThanEightSends: sendsAfterTwoHours > 8,
      noMoreThanOnePerCeiling: sendsAfterTwoHours <= 4 + 24,
      onlyOneActionId: [...new Set(submitActionIds)],
      failedAtEnd: result.current.consoleFailedSubmits.length,
      stored: (await durableSubmitQueueStore.listActions()).length,
    }).toEqual({
      moreThanEightSends: true,
      noMoreThanOnePerCeiling: true,
      onlyOneActionId: [ACTION_ID],
      failedAtEnd: 0,
      stored: 0,
    });
  });

  it('clears the error toast of a submit once it is delivered by the automatic re-send', async () => {
    installCreateFetch((attempt) =>
      attempt === 1
        ? jsonResponse(500, { error: 'listing failed' })
        : jsonResponse(200, {
            ok: true,
            issueUrl: 'https://github.com/o/r/issues/1',
          }),
    );
    setPersistedConsoleActionsForStory([
      failedCreateTask({ failedReason: undefined }),
    ]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const toastAfterFailure = result.current.error.map((e) => e.actionIds);
    await advanceByMs(FIRST_BACKOFF_MS);

    expect({
      toastAfterFailure,
      toastAfterDelivery: result.current.error.length,
      failedAtEnd: result.current.consoleFailedSubmits.length,
    }).toEqual({
      toastAfterFailure: [[ACTION_ID]],
      toastAfterDelivery: 0,
      failedAtEnd: 0,
    });
  });

  it('clears the error toast of a refused submit once Retry all delivers it', async () => {
    installCreateFetch((attempt) =>
      attempt === 1
        ? jsonResponse(422, { error: 'Validation failed' })
        : jsonResponse(200, {
            ok: true,
            issueUrl: 'https://github.com/o/r/issues/1',
          }),
    );
    setPersistedConsoleActionsForStory([
      failedCreateTask({ failedReason: undefined }),
    ]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const toastAfterRefusal = result.current.error.length;
    act(() => {
      result.current.retryAllFailedSubmits();
    });
    await settle();

    expect({
      toastAfterRefusal,
      toastAfterRetryAll: result.current.error.length,
    }).toEqual({ toastAfterRefusal: 1, toastAfterRetryAll: 0 });
  });

  it('shows an error toast when a submit that was already re-sent automatically is then refused with HTTP 4xx', async () => {
    installCreateFetch((attempt) =>
      attempt === 1
        ? jsonResponse(500, { error: 'listing failed' })
        : jsonResponse(422, { error: 'Validation failed' }),
    );
    setPersistedConsoleActionsForStory([
      failedCreateTask({ failedReason: undefined }),
    ]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    act(() => {
      result.current.dismissError(result.current.error[0].id);
    });
    await advanceByMs(FIRST_BACKOFF_MS);

    expect({
      toasts: result.current.error.map((e) => e.reason),
      refused: result.current.consoleFailedSubmits.map(
        (s) => s.definitiveRefusal,
      ),
    }).toEqual({ toasts: ['Validation failed'], refused: [true] });
  });

  it('clears the error toast of a live submit whose commit failed once its persisted entry is delivered by the automatic re-send', async () => {
    const submitActionIds = installCreateFetch(() =>
      jsonResponse(200, {
        ok: true,
        issueUrl: 'https://github.com/o/r/issues/1',
      }),
    );
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const {
      id: _ignored,
      failedReason: _unused,
      ...payload
    } = failedCreateTask();
    const offlinePayload = payload as ConsoleOfflinePayload;

    act(() => {
      result.current.enqueue({
        message: 'Creating task — "live"',
        color: 'blue',
        commit: () => Promise.reject(new Error('could not be confirmed')),
        advance: () => undefined,
        offline: [
          {
            ...offlinePayload,
            requestBody: {
              ...offlinePayload.requestBody,
              actionId: ACTION_ID,
            },
          },
        ],
      });
    });
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);
    const toastsAfterFailure = result.current.error.length;
    await advanceByMs(FIRST_BACKOFF_MS * 2);

    expect({
      toastsAfterFailure,
      toastsAfterDelivery: result.current.error.length,
      sentWithActionId: submitActionIds.every((id) => id === ACTION_ID),
      sends: submitActionIds.length >= 1,
      stored: (await durableSubmitQueueStore.listActions()).length,
    }).toEqual({
      toastsAfterFailure: 1,
      toastsAfterDelivery: 0,
      sentWithActionId: true,
      sends: true,
      stored: 0,
    });
  });

  it.each<[string, () => void]>([
    [
      'the page becomes visible',
      () => document.dispatchEvent(new Event('visibilitychange')),
    ],
    [
      'the browser comes back online',
      () => window.dispatchEvent(new Event('online')),
    ],
  ])(
    'sends immediately and restarts the backoff at the first delay when %s',
    async (_name, trigger) => {
      const submitActionIds = installCreateFetch(() =>
        jsonResponse(500, { error: 'listing failed' }),
      );
      setPersistedConsoleActionsForStory([failedCreateTask()]);

      renderHook(() => useConsoleActionQueue());
      await settle();
      await advanceByMs(FIRST_BACKOFF_MS);
      await advanceByMs(FIRST_BACKOFF_MS * 2);
      const sendsBeforeTrigger = submitActionIds.length;
      await advanceByMs(FIRST_BACKOFF_MS * 2 - 1000);
      const sendsJustBeforeNextBackoff = submitActionIds.length;

      act(() => {
        trigger();
      });
      await settle();
      const sendsAfterTrigger = submitActionIds.length;
      await advanceByMs(FIRST_BACKOFF_MS + 1000);

      expect({
        sendsBeforeTrigger,
        noSendBeforeBackoffElapsed:
          sendsJustBeforeNextBackoff === sendsBeforeTrigger,
        immediateSend: sendsAfterTrigger - sendsJustBeforeNextBackoff,
        sendAfterFirstDelay: submitActionIds.length - sendsAfterTrigger,
      }).toEqual({
        sendsBeforeTrigger: 3,
        noSendBeforeBackoffElapsed: true,
        immediateSend: 1,
        sendAfterFirstDelay: 1,
      });
    },
  );

  it('clears the error toast of a refused submit once a manual retry of that one entry delivers it', async () => {
    installCreateFetch((attempt) =>
      attempt === 1
        ? jsonResponse(422, { error: 'Validation failed' })
        : jsonResponse(200, {
            ok: true,
            issueUrl: 'https://github.com/o/r/issues/1',
          }),
    );
    setPersistedConsoleActionsForStory([
      failedCreateTask({ failedReason: undefined }),
    ]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const toastAfterRefusal = result.current.error.length;
    act(() => {
      result.current.retryFailedSubmit(ACTION_ID);
    });
    await settle();

    expect({
      toastAfterRefusal,
      toastAfterManualRetry: result.current.error.length,
    }).toEqual({ toastAfterRefusal: 1, toastAfterManualRetry: 0 });
  });

  it('does not re-send an entry the server refused with HTTP 4xx, keeps it listed, and re-sends it on retry all', async () => {
    const submitActionIds = installCreateFetch((attempt) =>
      attempt === 1
        ? jsonResponse(422, { error: 'Validation failed' })
        : jsonResponse(200, {
            ok: true,
            issueUrl: 'https://github.com/o/r/issues/1',
          }),
    );
    setPersistedConsoleActionsForStory([failedCreateTask()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    await advanceByMs(ONE_HOUR_MS);
    const sendsBeforeRetryAll = submitActionIds.length;
    const refused = result.current.consoleFailedSubmits.map((s) => [
      s.id,
      s.failedReason,
      s.definitiveRefusal,
    ]);

    act(() => {
      result.current.retryAllFailedSubmits();
    });
    await settle();

    expect({
      sendsBeforeRetryAll,
      refused,
      submitActionIds,
      failedAtEnd: result.current.consoleFailedSubmits.length,
    }).toEqual({
      sendsBeforeRetryAll: 1,
      refused: [[ACTION_ID, 'Validation failed', true]],
      submitActionIds: [ACTION_ID, ACTION_ID],
      failedAtEnd: 0,
    });
  });

  it('retries every failed entry with one retry all call', async () => {
    const submitActionIds = installCreateFetch(() =>
      jsonResponse(200, {
        ok: true,
        issueUrl: 'https://github.com/o/r/issues/1',
      }),
    );
    setPersistedConsoleActionsForStory([
      failedCreateTask({ id: 'a', actionId: 'a', definitiveRefusal: true }),
      failedCreateTask({ id: 'b', actionId: 'b', definitiveRefusal: true }),
    ]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const sendsBeforeRetryAll = submitActionIds.length;
    act(() => {
      result.current.retryAllFailedSubmits();
    });
    await settle();

    expect({
      sendsBeforeRetryAll,
      submitActionIds,
      failedAtEnd: result.current.consoleFailedSubmits.length,
    }).toEqual({
      sendsBeforeRetryAll: 0,
      submitActionIds: ['a', 'b'],
      failedAtEnd: 0,
    });
  });
});
