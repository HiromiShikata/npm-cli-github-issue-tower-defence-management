import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  type ConsoleActionQueue,
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';
import {
  CONSOLE_CONNECTIVITY_PROBE_PATH,
  useConsoleConnectivity,
} from './useConsoleConnectivity';

const OPERATION_PATH = '/api/triage';
const START_TIME = Date.UTC(2026, 11, 29, 12, 0, 0);
const PRESSED_AT = '2026-12-29T12:00:00.000Z';
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const MAX_UNSENT_RECHECK_MS = 30 * SECOND_MS;

jest.mock('../lib/clientDiagnostics', () => ({
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
  recordClientDiagnostic: jest.fn(),
}));

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));

jest.mock('../lib/consoleReloadGate', () => ({
  consoleReloadGate: {
    beginBusy: (): (() => void) => () => undefined,
    setUnsentInput: (): void => undefined,
    requestReload: (): void => undefined,
  },
}));

type RequestRecord = {
  actionId: unknown;
  body: Record<string, unknown>;
  at: number;
};

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => '{}',
  }) as Response;

const installFetch = (reachable: () => boolean) => {
  const probes: number[] = [];
  const submits: RequestRecord[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CONSOLE_CONNECTIVITY_PROBE_PATH) {
      probes.push(Date.now());
      return reachable()
        ? Promise.resolve(response())
        : Promise.reject(new TypeError('Failed to fetch'));
    }
    if (url === OPERATION_PATH) {
      if (!reachable()) {
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      submits.push({ actionId: body.actionId, body, at: Date.now() });
      return Promise.resolve(response());
    }
    return Promise.reject(new Error(`unexpected request to ${url}`));
  }) as unknown as typeof fetch;
  return { probes, submits };
};

const makePayload = (
  actionId: string,
  title: string,
): ConsoleOfflineQueuedAction => ({
  id: actionId,
  actionId,
  message: title,
  color: 'green',
  enqueuedAt: Date.now(),
  itemUrl: 'https://github.com/example/repository/items/example',
  projectItemId: 'project-item-1',
  itemNumber: 1,
  itemTitle: title,
  repo: 'example/repository',
  nameWithOwner: 'example/repository',
  isPr: false,
  apiPath: OPERATION_PATH,
  requestBody: {
    pjcode: 'example',
    action: 'close',
    issueUrl: 'https://github.com/example/repository/items/example',
    projectItemId: 'project-item-1',
    actionId,
    title,
    acceptsInProgress: true,
  },
});

const makeAction = (
  payload: ConsoleOfflineQueuedAction,
  commit: () => Promise<void>,
) => ({
  message: payload.message,
  color: payload.color,
  commit,
  advance: jest.fn(),
  offline: [payload],
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await whenPersistedWritesSettled();
      await new Promise<void>((resolve) => realSetImmediate(resolve));
    }
  });
};

const passUndoWindow = async (): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + SECOND_MS);
  });
  await settle();
};

const advanceInSteps = async (
  durationMs: number,
  stepMs: number = MAX_UNSENT_RECHECK_MS,
): Promise<void> => {
  for (let elapsedMs = 0; elapsedMs < durationMs; elapsedMs += stepMs) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(
        Math.min(stepMs, durationMs - elapsedMs),
      );
    });
    await settle();
  }
};

const enqueue = (
  queue: ConsoleActionQueue,
  payload: ConsoleOfflineQueuedAction,
  commit: () => Promise<void>,
): void => {
  act(() => {
    queue.enqueue(makeAction(payload, commit));
  });
};

describe('useConsoleActionQueue unsent-operation connectivity', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START_TIME);
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
  });

  afterEach(() => {
    jest.useRealTimers();
    localStorage.clear();
  });

  it('re-checks at most 30 seconds apart throughout a long outage with unsent operations', async () => {
    const probes: number[] = [];
    const probeOnline = jest.fn(() => {
      probes.push(Date.now());
      return Promise.reject(new Error('console server unreachable'));
    });
    const { result } = renderHook(() =>
      useConsoleConnectivity({
        probeOnline,
        onOnline: jest.fn(),
        hasUnsentActions: () => true,
      } as Parameters<typeof useConsoleConnectivity>[0]),
    );

    act(() => {
      result.current.reportOffline();
    });
    await advanceInSteps(2 * MAX_UNSENT_RECHECK_MS);

    expect(probes.length).toBeGreaterThan(1);
    expect(
      probes
        .slice(1)
        .every((at, index) => at - probes[index] <= MAX_UNSENT_RECHECK_MS),
    ).toBe(true);
  });

  it('re-checks within 30 seconds after an operation is pressed during a long backoff', async () => {
    const { probes } = installFetch(() => false);
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    act(() => {
      result.current.reportNetworkUnavailable();
    });
    await settle();
    await advanceInSteps(MINUTE_MS + 1);
    const probeCountBeforePress = probes.length;
    const pressedAt = Date.now();
    const payload = makePayload(
      'pressed-during-backoff',
      'Pressed during backoff',
    );
    enqueue(result.current, payload, async () => {
      await fetch(OPERATION_PATH, {
        body: JSON.stringify(payload.requestBody),
      });
    });
    await passUndoWindow();
    await advanceInSteps(2 * MAX_UNSENT_RECHECK_MS);

    const probesAfterPress = probes.filter((at) => at >= pressedAt);
    expect(probesAfterPress.length).toBeGreaterThan(probeCountBeforePress);
    expect(probesAfterPress[0] - pressedAt).toBeLessThanOrEqual(
      MAX_UNSENT_RECHECK_MS,
    );
    expect(
      probesAfterPress
        .slice(1)
        .every(
          (at, index) => at - probesAfterPress[index] <= MAX_UNSENT_RECHECK_MS,
        ),
    ).toBe(true);
  });

  it('replays unsent operations in press order after reconnecting without a reload', async () => {
    let reachable = false;
    const { submits } = installFetch(() => reachable);
    const first = makePayload('first-after-outage', 'First after outage');
    const second = makePayload('second-after-outage', 'Second after outage');
    const firstCommit = async (): Promise<void> => {
      const responseValue = await fetch(OPERATION_PATH, {
        body: JSON.stringify(first.requestBody),
      });
      if (!responseValue.ok) throw new Error('submit failed');
    };
    const secondCommit = async (): Promise<void> => {
      const responseValue = await fetch(OPERATION_PATH, {
        body: JSON.stringify(second.requestBody),
      });
      if (!responseValue.ok) throw new Error('submit failed');
    };
    const mount = renderHook(() => useConsoleActionQueue());

    act(() => {
      mount.result.current.reportNetworkUnavailable();
    });
    await settle();

    enqueue(mount.result.current, first, firstCommit);
    enqueue(mount.result.current, second, secondCommit);
    await passUndoWindow();
    expect(await durableSubmitQueueStore.listActions()).toHaveLength(2);
    await advanceInSteps(2 * MAX_UNSENT_RECHECK_MS);

    reachable = true;
    await advanceInSteps(MAX_UNSENT_RECHECK_MS);

    expect(submits.map(({ actionId }) => actionId)).toEqual([
      first.actionId,
      second.actionId,
    ]);
    expect(submits).toHaveLength(2);
    expect(submits.map(({ body }) => body)).toEqual([
      { ...first.requestBody, pressedAt: PRESSED_AT },
      { ...second.requestBody, pressedAt: PRESSED_AT },
    ]);
    expect(mount.result.current.consoleQueuedSubmits).toEqual([]);
    expect(mount.result.current.consoleFailedSubmits).toEqual([]);
    expect(await durableSubmitQueueStore.listActions()).toEqual([]);
    mount.unmount();
  });

  it('keeps the press time a payload already carries when the clock has moved on by the time it is enqueued', async () => {
    let reachable = false;
    const { submits } = installFetch(() => reachable);
    const carriedPressedAt = '2026-12-29T11:59:30.000Z';
    const payload = makePayload(
      'pressed-before-enqueue',
      'Pressed before enqueue',
    );
    const pressedPayload: ConsoleOfflineQueuedAction = {
      ...payload,
      requestBody: { ...payload.requestBody, pressedAt: carriedPressedAt },
    };
    const mount = renderHook(() => useConsoleActionQueue());

    act(() => {
      mount.result.current.reportNetworkUnavailable();
    });
    await settle();
    const commit = async (): Promise<void> => {
      const responseValue = await fetch(OPERATION_PATH, {
        body: JSON.stringify(pressedPayload.requestBody),
      });
      if (!responseValue.ok) throw new Error('submit failed');
    };
    enqueue(mount.result.current, pressedPayload, commit);
    await passUndoWindow();
    expect(await durableSubmitQueueStore.listActions()).toHaveLength(1);

    reachable = true;
    await advanceInSteps(MAX_UNSENT_RECHECK_MS);

    expect(submits.map(({ body }) => body)).toEqual([
      { ...pressedPayload.requestBody, pressedAt: carriedPressedAt },
    ]);
    mount.unmount();
  });

  it('replays persisted operations after a reload while offline and later reconnecting', async () => {
    let reachable = false;
    const { submits } = installFetch(() => reachable);
    const first = makePayload('first-after-reload', 'First after reload');
    const second = makePayload('second-after-reload', 'Second after reload');
    const commit =
      (payload: ConsoleOfflineQueuedAction) => async (): Promise<void> => {
        const responseValue = await fetch(OPERATION_PATH, {
          body: JSON.stringify(payload.requestBody),
        });
        if (!responseValue.ok) throw new Error('submit failed');
      };
    const firstMount = renderHook(() => useConsoleActionQueue());

    act(() => {
      firstMount.result.current.reportNetworkUnavailable();
    });
    await settle();
    enqueue(firstMount.result.current, first, commit(first));
    enqueue(firstMount.result.current, second, commit(second));
    await passUndoWindow();
    expect(await durableSubmitQueueStore.listActions()).toHaveLength(2);
    await advanceInSteps(10 * MINUTE_MS);
    firstMount.unmount();

    const offlineReload = renderHook(() => useConsoleActionQueue());
    await settle();
    expect(offlineReload.result.current.consoleQueuedSubmits).toHaveLength(2);
    offlineReload.unmount();

    reachable = true;
    const onlineReload = renderHook(() => useConsoleActionQueue());
    await advanceInSteps(MAX_UNSENT_RECHECK_MS);

    expect(submits.map(({ actionId }) => actionId)).toEqual([
      first.actionId,
      second.actionId,
    ]);
    expect(submits).toHaveLength(2);
    expect(submits.map(({ body }) => body)).toEqual([
      { ...first.requestBody, pressedAt: PRESSED_AT },
      { ...second.requestBody, pressedAt: PRESSED_AT },
    ]);
    expect(onlineReload.result.current.consoleQueuedSubmits).toEqual([]);
    expect(onlineReload.result.current.consoleFailedSubmits).toEqual([]);
    expect(await durableSubmitQueueStore.listActions()).toEqual([]);
    onlineReload.unmount();
  });
});
