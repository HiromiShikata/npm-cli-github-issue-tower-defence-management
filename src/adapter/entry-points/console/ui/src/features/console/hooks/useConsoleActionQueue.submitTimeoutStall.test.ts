import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import {
  loadPersistedConsoleActions,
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
const LATER_ACTION_ID = 'later-triage';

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

const laterTriageAction: ConsoleOfflineQueuedAction = {
  ...slowTriageAction,
  id: LATER_ACTION_ID,
  actionId: LATER_ACTION_ID,
  message: 'Closed issue 867',
  enqueuedAt: 2,
  itemUrl: 'https://github.com/o/r/issues/867',
  projectItemId: 'PVTI_3',
  itemNumber: 867,
  requestBody: {
    pjcode: 'acme',
    action: 'close',
    issueUrl: 'https://github.com/o/r/issues/867',
    projectItemId: 'PVTI_3',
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

const installStalledHeadFetch = (options: { consoleReachable: boolean }) => {
  const submitActionIds: unknown[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
      return options.consoleReachable
        ? Promise.resolve(jsonResponse(200, {}))
        : Promise.reject(new TypeError('Failed to fetch'));
    }
    if (url === '/api/actionstatus') {
      return Promise.resolve(jsonResponse(200, { ok: true, state: 'unknown' }));
    }
    if (url === TRIAGE_PATH) {
      const { actionId } = JSON.parse(String(init?.body)) as {
        actionId: unknown;
      };
      submitActionIds.push(actionId);
      if (actionId === ACTION_ID) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(
              new DOMException('The operation was aborted.', 'AbortError'),
            );
          });
        });
      }
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    return Promise.reject(new Error(`unexpected request to ${url}`));
  }) as unknown as typeof fetch;
  return { submitActionIds };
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

describe('useConsoleActionQueue when the head submit times out on every send', () => {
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

  it('keeps the head submit pending and does not send the later submit, when the connectivity probe gets no response', async () => {
    const { submitActionIds } = installStalledHeadFetch({
      consoleReachable: false,
    });
    setPersistedConsoleActionsForStory([slowTriageAction, laterTriageAction]);
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    for (let step = 0; step < 3; step += 1) {
      await advanceByMs(SUBMIT_REQUEST_TIMEOUT_MS);
    }

    expect({
      consoleOnline: result.current.consoleOnline,
      submitActionIds,
      storedIds: loadPersistedConsoleActions().map((action) => action.id),
      failedIds: result.current.consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      consoleOnline: false,
      submitActionIds: [ACTION_ID],
      storedIds: [ACTION_ID, LATER_ACTION_ID],
      failedIds: [],
    });
  });

  it('stops re-sending the head submit after a bounded number of timeouts, keeps it as a retryable failure, and delivers the later submit, when the connectivity probe gets an HTTP response', async () => {
    const { submitActionIds } = installStalledHeadFetch({
      consoleReachable: true,
    });
    setPersistedConsoleActionsForStory([slowTriageAction, laterTriageAction]);
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    for (let step = 0; step < 3; step += 1) {
      await advanceByMs(SUBMIT_REQUEST_TIMEOUT_MS);
    }

    const headSends = submitActionIds.filter((id) => id === ACTION_ID).length;
    const storedHead = loadPersistedConsoleActions().find(
      (action) => action.id === ACTION_ID,
    );
    expect({
      consoleOnline: result.current.consoleOnline,
      headSendsBounded: headSends >= 1 && headSends <= 3,
      laterSends: submitActionIds.filter((id) => id === LATER_ACTION_ID).length,
      storedIds: (await durableSubmitQueueStore.listActions()).map(
        (action) => action.id,
      ),
      headFailed: typeof storedHead?.failedReason === 'string',
      headDefinitiveRefusal: storedHead?.definitiveRefusal,
      failedIds: result.current.consoleFailedSubmits.map((submit) => submit.id),
      queuedIds: result.current.consoleQueuedSubmits.map((submit) => submit.id),
    }).toEqual({
      consoleOnline: true,
      headSendsBounded: true,
      laterSends: 1,
      storedIds: [ACTION_ID],
      headFailed: true,
      headDefinitiveRefusal: undefined,
      failedIds: [ACTION_ID],
      queuedIds: [],
    });
  });
});
