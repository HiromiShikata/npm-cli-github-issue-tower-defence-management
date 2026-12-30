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
const { durableSubmitQueueStore } = require('../lib/durableSubmitQueueStore');
const {
  persistConsoleActionAndWait,
  setPersistedConsoleActionsForStory,
  SUBMIT_REQUEST_TIMEOUT_MS,
  whenPersistedWritesSettled,
} = require('./consoleActionDelivery');
const { useConsoleActionQueue } = require('./useConsoleActionQueue');
const { CONSOLE_CONNECTIVITY_PROBE_PATH } = require('./useConsoleConnectivity');

const TRIAGE_PATH = '/api/triage';
const ACTION_ID = 'unreadable-triage';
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

const jsonResponse = (body: unknown) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(body),
});

const unreadableResponse = () => ({
  ok: true,
  status: 200,
  text: async () => Promise.reject(new TypeError('connection reset')),
});

const hangingResponse = (signal?: AbortSignal) => ({
  ok: true,
  status: 200,
  text: () =>
    new Promise<string>((_resolve, reject) => {
      signal?.addEventListener(
        'abort',
        () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        { once: true },
      );
    }),
});

const installFetch = (
  allResponsesUnreadable = false,
  firstResponseHangs = false,
) => {
  const submitSends: string[] = [];
  const actionStatusRequests: string[] = [];
  const requestLog: string[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
      requestLog.push('probe');
      return Promise.resolve(jsonResponse({}));
    }
    if (url === '/api/actionstatus') {
      requestLog.push('actionstatus');
      const body = JSON.parse(String(init?.body)) as { actionId: string };
      actionStatusRequests.push(body.actionId);
      return Promise.resolve(jsonResponse({ ok: true, state: 'unknown' }));
    }
    if (url === TRIAGE_PATH) {
      requestLog.push('submit');
      const body = JSON.parse(String(init?.body)) as { actionId: string };
      submitSends.push(body.actionId);
      return firstResponseHangs && submitSends.length === 1
        ? Promise.resolve(hangingResponse(init?.signal ?? undefined))
        : submitSends.length === 1 || allResponsesUnreadable
          ? Promise.resolve(unreadableResponse())
          : Promise.resolve({
              ok: true,
              status: 200,
              text: () => new Promise<string>(() => {}),
            });
    }
    return Promise.reject(new Error(`unexpected request to ${url}`));
  }) as unknown as typeof fetch;
  return { submitSends, actionStatusRequests, requestLog };
};

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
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

const mountQueue = (): { queue: () => ConsoleActionQueue } => {
  const { result } = renderHook(() => useConsoleActionQueue());
  return { queue: () => result.current };
};

describe('useConsoleActionQueue unreadable submit responses', () => {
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

  it('checks an unreadable HTTP 200 response and resends an unknown action while the replacement is pending', async () => {
    const { submitSends, actionStatusRequests } = installFetch();
    await persistConsoleActionAndWait(triageSubmit);
    const { queue } = mountQueue();
    await settle();
    await advanceByMs(SECOND_MS, 100);

    expect({
      actionStatusRequests,
      submitSends,
      queuedAtEnd: queue().consoleQueuedSubmits.map((submit) => submit.id),
      failedAtEnd: queue().consoleFailedSubmits.map((submit) => submit.id),
      storedAtEnd: (await durableSubmitQueueStore.listActions()).map(
        (action: { id: string }) => action.id,
      ),
    }).toEqual({
      actionStatusRequests: [ACTION_ID],
      submitSends: [ACTION_ID, ACTION_ID],
      queuedAtEnd: [ACTION_ID],
      failedAtEnd: [],
      storedAtEnd: [ACTION_ID],
    });
  });

  it('stops retrying unreadable responses for a stored action without a send counter', async () => {
    const { submitSends, actionStatusRequests } = installFetch(true);
    await persistConsoleActionAndWait({
      ...triageSubmit,
      requestBody: { ...triageSubmit.requestBody, actionId: undefined },
    });
    const { queue } = mountQueue();
    await settle();
    await advanceByMs(SECOND_MS, 100);

    expect(submitSends).toEqual([ACTION_ID, ACTION_ID, ACTION_ID]);
    expect(actionStatusRequests).toEqual([ACTION_ID, ACTION_ID, ACTION_ID]);
    expect(queue().consoleQueuedSubmits).toEqual([]);
    expect(queue().consoleFailedSubmits.map((submit) => submit.id)).toEqual([
      ACTION_ID,
    ]);
  });

  it('checks action status before resending when a 2xx response body hangs until timeout', async () => {
    const { submitSends, actionStatusRequests, requestLog } = installFetch(
      false,
      true,
    );
    await persistConsoleActionAndWait(triageSubmit);
    const { queue } = mountQueue();
    await settle();
    await advanceByMs(SUBMIT_REQUEST_TIMEOUT_MS + SECOND_MS, 100);

    expect({
      requestLog: requestLog.filter((entry) => entry !== 'probe'),
      actionStatusRequests,
      submitSends,
      queuedAtEnd: queue().consoleQueuedSubmits.map((submit) => submit.id),
      failedAtEnd: queue().consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      requestLog: ['submit', 'actionstatus', 'submit'],
      actionStatusRequests: [ACTION_ID],
      submitSends: [ACTION_ID, ACTION_ID],
      queuedAtEnd: [ACTION_ID],
      failedAtEnd: [],
    });
  });
});
