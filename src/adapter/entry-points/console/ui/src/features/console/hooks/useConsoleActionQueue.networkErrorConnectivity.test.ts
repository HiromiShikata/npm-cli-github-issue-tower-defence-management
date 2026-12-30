import { setImmediate as realSetImmediate } from 'node:timers';
import type {
  ConsoleActionQueue,
  ConsoleOfflineQueuedAction,
} from './useConsoleActionQueue';

jest.resetModules();

const mockRecordClientDiagnostic: jest.Mock = jest.fn();
jest.doMock('../lib/clientDiagnostics', () => ({
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
  recordClientDiagnostic: mockRecordClientDiagnostic,
}));
jest.doMock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));

const { act, renderHook } = require('@testing-library/react');
const {
  setItemDetailPrefetchNetworkFailureHandler,
} = require('../lib/consoleItemDetailPrefetch');
const { durableSubmitQueueStore } = require('../lib/durableSubmitQueueStore');
const { ACTION_TOAST_DELAY_MS } = require('../logic/actionToast');
const {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} = require('./consoleActionDelivery');
const { useConsoleActionQueue } = require('./useConsoleActionQueue');
const { CONSOLE_CONNECTIVITY_PROBE_PATH } = require('./useConsoleConnectivity');

const TRIAGE_PATH = '/api/triage';
const ACTION_ID = 'network-error-triage';
const CONNECTION_RESET_MESSAGE = 'connection reset';
const PROBE_ERROR_MESSAGE = 'Failed to fetch';
const PROBE_FAILED_LITERAL = 'probe failed';
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const DELIVERY_WINDOW_MS = 3 * MINUTE_MS;
const PROBE_WINDOW_MS = 2 * MINUTE_MS;
const FIRST_MINUTE_MAX_SENDS = 3;

const triageSubmit: ConsoleOfflineQueuedAction = {
  id: ACTION_ID,
  actionId: ACTION_ID,
  message: 'Closed issue 866',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/o/r/issues/866',
  projectItemId: 'PVTI_2',
  itemNumber: 866,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  isPr: false,
  apiPath: TRIAGE_PATH,
  requestBody: {
    pjcode: 'acme',
    action: 'close',
    issueUrl: 'https://github.com/o/r/issues/866',
    projectItemId: 'PVTI_2',
    actionId: ACTION_ID,
  },
};

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});

type SubmitSend = { actionId: unknown; sentAt: number };

const installFetch = (options: {
  probeAnswers: boolean | (() => boolean);
  submitAnswer: (sendNumber: number, signal?: AbortSignal) => Promise<unknown>;
  actionStatusAnswer?: (actionId: string) => Promise<unknown>;
}) => {
  const submitSends: SubmitSend[] = [];
  const actionStatusRequests: string[] = [];
  const requestLog: string[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
      const probeAnswers =
        typeof options.probeAnswers === 'function'
          ? options.probeAnswers()
          : options.probeAnswers;
      return probeAnswers
        ? Promise.resolve(jsonResponse(200, {}))
        : Promise.reject(new TypeError(PROBE_ERROR_MESSAGE));
    }
    if (url === '/api/actionstatus') {
      const body = JSON.parse(String(init?.body)) as { actionId: string };
      actionStatusRequests.push(body.actionId);
      requestLog.push('actionstatus');
      return (
        options.actionStatusAnswer?.(body.actionId) ??
        Promise.resolve(jsonResponse(200, { ok: true, state: 'unknown' }))
      );
    }
    if (url === TRIAGE_PATH) {
      const body = JSON.parse(String(init?.body)) as { actionId: unknown };
      submitSends.push({ actionId: body.actionId, sentAt: Date.now() });
      requestLog.push('submit');
      return options.submitAnswer(
        submitSends.length,
        init?.signal ?? undefined,
      );
    }
    return Promise.reject(new Error(`unexpected request to ${url}`));
  }) as unknown as typeof fetch;
  return { submitSends, actionStatusRequests, requestLog };
};

const resetOnFirstSendThenDeliver = (sendNumber: number): Promise<unknown> =>
  sendNumber === 1
    ? Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE))
    : Promise.resolve(jsonResponse(200, { ok: true }));

const resetOnEverySend = (): Promise<unknown> =>
  Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE));

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => {
      realSetImmediate(resolve);
    });
  }
};

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve().then(settlePersistence);
    }
  });
};

const advanceByMs = async (ms: number, stepMs: number): Promise<void> => {
  for (let elapsed = 0; elapsed < ms; elapsed += stepMs) {
    await act(async () => {
      jest.advanceTimersByTime(stepMs);
    });
    await settle();
  }
};

const offlineReasonsRecorded = (): unknown[] =>
  mockRecordClientDiagnostic.mock.calls
    .map(([event]: [{ type: string; to?: string; reason?: unknown }]) => event)
    .filter(
      (event: { type: string; to?: string }) =>
        event.type === 'connectivity_changed' && event.to === 'offline',
    )
    .map((event: { reason?: unknown }) => event.reason);

const enqueueTriageSubmit = (queue: () => ConsoleActionQueue): void => {
  act(() => {
    queue().enqueue({
      message: triageSubmit.message,
      color: triageSubmit.color,
      offline: [triageSubmit],
      commit: async () => {
        const response = await fetch(TRIAGE_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(triageSubmit.requestBody),
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
      },
      advance: () => undefined,
    });
  });
};

describe('useConsoleActionQueue action state recovery', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
    mockRecordClientDiagnostic.mockClear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it('asks for an action state within one second after a reachable connection cut and resends an unknown action', async () => {
    const { submitSends, actionStatusRequests } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnFirstSendThenDeliver,
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS * 2, 100);
    await advanceByMs(SECOND_MS, 100);

    expect({
      actionStatusRequests,
      submitActionIds: submitSends.map((send) => send.actionId),
      resendWithinOneSecond:
        (submitSends[1]?.sentAt ?? Number.POSITIVE_INFINITY) -
          (submitSends[0]?.sentAt ?? 0) <=
        SECOND_MS,
      failedAtEnd: queue().consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      actionStatusRequests: [ACTION_ID],
      submitActionIds: [ACTION_ID, ACTION_ID],
      resendWithinOneSecond: true,
      failedAtEnd: [],
    });
  });

  it('does not resend after a failed action status request until a successful unknown answer', async () => {
    let actionStatusAnswerCount = 0;
    const { submitSends, actionStatusRequests, requestLog } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnFirstSendThenDeliver,
      actionStatusAnswer: () => {
        actionStatusAnswerCount += 1;
        if (actionStatusAnswerCount === 1) {
          requestLog.push('actionstatus_failed');
          return Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE));
        }
        requestLog.push('actionstatus_success');
        return Promise.resolve(
          jsonResponse(200, { ok: true, state: 'unknown' }),
        );
      },
    });
    const firstMount = mountQueue();
    await settle();
    enqueueTriageSubmit(firstMount.queue);
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS * 2 + SECOND_MS, 100);

    expect({
      requestLog,
      submitActionIds: submitSends.map((send) => send.actionId),
    }).toEqual({
      requestLog: ['submit', 'actionstatus', 'actionstatus_failed'],
      submitActionIds: [ACTION_ID],
    });

    firstMount.unmount();
    const { queue } = mountQueue();
    await settle();
    await advanceByMs(SECOND_MS, 100);

    const failedStatusIndex = requestLog.indexOf('actionstatus_failed');
    const successfulStatusIndex = requestLog.indexOf('actionstatus_success');
    expect(failedStatusIndex).toBeGreaterThanOrEqual(0);
    expect(successfulStatusIndex).toBeGreaterThan(failedStatusIndex);
    expect(
      requestLog.slice(failedStatusIndex + 1, successfulStatusIndex),
    ).not.toContain('submit');
    expect(requestLog.slice(successfulStatusIndex + 1)).toContain('submit');
    expect(actionStatusRequests.length).toBeGreaterThanOrEqual(2);
    expect(submitSends.map((send) => send.actionId)).toEqual([
      ACTION_ID,
      ACTION_ID,
    ]);
    expect(queue().consoleFailedSubmits).toEqual([]);
  });

  it('checks a persisted unanswered action before sending after reload and keeps a succeeded action unsent', async () => {
    const { submitSends, actionStatusRequests, requestLog } = installFetch({
      probeAnswers: true,
      submitAnswer: () => Promise.reject(new Error('submit must not be sent')),
      actionStatusAnswer: () =>
        Promise.resolve(
          jsonResponse(200, {
            ok: true,
            state: 'completed',
            statusCode: 200,
            result: { ok: true },
          }),
        ),
    });
    setPersistedConsoleActionsForStory([
      { ...triageSubmit, sentOnce: false, unansweredSendCount: 1 },
    ]);
    const { queue } = mountQueue();
    await settle();
    await advanceByMs(SECOND_MS, 100);

    expect({
      requestLog,
      actionStatusRequests,
      submitActionIds: submitSends.map((send) => send.actionId),
      queuedAtEnd: queue().consoleQueuedSubmits.map((submit) => submit.id),
      failedAtEnd: queue().consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      requestLog: ['actionstatus'],
      actionStatusRequests: [ACTION_ID],
      submitActionIds: [],
      queuedAtEnd: [],
      failedAtEnd: [],
    });
  });

  it.each(['in_progress', 'completed'] as const)(
    'does not resend when the server reports the action is %s',
    async (state) => {
      const { submitSends, actionStatusRequests } = installFetch({
        probeAnswers: true,
        submitAnswer: resetOnEverySend,
        actionStatusAnswer: () =>
          Promise.resolve(
            jsonResponse(
              200,
              state === 'completed'
                ? { ok: true, state, statusCode: 200, result: { ok: true } }
                : { ok: true, state, statusCode: 200 },
            ),
          ),
      });
      const { queue } = mountQueue();
      await settle();
      enqueueTriageSubmit(queue);
      await settle();
      await advanceByMs(ACTION_TOAST_DELAY_MS * 2 + SECOND_MS, 100);

      expect(actionStatusRequests.length).toBeGreaterThanOrEqual(1);
      expect(
        actionStatusRequests.every((actionId) => actionId === ACTION_ID),
      ).toBe(true);
      expect({
        submitActionIds: submitSends.map((send) => send.actionId),
        queuedAtEnd: queue().consoleQueuedSubmits.map((submit) => submit.id),
      }).toEqual({
        submitActionIds: [ACTION_ID],
        queuedAtEnd: state === 'in_progress' ? [ACTION_ID] : [],
      });
    },
  );

  it('waits during an outage and asks for state before resending after reachability returns', async () => {
    let probeAnswers = false;
    const { submitSends, actionStatusRequests } = installFetch({
      probeAnswers: () => probeAnswers,
      submitAnswer: () =>
        probeAnswers
          ? Promise.resolve(jsonResponse(200, { ok: true }))
          : Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE)),
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(MINUTE_MS, SECOND_MS);
    expect(submitSends).toHaveLength(1);

    probeAnswers = true;
    act(() => window.dispatchEvent(new Event('online')));
    await settle();
    await advanceByMs(SECOND_MS, 100);

    expect({
      actionStatusRequests,
      submitActionIds: submitSends.map((send) => send.actionId),
    }).toEqual({
      actionStatusRequests: [ACTION_ID],
      submitActionIds: [ACTION_ID, ACTION_ID],
    });
  });

  it.each(['unknown', 'completed'] as const)(
    'asks for state before sending a previously submitted action after reload when the server reports %s',
    async (state) => {
      const { submitSends, actionStatusRequests, requestLog } = installFetch({
        probeAnswers: true,
        submitAnswer: (sendNumber) =>
          sendNumber === 1
            ? new Promise<unknown>(() => {})
            : Promise.resolve(jsonResponse(200, { ok: true })),
        actionStatusAnswer: () =>
          Promise.resolve(
            jsonResponse(
              200,
              state === 'completed'
                ? { ok: true, state, statusCode: 200, result: { ok: true } }
                : { ok: true, state },
            ),
          ),
      });
      const firstMount = mountQueue();
      await settle();
      enqueueTriageSubmit(firstMount.queue);
      await settle();
      await advanceByMs(ACTION_TOAST_DELAY_MS, 100);
      expect(submitSends).toHaveLength(1);
      firstMount.unmount();

      const { queue } = mountQueue();
      await settle();

      expect({
        actionStatusRequests,
        submitActionIds: submitSends.map((send) => send.actionId),
        requestLog,
        queuedAtEnd: queue().consoleQueuedSubmits.map((submit) => submit.id),
      }).toEqual({
        actionStatusRequests: [ACTION_ID],
        submitActionIds:
          state === 'unknown' ? [ACTION_ID, ACTION_ID] : [ACTION_ID],
        requestLog:
          state === 'unknown'
            ? ['submit', 'actionstatus', 'submit']
            : ['submit', 'actionstatus'],
        queuedAtEnd: [],
      });
    },
  );

  it('stops after three reachable sends, stays failed without automatic retries, and starts a fresh bound on manual retry', async () => {
    const { submitSends } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnEverySend,
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(10 * MINUTE_MS, MINUTE_MS);
    act(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    await advanceByMs(10 * MINUTE_MS, MINUTE_MS);

    const failedReason = queue().consoleFailedSubmits[0]?.failedReason;
    expect({
      sendCountBeforeRetry: submitSends.length,
      failedReason,
    }).toEqual({
      sendCountBeforeRetry: 3,
      failedReason: CONNECTION_RESET_MESSAGE,
    });

    act(() => {
      queue().retryFailedSubmit(ACTION_ID);
    });
    await settle();
    await advanceByMs(10 * MINUTE_MS, MINUTE_MS);
    act(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    await advanceByMs(10 * MINUTE_MS, MINUTE_MS);

    expect({
      sendCountAfterRetry: submitSends.length,
      failedReasonAfterRetry: queue().consoleFailedSubmits[0]?.failedReason,
    }).toEqual({
      sendCountAfterRetry: 6,
      failedReasonAfterRetry: CONNECTION_RESET_MESSAGE,
    });
  }, 60_000);

  it('bounds resends after an unrecognised action status answer and waits for manual retry', async () => {
    const { submitSends, actionStatusRequests } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnEverySend,
      actionStatusAnswer: () =>
        Promise.resolve(jsonResponse(200, { ok: true, state: 'unrecognised' })),
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(2 * MINUTE_MS, SECOND_MS);

    const sendCountAtFailure = submitSends.length;
    expect({
      sendCountAtFailure,
      actionStatusRequestCount: actionStatusRequests.length,
      failedIds: queue().consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      sendCountAtFailure: 3,
      actionStatusRequestCount: 3,
      failedIds: [ACTION_ID],
    });

    await advanceByMs(2 * MINUTE_MS, SECOND_MS);
    expect(submitSends).toHaveLength(sendCountAtFailure);

    act(() => {
      queue().retryFailedSubmit(ACTION_ID);
    });
    await settle();
    expect(submitSends.length).toBeGreaterThan(sendCountAtFailure);
  }, 60_000);

  it('bounds timeout resends after an HTTP error status answer for an action without an actionId in its request body', async () => {
    const submitBodies: Array<{ actionId: unknown }> = [];
    const { actionStatusRequests } = installFetch({
      probeAnswers: true,
      submitAnswer: (_sendNumber, signal) => {
        submitBodies.push({ actionId: undefined });
        return new Promise<unknown>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () =>
              reject(
                new DOMException(
                  'The operation was aborted.',
                  'AbortError',
                ),
              ),
            { once: true },
          );
        });
      },
      actionStatusAnswer: () =>
        Promise.resolve(jsonResponse(503, { error: 'temporarily unavailable' })),
    });
    const { queue } = mountQueue();
    const queuedAction = {
      ...triageSubmit,
      requestBody: { ...triageSubmit.requestBody, actionId: undefined },
    };
    setPersistedConsoleActionsForStory([queuedAction]);
    await settle();
    await advanceByMs(2 * MINUTE_MS, SECOND_MS);

    expect({
      submitCount: submitBodies.length,
      requestBodyActionIds: submitBodies.map((body) => body.actionId),
      actionStatusRequestCount: actionStatusRequests.length,
      failedIds: queue().consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      submitCount: 3,
      requestBodyActionIds: [undefined, undefined, undefined],
      actionStatusRequestCount: 3,
      failedIds: [ACTION_ID],
    });

    await advanceByMs(2 * MINUTE_MS, SECOND_MS);
    expect(submitBodies).toHaveLength(3);
  }, 60_000);

  it('does not resend a cancelled submit after its pending action status request resolves', async () => {
    let resolveActionStatus: ((response: unknown) => void) | undefined;
    const { submitSends, actionStatusRequests } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnFirstSendThenDeliver,
      actionStatusAnswer: () =>
        new Promise<unknown>((resolve) => {
          resolveActionStatus = resolve;
        }),
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS * 2, 100);

    expect(actionStatusRequests).toEqual([ACTION_ID]);
    expect(submitSends).toHaveLength(1);

    act(() => {
      queue().undo(queue().pending[0]?.id ?? '');
    });
    await settle();
    resolveActionStatus?.(jsonResponse(200, { ok: true, state: 'unknown' }));
    await settle();
    await advanceByMs(MINUTE_MS, SECOND_MS);

    expect({
      submitActionIds: submitSends.map((send) => send.actionId),
      queuedIds: queue().consoleQueuedSubmits.map((submit) => submit.id),
      failedIds: queue().consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      submitActionIds: [ACTION_ID],
      queuedIds: [],
      failedIds: [],
    });
  });
});

type Trigger = {
  name: string;
  seedPersistedBeforeMount: boolean;
  deliversSubmit: boolean;
  start: (
    queue: () => ConsoleActionQueue,
    prefetchNetworkFailure: () => void,
  ) => Promise<void>;
};

const triggers: Trigger[] = [
  {
    name: 'a submit',
    seedPersistedBeforeMount: false,
    deliversSubmit: true,
    start: async (queue) => {
      enqueueTriageSubmit(queue);
      await settle();
      await advanceByMs(ACTION_TOAST_DELAY_MS * 2, 100);
    },
  },
  {
    name: 'a queue flush',
    seedPersistedBeforeMount: true,
    deliversSubmit: true,
    start: async () => {
      await settle();
    },
  },
  {
    name: 'an item-detail prefetch',
    seedPersistedBeforeMount: false,
    deliversSubmit: false,
    start: async (_queue, prefetchNetworkFailure) => {
      act(() => {
        prefetchNetworkFailure();
      });
      await settle();
    },
  },
];

const mountQueue = (): {
  queue: () => ConsoleActionQueue;
  onlineHistory: boolean[];
  prefetchNetworkFailure: () => void;
  unmount: () => void;
} => {
  const onlineHistory: boolean[] = [];
  const { result, unmount } = renderHook(() => {
    const queue = useConsoleActionQueue();
    onlineHistory.push(queue.consoleOnline);
    return queue;
  });
  const handlerCalls = (setItemDetailPrefetchNetworkFailureHandler as jest.Mock)
    .mock.calls;
  const prefetchNetworkFailure = (): void => {
    const handler = handlerCalls[handlerCalls.length - 1]?.[0] as
      (() => void) | undefined;
    if (handler === undefined) {
      throw new Error('the item-detail prefetch failure handler is not set');
    }
    handler();
  };
  return {
    queue: () => result.current,
    onlineHistory,
    prefetchNetworkFailure,
    unmount,
  };
};

describe('useConsoleActionQueue when a request fails with a network error but the probe answers', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
    mockRecordClientDiagnostic.mockClear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it.each(triggers)(
    'keeps the console online and delivers the action with the same actionId, for $name',
    async (trigger) => {
      const { submitSends } = installFetch({
        probeAnswers: true,
        submitAnswer: resetOnFirstSendThenDeliver,
      });
      if (trigger.seedPersistedBeforeMount) {
        setPersistedConsoleActionsForStory([triageSubmit]);
      }
      const { queue, onlineHistory, prefetchNetworkFailure } = mountQueue();
      await settle();
      await trigger.start(queue, prefetchNetworkFailure);
      await advanceByMs(DELIVERY_WINDOW_MS, SECOND_MS);

      const expectedSends = trigger.deliversSubmit
        ? [ACTION_ID, ACTION_ID]
        : [];
      expect({
        everOffline: onlineHistory.includes(false),
        consoleOnlineAtEnd: queue().consoleOnline,
        offlineDiagnostics: offlineReasonsRecorded(),
        sendActionIds: submitSends.map((send) => send.actionId),
        queuedAtEnd: queue().consoleQueuedSubmits.map((submit) => submit.id),
        failedAtEnd: queue().consoleFailedSubmits.map((submit) => submit.id),
        storedAtEnd: (await durableSubmitQueueStore.listActions()).map(
          (action: { id: string }) => action.id,
        ),
      }).toEqual({
        everOffline: false,
        consoleOnlineAtEnd: true,
        offlineDiagnostics: [],
        sendActionIds: expectedSends,
        queuedAtEnd: [],
        failedAtEnd: [],
        storedAtEnd: [],
      });
    },
    60_000,
  );
});

describe('useConsoleActionQueue when the request and the connectivity probe both fail with a network error', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
    mockRecordClientDiagnostic.mockClear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it.each(triggers)(
    'marks the console offline with the probe error as the reason, for $name',
    async (trigger) => {
      installFetch({
        probeAnswers: false,
        submitAnswer: resetOnEverySend,
      });
      if (trigger.seedPersistedBeforeMount) {
        setPersistedConsoleActionsForStory([triageSubmit]);
      }
      const { queue, prefetchNetworkFailure } = mountQueue();
      await settle();
      await trigger.start(queue, prefetchNetworkFailure);
      await advanceByMs(PROBE_WINDOW_MS, SECOND_MS);

      const reasons = offlineReasonsRecorded();
      expect({
        consoleOnlineAtEnd: queue().consoleOnline,
        offlineRecorded: reasons.length > 0,
        reasons,
      }).toEqual({
        consoleOnlineAtEnd: false,
        offlineRecorded: true,
        reasons: expect.arrayContaining([PROBE_ERROR_MESSAGE]),
      });
      expect(reasons).not.toContain(PROBE_FAILED_LITERAL);
    },
    60_000,
  );
});

describe('useConsoleActionQueue when a submit keeps failing with a network error while the probe answers', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
    mockRecordClientDiagnostic.mockClear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it('sends the submit at most 3 times in the first 60 seconds after the first failure, then shows a failed entry', async () => {
    const { submitSends } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnEverySend,
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS * 2, 100);

    const firstFailureAt = submitSends[0]?.sentAt;
    if (firstFailureAt === undefined) {
      throw new Error('the submit was never sent');
    }
    await advanceByMs(MINUTE_MS, SECOND_MS);

    const sendsInFirstMinute = submitSends.filter(
      (send) => send.sentAt - firstFailureAt <= MINUTE_MS,
    ).length;
    expect({
      withinBound: sendsInFirstMinute <= FIRST_MINUTE_MAX_SENDS,
      failedAtEnd: queue().consoleFailedSubmits.map((submit) => ({
        id: submit.id,
        reason: submit.failedReason,
      })),
    }).toEqual({
      withinBound: true,
      failedAtEnd: [{ id: ACTION_ID, reason: CONNECTION_RESET_MESSAGE }],
    });
  }, 60_000);

  it('uses exactly three reachable timeout sends, then waits for a manual retry across reachability changes and reload', async () => {
    const { submitSends, actionStatusRequests } = installFetch({
      probeAnswers: true,
      submitAnswer: (_sendNumber, signal) =>
        new Promise<unknown>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () =>
              reject(
                new DOMException('The operation was aborted.', 'AbortError'),
              ),
            { once: true },
          );
        }),
    });
    setPersistedConsoleActionsForStory([triageSubmit]);
    const firstMount = mountQueue();
    await settle();
    await advanceByMs(2 * MINUTE_MS, SECOND_MS);

    expect({
      sendCount: submitSends.length,
      actionStatusRequestCount: actionStatusRequests.length,
      failedReason: firstMount.queue().consoleFailedSubmits[0]?.failedReason,
      queuedAtEnd: firstMount
        .queue()
        .consoleQueuedSubmits.map((submit) => submit.id),
    }).toEqual({
      sendCount: 3,
      actionStatusRequestCount: 3,
      failedReason: 'Submit request timed out after 15000 ms',
      queuedAtEnd: [],
    });

    act(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    await advanceByMs(MINUTE_MS, SECOND_MS);
    firstMount.unmount();

    const secondMount = mountQueue();
    await settle();
    await advanceByMs(MINUTE_MS, SECOND_MS);

    expect({
      sendCountAfterReload: submitSends.length,
      failedAtEnd: secondMount
        .queue()
        .consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      sendCountAfterReload: 3,
      failedAtEnd: [ACTION_ID],
    });
    secondMount.unmount();
  }, 60_000);
});
