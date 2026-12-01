// The modules are loaded after the registry is reset and the diagnostics mock is
// registered. The shared jest setup already loads consoleActionDelivery, which loads
// the real clientDiagnostics module; a static import would keep that real module in
// the hook, so the recorded connectivity_changed events would never reach the mock.
import { setImmediate as realSetImmediate } from 'node:timers';
import type {
  ConsoleActionQueue,
  ConsoleOfflineQueuedAction,
} from './useConsoleActionQueue';

// Acceptance criteria encoded here (derived from the bug report, not from the code):
// 1. A console request that fails with a network error (fetch TypeError) while the
//    connectivity probe gets an HTTP response does not mark the console offline; the
//    action stays pending and is delivered later with the same actionId.
// 2. When the probe also fails with a network error, the console is marked offline and
//    the connectivity_changed reason names the probe's actual error, never the literal
//    'probe failed' while no probe ran.
// 3. A submit that keeps failing with a network error while the probe answers is not
//    re-sent in a tight loop: at most 3 sends within 60 s of fake time after the first
//    failure, and it is never moved to failed for that reason.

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

// Installs the network stub. The connectivity probe answers HTTP 200 or fails with a
// network TypeError. Each submit send is answered by submitAnswer(sendNumber).
const installFetch = (options: {
  probeAnswers: boolean;
  submitAnswer: (sendNumber: number) => Promise<unknown>;
}) => {
  const submitSends: SubmitSend[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
      return options.probeAnswers
        ? Promise.resolve(jsonResponse(200, {}))
        : Promise.reject(new TypeError(PROBE_ERROR_MESSAGE));
    }
    if (url === TRIAGE_PATH) {
      const body = JSON.parse(String(init?.body)) as { actionId: unknown };
      submitSends.push({ actionId: body.actionId, sentAt: Date.now() });
      return options.submitAnswer(submitSends.length);
    }
    return Promise.reject(new Error(`unexpected request to ${url}`));
  }) as unknown as typeof fetch;
  return { submitSends };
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
    .map(
      ([event]: [{ type: string; to?: string; reason?: unknown }]) => event,
    )
    .filter(
      (event: { type: string; to?: string }) =>
        event.type === 'connectivity_changed' && event.to === 'offline',
    )
    .map((event: { reason?: unknown }) => event.reason);

// Enqueues the triage submit the way the console does: its own commit sends the
// request, and the offline payload is persisted with the same actionId.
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

type Trigger = {
  name: string;
  // Persisted submits held before the hook mounts, so the mount-time flush sends them.
  seedPersistedBeforeMount: boolean;
  // Whether this trigger starts a submit that must be delivered with its actionId.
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
} => {
  const onlineHistory: boolean[] = [];
  const { result } = renderHook(() => {
    const queue = useConsoleActionQueue();
    onlineHistory.push(queue.consoleOnline);
    return queue;
  });
  const handlerCalls = (
    setItemDetailPrefetchNetworkFailureHandler as jest.Mock
  ).mock.calls;
  const prefetchNetworkFailure = (): void => {
    const handler = handlerCalls[handlerCalls.length - 1]?.[0] as
      | (() => void)
      | undefined;
    if (handler === undefined) {
      throw new Error('the item-detail prefetch failure handler is not set');
    }
    handler();
  };
  return { queue: () => result.current, onlineHistory, prefetchNetworkFailure };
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

  it('sends the submit at most 3 times in the first 60 seconds after the first failure, and never moves it to failed', async () => {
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
      failedAtEnd: queue().consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      withinBound: true,
      failedAtEnd: [],
    });
  }, 60_000);
});
