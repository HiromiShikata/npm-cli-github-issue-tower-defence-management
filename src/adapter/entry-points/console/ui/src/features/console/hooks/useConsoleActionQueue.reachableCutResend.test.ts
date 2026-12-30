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
const { ACTION_TOAST_DELAY_MS } = require('../logic/actionToast');
const {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} = require('./consoleActionDelivery');
const { useConsoleActionQueue } = require('./useConsoleActionQueue');
const { CONSOLE_CONNECTIVITY_PROBE_PATH } = require('./useConsoleConnectivity');

const TRIAGE_PATH = '/api/issuebody';
const ACTION_ID = 'network-error-triage';
const CONNECTION_RESET_MESSAGE = 'connection reset';
const PROBE_ERROR_MESSAGE = 'Failed to fetch';
const SECOND_MS = 1000;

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
  const actionStatusRequestTimes: number[] = [];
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
      actionStatusRequestTimes.push(Date.now());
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
  return {
    submitSends,
    actionStatusRequests,
    actionStatusRequestTimes,
    requestLog,
  };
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

describe('reachable connection cuts for action-ID paths', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
  });
  afterEach(() => {
    jest.useRealTimers();
    localStorage.clear();
  });

  it('covers the /api/issuebody actionId path with a prompt status check and same-ID resend', async () => {
    const {
      submitSends,
      actionStatusRequests,
      actionStatusRequestTimes,
      requestLog,
    } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnFirstSendThenDeliver,
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS * 2 + 20 * SECOND_MS, 100);

    expect(actionStatusRequests).toEqual([ACTION_ID]);
    expect(
      actionStatusRequestTimes[0] - submitSends[0].sentAt,
    ).toBeLessThanOrEqual(SECOND_MS);
    expect(submitSends.map((send) => send.actionId)).toEqual([
      ACTION_ID,
      ACTION_ID,
    ]);
    expect(requestLog).toEqual(['submit', 'actionstatus', 'submit']);
  });

  it('resends the same actionId after a cut following in_progress and an unknown status', async () => {
    const { submitSends, actionStatusRequests } = installFetch({
      probeAnswers: true,
      submitAnswer: resetOnEverySend,
      actionStatusAnswer: (() => {
        let statusNumber = 0;
        return () => {
          statusNumber += 1;
          return Promise.resolve(
            jsonResponse(200, {
              ok: true,
              state: statusNumber === 1 ? 'in_progress' : 'unknown',
            }),
          );
        };
      })(),
    });
    const { queue } = mountQueue();
    await settle();
    enqueueTriageSubmit(queue);
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS * 2 + 120 * SECOND_MS, 100);

    expect(submitSends.map((send) => send.actionId)).toEqual([
      ACTION_ID,
      ACTION_ID,
      ACTION_ID,
    ]);
    expect(actionStatusRequests).toEqual([
      ACTION_ID,
      ACTION_ID,
      ACTION_ID,
      ACTION_ID,
    ]);
    expect(queue().consoleFailedSubmits).toHaveLength(1);
    expect(queue().consoleFailedSubmits[0].failedReason).toBe(
      CONNECTION_RESET_MESSAGE,
    );
    expect(
      queue().consoleFailedSubmits.map((submit) => submit.failedReason),
    ).not.toContain('The server no longer has the accepted action result.');
  });

  it('sends a queued action immediately while the server is reachable', async () => {
    const { submitSends } = installFetch({
      probeAnswers: true,
      submitAnswer: () => Promise.resolve(jsonResponse(200, { ok: true })),
    });
    setPersistedConsoleActionsForStory([{ ...triageSubmit, sentOnce: false }]);
    mountQueue();
    await settle();

    expect(submitSends).toHaveLength(1);
  });
});
