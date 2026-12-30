import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import {
  SUBMIT_REQUEST_TIMEOUT_MS,
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';
import { CONSOLE_CONNECTIVITY_PROBE_PATH } from './useConsoleConnectivity';

const TRIAGE_PATH = '/api/triage';
const ACTION_ID = 'slow-triage';
const TWO_MINUTES_MS = 2 * 60 * 1000;

const slowTriageAction: ConsoleOfflineQueuedAction = {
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
  },
};

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});

jest.mock('../lib/clientDiagnostics', () => ({
  ...jest.requireActual('../lib/clientDiagnostics'),
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
}));

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));

// The first submit never receives a response and is aborted by the client's
// timeout. Every later submit is answered with HTTP 200. The connectivity
// probe either answers HTTP 200 (server reachable) or fails at the network
// layer (server unreachable), depending on the scenario.
const installSlowSubmitFetch = (options: { consoleReachable: boolean }) => {
  const submitBodies: Array<{ actionId: unknown }> = [];
  const submitAttemptActionIds: unknown[] = [];
  const openSubmitCounts = new Map<string, number>();
  const executionCountByActionId = new Map<string, number>();
  const probeUrls: string[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
      probeUrls.push(url);
      return options.consoleReachable
        ? Promise.resolve(jsonResponse(200, {}))
        : Promise.reject(new TypeError('Failed to fetch'));
    }
    if (url === TRIAGE_PATH) {
      const requestBody = JSON.parse(String(init?.body)) as {
        actionId: string;
      };
      submitBodies.push(requestBody);
      const isHedge = (openSubmitCounts.get(requestBody.actionId) ?? 0) > 0;
      if (!isHedge) {
        submitAttemptActionIds.push(requestBody.actionId);
      }
      openSubmitCounts.set(
        requestBody.actionId,
        (openSubmitCounts.get(requestBody.actionId) ?? 0) + 1,
      );
      const trackSettlement = <T>(promise: Promise<T>): Promise<T> =>
        promise.finally(() => {
          const openCount = openSubmitCounts.get(requestBody.actionId) ?? 0;
          if (openCount <= 1) {
            openSubmitCounts.delete(requestBody.actionId);
          } else {
            openSubmitCounts.set(requestBody.actionId, openCount - 1);
          }
        });
      if (submitBodies.length === 1) {
        return trackSettlement(
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(
                new DOMException('The operation was aborted.', 'AbortError'),
              );
            });
          }),
        );
      }
      if (!executionCountByActionId.has(requestBody.actionId)) {
        executionCountByActionId.set(requestBody.actionId, 1);
      }
      return trackSettlement(Promise.resolve(jsonResponse(200, { ok: true })));
    }
    return Promise.reject(new Error(`unexpected request to ${url}`));
  }) as unknown as typeof fetch;
  return {
    executionCountByActionId,
    probeUrls,
    submitAttemptActionIds,
    submitBodies,
  };
};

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

const advanceByMs = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
};

describe('useConsoleActionQueue when a submit times out on the client', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it('keeps the console online, keeps the submit pending, re-sends it with the same actionId, and removes it once the re-send is answered, when the connectivity probe gets an HTTP response', async () => {
    const { executionCountByActionId, probeUrls } = installSlowSubmitFetch({
      consoleReachable: true,
    });
    setPersistedConsoleActionsForStory([slowTriageAction]);
    const onlineHistory: boolean[] = [];
    const { result } = renderHook(() => {
      const queue = useConsoleActionQueue();
      onlineHistory.push(queue.consoleOnline);
      return queue;
    });
    await settle();

    await advanceByMs(SUBMIT_REQUEST_TIMEOUT_MS);
    const failedRightAfterTimeout = result.current.consoleFailedSubmits.length;
    await advanceByMs(TWO_MINUTES_MS);

    expect({
      everMarkedOffline: onlineHistory.includes(false),
      consoleOnlineAtEnd: result.current.consoleOnline,
      failedRightAfterTimeout,
      connectivityProbed: probeUrls.length > 0,
      executionsByActionId: [...executionCountByActionId.entries()],
      queuedAfterAnswer: result.current.consoleQueuedSubmits.map(
        (submit) => submit.id,
      ),
      failedAfterAnswer: result.current.consoleFailedSubmits.map(
        (submit) => submit.id,
      ),
      storedAfterAnswer: (await durableSubmitQueueStore.listActions()).map(
        (action) => action.id,
      ),
      errors: result.current.error.length,
    }).toEqual({
      everMarkedOffline: false,
      consoleOnlineAtEnd: true,
      failedRightAfterTimeout: 0,
      connectivityProbed: true,
      executionsByActionId: [[ACTION_ID, 1]],
      queuedAfterAnswer: [],
      failedAfterAnswer: [],
      storedAfterAnswer: [],
      errors: 0,
    });
  });

  it('marks the console offline and holds the timed-out submit without re-sending it, when the connectivity probe gets no response', async () => {
    const { submitAttemptActionIds, probeUrls } = installSlowSubmitFetch({
      consoleReachable: false,
    });
    setPersistedConsoleActionsForStory([slowTriageAction]);
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    await advanceByMs(SUBMIT_REQUEST_TIMEOUT_MS);
    await advanceByMs(TWO_MINUTES_MS);

    expect({
      consoleOnline: result.current.consoleOnline,
      connectivityProbed: probeUrls.length > 0,
      submitCount: submitAttemptActionIds.length,
      queuedIds: result.current.consoleQueuedSubmits.map((submit) => submit.id),
      failedIds: result.current.consoleFailedSubmits.map((submit) => submit.id),
      errors: result.current.error.length,
    }).toEqual({
      consoleOnline: false,
      connectivityProbed: true,
      submitCount: 1,
      queuedIds: [ACTION_ID],
      failedIds: [],
      errors: 0,
    });
  });
});
