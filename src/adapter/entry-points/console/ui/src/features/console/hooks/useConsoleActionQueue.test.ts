import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { flushClientDiagnostics } from '../lib/clientDiagnostics';
import {
  ConsoleOperationRejectedError,
  CREATE_ISSUE_OPERATION_PATH,
  postConsoleOperation,
} from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import {
  flushPersistedConsoleActions,
  persistConsoleActionAndWait,
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  ConsoleActionPartiallySentError,
  type ConsoleOfflineQueuedAction,
  consoleActionStepsRun,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

const COMMENT_EXPANDED_PREFIX = 'console-comment-expanded:';

const seedCommentExpandedState = (): void => {
  localStorage.setItem(
    `${COMMENT_EXPANDED_PREFIX}https://github.com/owner/repo/issues/1`,
    JSON.stringify(['key-a']),
  );
};

const offlinePayload = {
  itemUrl: 'https://github.com/o/r/pull/851',
  projectItemId: 'PVTI_1',
  itemNumber: 851,
  itemTitle: null,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  isPr: true,
  apiPath: '/api/review',
  requestBody: {
    pjcode: 'acme',
    action: 'approve',
    prUrl: 'https://github.com/o/r/pull/851',
    projectItemId: 'PVTI_1',
  },
};

const heldItemFields = {
  itemUrl: 'https://github.com/o/r/issues/866',
  projectItemId: 'PVTI_2',
  itemNumber: 866,
  itemTitle: null,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  isPr: false,
};

const commentOfflinePayload = {
  ...heldItemFields,
  apiPath: '/api/comment',
  requestBody: {
    pjcode: 'acme',
    url: 'https://github.com/o/r/issues/866',
    body: 'Checked during the flight.',
  },
};

const closeOfflinePayload = {
  ...heldItemFields,
  apiPath: '/api/triage',
  requestBody: {
    pjcode: 'acme',
    action: 'close',
    issueUrl: 'https://github.com/o/r/issues/866',
    projectItemId: 'PVTI_2',
  },
};

const readStoredOfflineQueue = async (): Promise<Record<string, unknown>[]> => {
  await whenPersistedWritesSettled();
  return (await durableSubmitQueueStore.listActions()).filter(
    (action) => action.failedReason === undefined,
  );
};

const installOperationFetch = (): jest.Mock => {
  const fetchMock = jest.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => ({}),
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const COMMENT_SUCCESS_RESPONSE_BODY = {
  ok: true,
  comment: {
    id: 9001,
    author: 'octocat',
    body: 'Checked during the flight.',
    createdAt: '2026-10-04T12:00:00Z',
  },
};

const installCommentSuccessFetch = (): jest.Mock => {
  const fetchMock = jest.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => COMMENT_SUCCESS_RESPONSE_BODY,
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const makeAction = (
  overrides: Partial<
    Parameters<ReturnType<typeof useConsoleActionQueue>['enqueue']>[0]
  > = {},
) => ({
  message: 'Approved — PR #851',
  color: 'green' as const,
  commit: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  advance: jest.fn(),
  ...overrides,
});

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => {
      realSetImmediate(resolve);
    });
  }
};

const flushMicrotasks = (): Promise<void> =>
  Promise.resolve().then(settlePersistence);

jest.mock('../lib/clientDiagnostics', () => ({
  ...jest.requireActual('../lib/clientDiagnostics'),
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
}));
const mockConnectivityOptions: { onOnline?: () => void } = {};
jest.mock('./useConsoleConnectivity', () => {
  const actual = jest.requireActual('./useConsoleConnectivity');
  return {
    ...actual,
    useConsoleConnectivity: (options: { onOnline?: () => void }) => {
      mockConnectivityOptions.onOnline = options.onOnline;
      return actual.useConsoleConnectivity(options);
    },
  };
});
jest.mock('../lib/consoleReloadGate', () => {
  let busyCount = 0;
  return {
    consoleReloadGate: {
      beginBusy: (): (() => void) => {
        busyCount += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          busyCount -= 1;
        };
      },
      setUnsentInput: (): void => {},
      requestReload: (): void => {},
    },
    getReloadHoldCount: (): number => busyCount,
  };
});

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));

const reloadHoldCount = (): number =>
  (
    jest.requireMock('../lib/consoleReloadGate') as {
      getReloadHoldCount: () => number;
    }
  ).getReloadHoldCount();

const pressedPayload = (name: string, apiPath: string) => ({
  ...offlinePayload,
  apiPath,
  requestBody: { ...offlinePayload.requestBody, action: name },
});

const directCommit = (url: string) => (): Promise<void> =>
  fetch(url, { method: 'POST' }).then(() => undefined);

const passUndoWindow = async (): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
  });
  await act(async () => {
    await flushMicrotasks();
  });
};

const settleAfterRelease = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      await flushMicrotasks();
    }
  });
};

describe('useConsoleActionQueue', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
    localStorage.clear();
  });

  it('holds the reload gate from enqueue until a queued action commits', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const before = reloadHoldCount();

    act(() => {
      result.current.enqueue(makeAction());
    });
    expect(reloadHoldCount()).toBe(before + 1);

    await act(async () => {
      result.current.dismiss(result.current.pending[0].id);
      await flushMicrotasks();
    });
    expect(reloadHoldCount()).toBe(before);
  });

  it('releases the reload gate hold when a hidden tab hands a queued action off', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const before = reloadHoldCount();
    const action = makeAction();

    act(() => {
      result.current.enqueue(action);
    });
    expect(reloadHoldCount()).toBe(before + 1);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await flushMicrotasks();
    });

    expect(action.commit).toHaveBeenCalledTimes(1);
    expect(reloadHoldCount()).toBe(before);
  });

  it('releases the reload gate hold when a queued action is undone', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const before = reloadHoldCount();

    act(() => {
      result.current.enqueue(makeAction());
    });
    expect(reloadHoldCount()).toBe(before + 1);

    act(() => {
      result.current.undo(result.current.pending[0].id);
    });
    expect(reloadHoldCount()).toBe(before);
  });

  it('invokes the queued-create release only when the action commits or is undone', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const release = jest.fn();
    const commit = jest.fn<Promise<void>, []>().mockImplementation(async () => {
      try {
        await Promise.resolve();
      } finally {
        release();
      }
    });
    const action = {
      ...makeAction({ commit }),
      onCancel: release,
    } as unknown as Parameters<
      ReturnType<typeof useConsoleActionQueue>['enqueue']
    >[0];

    act(() => {
      result.current.enqueue(action);
    });
    expect(release).not.toHaveBeenCalled();

    act(() => {
      result.current.undo(result.current.pending[0].id);
    });
    expect(release).toHaveBeenCalledTimes(1);

    const secondRelease = jest.fn();
    const secondAction = {
      ...makeAction({
        commit: jest.fn<Promise<void>, []>().mockImplementation(async () => {
          try {
            await Promise.resolve();
          } finally {
            secondRelease();
          }
        }),
      }),
      onCancel: secondRelease,
    } as unknown as Parameters<
      ReturnType<typeof useConsoleActionQueue>['enqueue']
    >[0];
    act(() => {
      result.current.enqueue(secondAction);
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(secondRelease).toHaveBeenCalledTimes(1);
  });

  it('advances immediately but only commits after the five second window', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });
    expect(action.advance).toHaveBeenCalledTimes(1);
    expect(action.commit).not.toHaveBeenCalled();
    expect(result.current.pending[0]?.message).toBe('Approved — PR #851');

    act(() => {
      jest.advanceTimersByTime(4900);
    });
    expect(action.commit).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(action.commit).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toHaveLength(0);
  });

  it('does not advance the composer until the offline submit is durably committed', async () => {
    let releasePut!: () => void;
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            releasePut = resolve;
          }),
      );
    try {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction({ offline: [offlinePayload] });

      act(() => {
        result.current.enqueue(action);
      });
      expect(action.advance).not.toHaveBeenCalled();

      releasePut();
      await act(async () => {
        await flushMicrotasks();
      });
      expect(action.advance).toHaveBeenCalledTimes(1);
    } finally {
      putAction.mockRestore();
    }
  });

  it('does not advance or optimistically update an action undone before persistence completes', async () => {
    let releasePut!: () => void;
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            releasePut = resolve;
          }),
      );
    try {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction({
        offline: [offlinePayload],
        optimistic: jest.fn(),
      });

      act(() => result.current.enqueue(action));
      act(() => result.current.undo(result.current.pending[0].id));
      releasePut();
      await act(async () => {
        await flushMicrotasks();
      });

      expect(action.advance).not.toHaveBeenCalled();
      expect(action.optimistic).not.toHaveBeenCalled();
    } finally {
      putAction.mockRestore();
    }
  });

  it('surfaces a durable write failure without advancing or clearing the composer', async () => {
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockRejectedValue(new Error('IndexedDB is unavailable'));
    try {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction({ offline: [offlinePayload] });

      act(() => {
        result.current.enqueue(action);
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(action.advance).toHaveBeenCalledTimes(1);
      expect(result.current.error).toEqual([
        expect.objectContaining({
          message: action.message,
          reason: 'Could not save to this browser: IndexedDB is unavailable',
        }),
      ]);
      expect(action.advance).toHaveBeenCalledTimes(1);
      expect(result.current.pending).toHaveLength(0);
    } finally {
      putAction.mockRestore();
    }
  });

  it('removes every offline payload after a direct send succeeds despite a partial persistence failure', async () => {
    const storedActions = new Map<string, Record<string, unknown>>();
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockRejectedValueOnce(new Error('IndexedDB is unavailable'))
      .mockImplementationOnce(async (action) => {
        storedActions.set(action.id, action);
      });
    const listActions = jest
      .spyOn(durableSubmitQueueStore, 'listActions')
      .mockImplementation(async () => [...storedActions.values()] as never);
    const removeAction = jest
      .spyOn(durableSubmitQueueStore, 'removeAction')
      .mockImplementation(async (id) => {
        storedActions.delete(id);
      });
    let resolveSubmit!: () => void;
    const fetchMock = jest.fn(async () => {
      await new Promise<void>((resolve) => {
        resolveSubmit = resolve;
      });
      return { ok: true, status: 200, json: async () => ({}) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue(
          makeAction({
            commit: directCommit('/api/direct'),
            offline: [
              commentOfflinePayload,
              {
                ...closeOfflinePayload,
                requestBody: { ...closeOfflinePayload.requestBody },
              },
            ],
          }),
        );
      });

      await act(async () => {
        await flushMicrotasks();
      });

      expect(putAction).toHaveBeenCalledTimes(2);
      expect(storedActions.size).toBe(1);
      resolveSubmit();
      await act(async () => {
        await flushMicrotasks();
      });
      expect(fetchMock).toHaveBeenCalledWith('/api/direct', {
        method: 'POST',
      });
      expect(await durableSubmitQueueStore.listActions()).toEqual([]);
    } finally {
      putAction.mockRestore();
      listActions.mockRestore();
      removeAction.mockRestore();
    }
  });

  it('surfaces the server elapsed-comment pending signal through the queue error', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, elapsedCommentFailed: true }),
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction({
      commit: () =>
        postConsoleOperation('/api/triage', {
          pjcode: 'acme',
          action: 'close',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_1',
        }).then(() => undefined),
    });
    act(() => result.current.enqueue(action));
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(result.current.error).toEqual([
      expect.objectContaining({
        message: 'Elapsed time comment was not posted',
        reason: 'The server will retry automatically.',
        retry: undefined,
      }),
    ]);
  });

  it.each([
    ['network failure', new TypeError('Failed to fetch')],
    ['HTTP failure', new Error('HTTP 500')],
  ])(
    'surfaces a direct-send %s after durable persistence fails and retries it',
    async (_name, firstError) => {
      jest
        .spyOn(durableSubmitQueueStore, 'putAction')
        .mockRejectedValue(new Error('IndexedDB is unavailable'));
      const commit = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(firstError)
        .mockResolvedValueOnce(undefined);
      try {
        const { result } = renderHook(() => useConsoleActionQueue());
        act(() => {
          result.current.enqueue(
            makeAction({ commit, offline: [offlinePayload] }),
          );
        });
        await act(async () => {
          await flushMicrotasks();
        });

        expect(result.current.pending).toHaveLength(0);
        expect(result.current.error).toEqual([
          expect.objectContaining({
            message: 'Approved — PR #851',
            retry: expect.any(Function),
          }),
        ]);
        const retry = result.current.error[0]?.retry;
        await act(async () => {
          retry?.();
          await flushMicrotasks();
        });
        expect(commit).toHaveBeenCalledTimes(2);
        expect(result.current.error).toHaveLength(0);
      } finally {
        jest.restoreAllMocks();
      }
    },
  );

  it.each([
    ['set status', closeOfflinePayload],
    ['add comment', commentOfflinePayload],
  ])(
    'persists the %s descriptor at press time, before the five second grace expires',
    async (_name, payload) => {
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue(makeAction({ offline: [payload] }));
      });

      expect(await readStoredOfflineQueue()).toEqual([
        expect.objectContaining({
          ...payload,
          requestBody: {
            ...payload.requestBody,
            pressedAt: expect.any(String),
          },
          id: expect.any(String),
          enqueuedAt: expect.any(Number),
        }),
      ]);
    },
  );

  it.each([
    ['pagehide', () => window.dispatchEvent(new Event('pagehide'))],
    [
      'visibilitychange to hidden',
      () => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'hidden',
        });
        document.dispatchEvent(new Event('visibilitychange'));
      },
    ],
  ])(
    'sends pending actions immediately with keepalive on %s',
    async (_name, dispatch) => {
      const fetchMock = installOperationFetch();
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction({
        commit: jest.fn(async () => {
          await fetch('/api/triage', { method: 'POST', keepalive: true });
        }),
      });
      act(() => {
        result.current.enqueue(action);
        dispatch();
      });
      await act(async () => {
        await flushMicrotasks();
      });
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/triage',
        expect.objectContaining({ keepalive: true }),
      );
    },
  );

  it.each([
    [
      'succeeds',
      { ok: true, status: 200, json: async () => ({}) },
      false,
      false,
      false,
    ],
    [
      'fails with a server error',
      { ok: false, status: 500, json: async () => ({}) },
      true,
      true,
      true,
    ],
  ])(
    'handles pagehide keepalive delivery when an offline payload %s',
    async (
      _outcome,
      response,
      offlineEntryRemains,
      errorVisible,
      deliveryEntryRemains,
    ) => {
      global.fetch = jest.fn(async () => response) as unknown as typeof fetch;
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue(makeAction({ offline: [offlinePayload] }));
      });
      const [descriptor] = await readStoredOfflineQueue();
      const id = String(descriptor.id);

      act(() => {
        window.dispatchEvent(new Event('pagehide'));
      });
      await act(async () => {
        await flushMicrotasks();
      });

      await whenPersistedWritesSettled();
      const persisted = await durableSubmitQueueStore.listActions();
      expect(persisted.some((entry) => entry.id === id)).toBe(
        offlineEntryRemains,
      );
      expect(persisted.some((entry: { id?: unknown }) => entry.id === id)).toBe(
        deliveryEntryRemains,
      );
      expect(result.current.error.length > 0).toBe(errorVisible);
    },
  );

  it('does not deliver a queued comment when navigation occurs during the grace window', async () => {
    const fetchMock = installCommentSuccessFetch();
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction({ offline: [commentOfflinePayload] });

    act(() => {
      result.current.enqueue(action);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => {
      await flushMicrotasks();
    });

    expect(
      fetchMock.mock.calls.filter(([url]) =>
        ['/api/comment', '/api/triage'].includes(String(url)),
      ),
    ).toHaveLength(0);

    act(() => {
      result.current.undo(result.current.pending[0].id);
      jest.advanceTimersByTime(6000);
    });
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        ['/api/comment', '/api/triage'].includes(String(url)),
      ),
    ).toHaveLength(0);
  });

  it('resends an unconfirmed descriptor on the next load and removes it only after a confirming response', async () => {
    const descriptor: ConsoleOfflineQueuedAction = {
      ...closeOfflinePayload,
      id: 'action-reload-1',
      message: 'Move to Awaiting Workspace',
      color: 'green',
      enqueuedAt: Date.now(),
    };
    setPersistedConsoleActionsForStory([descriptor]);
    const fetchMock = installOperationFetch();
    renderHook(() => useConsoleActionQueue());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/triage',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(await readStoredOfflineQueue()).toEqual([]);
  });

  it('pauses the item detail prefetch on an offline submit and resumes it only after the connectivity probe succeeds', async () => {
    const prefetch = jest.requireMock('../lib/consoleItemDetailPrefetch') as {
      pauseConsoleItemDetailPrefetch: jest.Mock;
      resumeConsoleItemDetailPrefetch: jest.Mock;
    };
    prefetch.pauseConsoleItemDetailPrefetch.mockClear();
    prefetch.resumeConsoleItemDetailPrefetch.mockClear();
    setPersistedConsoleActionsForStory([
      {
        id: 'queued',
        actionId: 'queued',
        message: 'queued',
        color: 'green',
        enqueuedAt: 1,
        ...offlinePayload,
      },
    ]);
    let consoleReachable = false;
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/connectivity' && consoleReachable) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    renderHook(() => useConsoleActionQueue());
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });
    const pausedWhileOffline =
      prefetch.pauseConsoleItemDetailPrefetch.mock.calls.length;
    const resumedWhileOffline =
      prefetch.resumeConsoleItemDetailPrefetch.mock.calls.length;

    consoleReachable = true;
    await act(async () => {
      jest.advanceTimersByTime(60 * 1000);
    });
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });

    expect({
      pausedWhileOffline: pausedWhileOffline > 0,
      resumedWhileOffline,
      resumedAfterProbe:
        prefetch.resumeConsoleItemDetailPrefetch.mock.calls.length,
    }).toEqual({
      pausedWhileOffline: true,
      resumedWhileOffline: 0,
      resumedAfterProbe: 1,
    });
  });

  it('probes the console on a window online event while offline, and resumes the prefetch only after the probe succeeds', async () => {
    const prefetch = jest.requireMock('../lib/consoleItemDetailPrefetch') as {
      pauseConsoleItemDetailPrefetch: jest.Mock;
      resumeConsoleItemDetailPrefetch: jest.Mock;
    };
    prefetch.pauseConsoleItemDetailPrefetch.mockClear();
    prefetch.resumeConsoleItemDetailPrefetch.mockClear();
    setPersistedConsoleActionsForStory([
      {
        id: 'queued',
        actionId: 'queued',
        message: 'queued',
        color: 'green',
        enqueuedAt: 1,
        ...offlinePayload,
      },
    ]);
    let consoleReachable = false;
    const probes: string[] = [];
    const delivered: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/connectivity') {
        probes.push(url);
        if (!consoleReachable) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (!consoleReachable) throw new TypeError('Failed to fetch');
      delivered.push(url);
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    renderHook(() => useConsoleActionQueue());
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });
    expect(prefetch.resumeConsoleItemDetailPrefetch.mock.calls.length).toBe(0);

    consoleReachable = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });

    expect({
      paused: prefetch.pauseConsoleItemDetailPrefetch.mock.calls.length > 0,
      probed: probes.length > 0,
      deliveredSubmit: delivered.includes('/api/review'),
      resumedAfterProbe:
        prefetch.resumeConsoleItemDetailPrefetch.mock.calls.length > 0,
    }).toEqual({
      paused: true,
      probed: true,
      deliveredSubmit: true,
      resumedAfterProbe: true,
    });
  });

  it('shows the server reason for a rejected comment submit as a failed submit that can be retried', async () => {
    setPersistedConsoleActionsForStory([
      {
        id: 'rejected-comment',
        actionId: 'rejected-comment',
        message: 'Commented',
        color: 'green',
        enqueuedAt: 1,
        ...commentOfflinePayload,
        composerDraftBody: 'Checked during the flight.',
      },
    ]);
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 422,
      json: async () => ({ error: 'comment rejected', commentPosted: false }),
    })) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleActionQueue());
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });

    expect(
      result.current.error.map((error) => ({
        reason: error.reason,
        hasRetry: error.retry !== undefined,
      })),
    ).toEqual([{ reason: 'comment rejected', hasRetry: true }]);
  });

  it('keeps a queued submit that fails on the network on load without a failure toast, and leaves it pending in the queue', async () => {
    setPersistedConsoleActionsForStory([
      {
        id: 'offline-network',
        actionId: 'offline-network',
        message: 'Commented',
        color: 'green',
        enqueuedAt: 1,
        ...commentOfflinePayload,
        composerDraftBody: 'Checked during the flight.',
      },
    ]);
    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleActionQueue());
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });

    expect({
      toasts: result.current.error.map((error) => error.reason),
      queued: result.current.consoleQueuedSubmits.map((submit) => submit.id),
      failed: result.current.consoleFailedSubmits.map((submit) => submit.id),
    }).toEqual({
      toasts: [],
      queued: ['offline-network'],
      failed: [],
    });
  });

  it('does not report a successful server submit as failed when removing its persisted record fails', async () => {
    const persistenceFailure = new Error('IndexedDB is unavailable');
    const removeAction = jest
      .spyOn(durableSubmitQueueStore, 'removeAction')
      .mockRejectedValue(persistenceFailure);
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;
    setPersistedConsoleActionsForStory([
      {
        id: 'persist-after-submit',
        actionId: 'persist-after-submit',
        message: 'Commented',
        color: 'green',
        enqueuedAt: 1,
        ...commentOfflinePayload,
        composerDraftBody: 'Checked during the flight.',
      },
    ]);

    try {
      const { result } = renderHook(() => useConsoleActionQueue());
      await act(async () => {
        for (let tick = 0; tick < 10; tick += 1) {
          await flushMicrotasks();
        }
      });

      expect(result.current.error).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reason: expect.stringContaining('Could not save to this browser'),
          }),
        ]),
      );
      expect(result.current.writeState.status).toBe('succeeded');
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to save a submit in IndexedDB:',
        persistenceFailure,
      );
      expect(removeAction).toHaveBeenCalledWith(
        'persist-after-submit',
        expect.objectContaining({
          actionId: 'persist-after-submit',
          reason: 'delivered',
        }),
      );
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('keeps the persisted entry until the server submit resolves', async () => {
    let resolveSubmit: (() => void) | undefined;
    global.fetch = jest.fn(async () => {
      await new Promise<void>((resolve) => {
        resolveSubmit = resolve;
      });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    setPersistedConsoleActionsForStory([
      {
        id: 'persist-until-resolved',
        actionId: 'persist-until-resolved',
        message: 'Commented',
        color: 'green',
        enqueuedAt: 1,
        ...commentOfflinePayload,
        composerDraftBody: 'Checked during the flight.',
      },
    ]);
    await whenPersistedWritesSettled();
    const removeAction = jest.spyOn(durableSubmitQueueStore, 'removeAction');

    try {
      renderHook(() => useConsoleActionQueue());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(removeAction.mock.calls.map(([id]) => id)).not.toContain(
        'persist-until-resolved',
      );
      expect(
        (await durableSubmitQueueStore.listActions()).map(
          (action) => action.id,
        ),
      ).toContain('persist-until-resolved');

      await act(async () => {
        resolveSubmit?.();
        await flushMicrotasks();
      });
      expect(removeAction).toHaveBeenCalledWith(
        'persist-until-resolved',
        expect.objectContaining({
          actionId: 'persist-until-resolved',
          reason: 'delivered',
        }),
      );
    } finally {
      removeAction.mockRestore();
    }
  });

  it('keeps a server submit failure as a failed write', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    act(() => {
      result.current.enqueue(
        makeAction({
          commit: jest
            .fn<Promise<void>, []>()
            .mockRejectedValue(new Error('server rejected')),
        }),
      );
    });

    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });

    expect(result.current.writeState).toEqual({
      status: 'failed',
      attempt: 1,
    });
    expect(result.current.error).toEqual([
      expect.objectContaining({ message: 'Approved — PR #851' }),
    ]);
  });

  it('probes on a window online event with an empty queue after a prefetch network failure, and resumes only when the probe succeeds', async () => {
    const prefetch = jest.requireMock('../lib/consoleItemDetailPrefetch') as {
      resumeConsoleItemDetailPrefetch: jest.Mock;
      setItemDetailPrefetchNetworkFailureHandler: jest.Mock<
        void,
        [(() => void) | null]
      >;
    };
    prefetch.resumeConsoleItemDetailPrefetch.mockClear();
    let consoleReachable = false;
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/connectivity' && consoleReachable) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    renderHook(() => useConsoleActionQueue());
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });
    const handlers =
      prefetch.setItemDetailPrefetchNetworkFailureHandler.mock.calls;
    const networkFailureHandler = handlers[handlers.length - 1][0];
    act(() => {
      networkFailureHandler?.();
    });

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });
    const resumedWhileUnreachable =
      prefetch.resumeConsoleItemDetailPrefetch.mock.calls.length;

    consoleReachable = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });

    expect({
      resumedWhileUnreachable,
      resumedWhenReachable:
        prefetch.resumeConsoleItemDetailPrefetch.mock.calls.length,
    }).toEqual({ resumedWhileUnreachable: 0, resumedWhenReachable: 1 });
  });

  it('commits an action without offline payloads only after earlier pending persisted submits are delivered', async () => {
    setPersistedConsoleActionsForStory([
      {
        id: 'earlier',
        actionId: 'earlier',
        message: 'earlier',
        color: 'green',
        enqueuedAt: 1,
        ...offlinePayload,
        apiPath: '/api/earlier',
      },
    ]);
    const attempted: string[] = [];
    let releaseEarlier: (() => void) | undefined;
    global.fetch = jest.fn(async (url: string) => {
      attempted.push(url);
      if (url === '/api/earlier') {
        await new Promise<void>((resolve) => {
          releaseEarlier = resolve;
        });
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const commit = jest.fn(async () => undefined);
    const { result } = renderHook(() => useConsoleActionQueue());

    act(() => {
      result.current.enqueue(makeAction({ commit }));
    });
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect({ attempted, commitCalls: commit.mock.calls.length }).toEqual({
      attempted: ['/api/earlier'],
      commitCalls: 0,
    });

    await act(async () => {
      releaseEarlier?.();
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });
    expect({
      commitCalls: commit.mock.calls.length,
      queued: result.current.consoleQueuedSubmits.length,
      failed: result.current.consoleFailedSubmits.length,
    }).toEqual({ commitCalls: 1, queued: 0, failed: 0 });
  });

  it('holds an action behind earlier pending persisted submits and sends it after them in order', async () => {
    const earlierPayload = {
      ...offlinePayload,
      apiPath: '/api/earlier',
      requestBody: { ...offlinePayload.requestBody, action: 'earlier' },
    };
    setPersistedConsoleActionsForStory([
      {
        id: 'earlier',
        actionId: 'earlier',
        message: 'earlier',
        color: 'green',
        enqueuedAt: 1,
        ...earlierPayload,
      },
    ]);
    const attempted: string[] = [];
    let releaseEarlier: (() => void) | undefined;
    global.fetch = jest.fn(async (url: string) => {
      attempted.push(url);
      if (url === '/api/earlier') {
        await new Promise<void>((resolve) => {
          releaseEarlier = resolve;
        });
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const commit = jest.fn(async () => undefined);
    const { result } = renderHook(() => useConsoleActionQueue());

    act(() => {
      result.current.enqueue(makeAction({ commit, offline: [offlinePayload] }));
    });
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect({ attempted, commitCalls: commit.mock.calls.length }).toEqual({
      attempted: ['/api/earlier'],
      commitCalls: 0,
    });

    await act(async () => {
      releaseEarlier?.();
      for (let tick = 0; tick < 10; tick += 1) {
        await flushMicrotasks();
      }
    });
    expect(attempted).toEqual(['/api/earlier', '/api/review']);
    expect(commit.mock.calls.length).toBe(0);
  });

  it('sends a create action exactly once when its page commit and the queue flush both run, in either order', async () => {
    const cases: {
      order:
        | 'commit-then-flush'
        | 'flush-then-commit'
        | 'flush-while-commit-in-flight';
      steps: ('window' | 'flush' | 'release')[];
    }[] = [
      { order: 'commit-then-flush', steps: ['window', 'flush'] },
      { order: 'flush-then-commit', steps: ['flush', 'window'] },
      {
        order: 'flush-while-commit-in-flight',
        steps: ['window', 'flush', 'release'],
      },
    ];
    const results: { order: string; sendsForAction: number }[] = [];

    for (const testCase of cases) {
      localStorage.clear();
      const actionId = `create-page-${testCase.order}`;
      const sent: string[] = [];
      global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { actionId: string };
        sent.push(`${url}:${body.actionId}`);
        return {
          ok: true,
          status: 200,
          text: async () => '{}',
          json: async () => ({}),
        };
      }) as unknown as typeof fetch;
      let releaseCommit: () => void = () => undefined;
      const commitGate = new Promise<void>((resolve) => {
        releaseCommit = resolve;
      });
      const commitWithActionId = jest.fn(
        async (_sentStepCount: number, id: string) => {
          await fetch(CREATE_ISSUE_OPERATION_PATH, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              pjcode: 'acme',
              nameWithOwner: 'o/r',
              title: 'New task',
              storyName: '',
              actionId: id,
            }),
          });
          if (testCase.order === 'flush-while-commit-in-flight') {
            await commitGate;
          }
        },
      );
      const { result, unmount } = renderHook(() => useConsoleActionQueue());

      act(() => {
        result.current.enqueue(
          makeAction({
            commitWithActionId,
            offline: [
              {
                ...offlinePayload,
                apiPath: CREATE_ISSUE_OPERATION_PATH,
                requestBody: {
                  pjcode: 'acme',
                  nameWithOwner: 'o/r',
                  title: 'New task',
                  storyName: '',
                  actionId,
                },
              },
            ],
          }),
        );
      });

      const commitWindow = async () => {
        await act(async () => {
          jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
        });
        await act(async () => {
          await flushMicrotasks();
        });
      };
      const flush = async () => {
        await act(async () => {
          await flushPersistedConsoleActions();
          await flushMicrotasks();
        });
      };

      for (const step of testCase.steps) {
        if (step === 'window') await commitWindow();
        if (step === 'flush') await flush();
        if (step === 'release') {
          await act(async () => {
            releaseCommit();
            await flushMicrotasks();
          });
        }
      }

      results.push({
        order: testCase.order,
        sendsForAction: sent.filter(
          (entry) => entry === `${CREATE_ISSUE_OPERATION_PATH}:${actionId}`,
        ).length,
      });
      unmount();
    }

    expect(results).toEqual(
      cases.map((testCase) => ({
        order: testCase.order,
        sendsForAction: 1,
      })),
    );
  });

  it('sends a pending action once when hidden twice and does not resend it after the grace timer', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });

    const hide = (): void => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    act(() => {
      hide();
      hide();
      jest.advanceTimersByTime(6000);
    });
    await act(async () => {
      await flushMicrotasks();
    });

    expect(action.commit).toHaveBeenCalledTimes(1);
  });

  it('sends one comment and one status change when hidden during the grace and visible again before the timer elapses', async () => {
    const fetchMock = installOperationFetch();
    const action = makeAction({
      offline: [commentOfflinePayload, closeOfflinePayload],
      commit: jest.fn(async () => {
        await fetch('/api/comment', { method: 'POST' });
        await fetch('/api/triage', { method: 'POST' });
      }),
    });
    const { result } = renderHook(() => useConsoleActionQueue());
    act(() => {
      result.current.enqueue(action);
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      jest.advanceTimersByTime(6000);
    });
    await act(async () => {
      await flushMicrotasks();
    });

    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/comment'),
    ).toHaveLength(1);
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/triage'),
    ).toHaveLength(1);
  });

  it('cancels the command when undo is called within the window', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });
    const id = result.current.pending[0].id;
    act(() => {
      jest.advanceTimersByTime(2000);
      result.current.undo(id);
    });
    expect(result.current.pending).toHaveLength(0);
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(action.commit).not.toHaveBeenCalled();
  });

  it('does not commit the first pending action when a second one is enqueued before its own window elapses (FR-009/SC-008)', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const first = makeAction({ message: 'Approved — PR #851' });
    const second = makeAction({
      message: 'Rejected — PR #853',
      color: 'amber',
    });
    act(() => {
      result.current.enqueue(first);
    });
    act(() => {
      jest.advanceTimersByTime(1000);
      result.current.enqueue(second);
    });
    expect(first.commit).not.toHaveBeenCalled();
    expect(second.commit).not.toHaveBeenCalled();
    expect(result.current.pending).toHaveLength(2);
    expect(result.current.pending.map((entry) => entry.message)).toEqual([
      'Approved — PR #851',
      'Rejected — PR #853',
    ]);
    act(() => {
      jest.advanceTimersByTime(4000);
    });
    expect(first.commit).toHaveBeenCalledTimes(1);
    expect(second.commit).not.toHaveBeenCalled();
    expect(result.current.pending).toHaveLength(1);
    expect(result.current.pending[0]?.message).toBe('Rejected — PR #853');
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(second.commit).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toHaveLength(0);
  });

  it('commits both pending actions exactly once, never twice, when they were enqueued at the same instant and their shared window elapses', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const first = makeAction();
    const second = makeAction({ message: 'Closed — #845', color: 'red' });
    act(() => {
      result.current.enqueue(first);
    });
    act(() => {
      result.current.enqueue(second);
    });
    expect(first.commit).not.toHaveBeenCalled();
    expect(second.commit).not.toHaveBeenCalled();
    expect(result.current.pending).toHaveLength(2);
    act(() => {
      jest.advanceTimersByTime(6000);
    });
    expect(first.commit).toHaveBeenCalledTimes(1);
    expect(second.commit).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toHaveLength(0);
  });

  it('never force-commits an already-queued pending action no matter how many more actions are enqueued afterward, and each stays independently operable (FR-009/SC-008)', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const first = makeAction({ message: 'Approved — PR #851' });
    const second = makeAction({
      message: 'Rejected — PR #853',
      color: 'amber',
    });
    const third = makeAction({ message: 'Closed — #845', color: 'red' });
    act(() => {
      result.current.enqueue(first);
    });
    act(() => {
      result.current.enqueue(second);
    });
    act(() => {
      result.current.enqueue(third);
    });
    expect(first.commit).not.toHaveBeenCalled();
    expect(second.commit).not.toHaveBeenCalled();
    expect(third.commit).not.toHaveBeenCalled();
    expect(result.current.pending).toHaveLength(3);
    expect(result.current.pending.map((entry) => entry.message)).toEqual([
      'Approved — PR #851',
      'Rejected — PR #853',
      'Closed — #845',
    ]);
    const firstId = result.current.pending[0].id;
    act(() => {
      result.current.undo(firstId);
    });
    expect(result.current.pending).toHaveLength(2);
    expect(result.current.pending.map((entry) => entry.message)).toEqual([
      'Rejected — PR #853',
      'Closed — #845',
    ]);
    expect(first.commit).not.toHaveBeenCalled();
    expect(second.commit).not.toHaveBeenCalled();
    expect(third.commit).not.toHaveBeenCalled();
  });

  it('enqueues a second action synchronously in the same act() call even though the first action commit() never resolves (FR-008/SC-007)', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const first = makeAction({
      message: 'Approved — PR #851',
      commit: jest.fn<Promise<void>, []>(() => new Promise<void>(() => {})),
    });
    const second = makeAction({
      message: 'Rejected — PR #853',
      color: 'amber',
    });
    act(() => {
      result.current.enqueue(first);
      result.current.enqueue(second);
    });
    expect(result.current.pending).toHaveLength(2);
    expect(result.current.pending.map((entry) => entry.message)).toEqual([
      'Approved — PR #851',
      'Rejected — PR #853',
    ]);
    expect(first.advance).toHaveBeenCalledTimes(1);
    expect(second.advance).toHaveBeenCalledTimes(1);
    expect(first.commit).not.toHaveBeenCalled();
    expect(second.commit).not.toHaveBeenCalled();
  });

  it('surfaces the failure reason when the timer commit rejects', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction({
      commit: jest
        .fn<Promise<void>, []>()
        .mockRejectedValue(new Error('HTTP 422 review cannot be requested')),
    });
    act(() => {
      result.current.enqueue(action);
    });
    expect(result.current.error).toHaveLength(0);
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(action.commit).toHaveBeenCalledTimes(1);
    expect(result.current.error[0]).toMatchObject({
      message: 'Approved — PR #851',
      reason: 'HTTP 422 review cannot be requested',
    });
  });

  it('surfaces the failure reason once the first pending action commits on its own window, unaffected by a second enqueue', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const first = makeAction({
      commit: jest
        .fn<Promise<void>, []>()
        .mockRejectedValue(new Error('network down')),
    });
    const second = makeAction({
      message: 'Rejected — PR #853',
      color: 'amber',
    });
    act(() => {
      result.current.enqueue(first);
    });
    await act(async () => {
      jest.advanceTimersByTime(1000);
      result.current.enqueue(second);
      await flushMicrotasks();
    });
    expect(first.commit).not.toHaveBeenCalled();
    expect(result.current.error).toHaveLength(0);
    expect(result.current.pending).toHaveLength(2);

    await act(async () => {
      jest.advanceTimersByTime(4000);
      await flushMicrotasks();
    });
    expect(first.commit).toHaveBeenCalledTimes(1);
    expect(result.current.error[0]).toMatchObject({
      message: 'Approved — PR #851',
      reason: 'network down',
    });
    expect(result.current.pending).toHaveLength(1);
    expect(result.current.pending[0]?.message).toBe('Rejected — PR #853');
  });

  it('clears the surfaced error when dismissError is called', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction({
      commit: jest.fn<Promise<void>, []>().mockRejectedValue(new Error('boom')),
    });
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(result.current.error).not.toHaveLength(0);
    act(() => {
      result.current.dismissError(result.current.error[0].id);
    });
    expect(result.current.error).toHaveLength(0);
  });

  it('does not surface an error when the commit resolves', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(result.current.error).toHaveLength(0);
  });

  it('calls revertAdvance when undo is called within the window', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const revertAdvance = jest.fn();
    const action = makeAction({ revertAdvance });
    act(() => {
      result.current.enqueue(action);
    });
    act(() => {
      result.current.undo(result.current.pending[0].id);
    });
    expect(revertAdvance).toHaveBeenCalledTimes(1);
  });

  it('commits the pending action when the component unmounts before the countdown elapses', async () => {
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });
    expect(action.commit).not.toHaveBeenCalled();

    await act(async () => {
      unmount();
      await flushMicrotasks();
    });

    expect(action.commit).toHaveBeenCalledTimes(1);
  });

  it('does not commit on unmount when undo was called before unmount', async () => {
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });
    act(() => {
      result.current.undo(result.current.pending[0].id);
    });
    await act(async () => {
      unmount();
      await flushMicrotasks();
    });
    expect(action.commit).not.toHaveBeenCalled();
  });

  it('calls optimistic immediately on enqueue alongside advance', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const optimistic = jest.fn();
    const action = makeAction({ optimistic });
    act(() => {
      result.current.enqueue(action);
    });
    expect(optimistic).toHaveBeenCalledTimes(1);
    expect(action.advance).toHaveBeenCalledTimes(1);
  });

  it('calls revertOptimistic when undo is called within the window', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const revertOptimistic = jest.fn();
    const action = makeAction({ revertOptimistic });
    act(() => {
      result.current.enqueue(action);
    });
    act(() => {
      result.current.undo(result.current.pending[0].id);
    });
    expect(revertOptimistic).toHaveBeenCalledTimes(1);
  });

  it('does not call revertOptimistic when the timer commits the action', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const revertOptimistic = jest.fn();
    const action = makeAction({ revertOptimistic });
    act(() => {
      result.current.enqueue(action);
    });
    act(() => {
      jest.advanceTimersByTime(6000);
    });
    expect(revertOptimistic).not.toHaveBeenCalled();
  });

  it('does not call revertOptimistic when commit fails after the undo window', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const revertOptimistic = jest.fn();
    const action = makeAction({
      revertOptimistic,
      commit: jest
        .fn<Promise<void>, []>()
        .mockRejectedValue(new Error('HTTP 422')),
    });
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(6000);
      await Promise.resolve();
    });
    expect(revertOptimistic).not.toHaveBeenCalled();
  });

  it('does not call revertAdvance when the timer commits the action', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const revertAdvance = jest.fn();
    const action = makeAction({ revertAdvance });
    act(() => {
      result.current.enqueue(action);
    });
    act(() => {
      jest.advanceTimersByTime(6000);
    });
    expect(revertAdvance).not.toHaveBeenCalled();
  });

  it('clears comment expanded states when the timer commits the action', () => {
    seedCommentExpandedState();
    expect(
      localStorage.getItem(
        `${COMMENT_EXPANDED_PREFIX}https://github.com/owner/repo/issues/1`,
      ),
    ).not.toBeNull();
    const { result } = renderHook(() => useConsoleActionQueue());
    act(() => {
      result.current.enqueue(makeAction());
    });
    act(() => {
      jest.advanceTimersByTime(5100);
    });
    expect(
      localStorage.getItem(
        `${COMMENT_EXPANDED_PREFIX}https://github.com/owner/repo/issues/1`,
      ),
    ).toBeNull();
  });

  it('error from runCommit includes a callable retry function', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction({
      commit: jest
        .fn<Promise<void>, []>()
        .mockRejectedValue(new Error('HTTP 422')),
    });
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(result.current.error[0]?.retry).toBeDefined();
    expect(typeof result.current.error[0]?.retry).toBe('function');
  });

  it('calling retry re-invokes commit', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const commit = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error('HTTP 422'))
      .mockResolvedValue(undefined);
    const action = makeAction({ commit });
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(result.current.error).not.toHaveLength(0);
    const retry = result.current.error[0]?.retry;
    await act(async () => {
      retry?.();
      await flushMicrotasks();
    });
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it('dismissing the error then calling retry leaves error null when the commit succeeds', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const commit = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error('HTTP 422'))
      .mockResolvedValue(undefined);
    const action = makeAction({ commit });
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(result.current.error).not.toHaveLength(0);
    const retry = result.current.error[0]?.retry;
    act(() => {
      result.current.dismissError(result.current.error[0].id);
    });
    await act(async () => {
      retry?.();
      await flushMicrotasks();
    });
    expect(result.current.error).toHaveLength(0);
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it('calling retry sets a new error when the retry commit also fails', async () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const commit = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error('HTTP 422'))
      .mockRejectedValueOnce(new Error('HTTP 500'));
    const action = makeAction({ commit });
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(result.current.error[0]?.reason).toBe('HTTP 422');
    const retry = result.current.error[0]?.retry;
    await act(async () => {
      retry?.();
      await flushMicrotasks();
    });
    expect(result.current.error[0]?.reason).toBe('HTTP 500');
    expect(result.current.error[0]?.retry).toBeDefined();
  });

  it('does not clear comment expanded states merely because a second action is enqueued while the first is still pending, only once the first actually commits', () => {
    seedCommentExpandedState();
    expect(
      localStorage.getItem(
        `${COMMENT_EXPANDED_PREFIX}https://github.com/owner/repo/issues/1`,
      ),
    ).not.toBeNull();
    const { result } = renderHook(() => useConsoleActionQueue());
    const first = makeAction({ message: 'Approved — PR #851' });
    const second = makeAction({
      message: 'Rejected — PR #853',
      color: 'amber',
    });
    act(() => {
      result.current.enqueue(first);
    });
    act(() => {
      jest.advanceTimersByTime(1000);
      result.current.enqueue(second);
    });
    expect(
      localStorage.getItem(
        `${COMMENT_EXPANDED_PREFIX}https://github.com/owner/repo/issues/1`,
      ),
    ).not.toBeNull();

    act(() => {
      jest.advanceTimersByTime(4000);
    });
    expect(first.commit).toHaveBeenCalledTimes(1);
    expect(
      localStorage.getItem(
        `${COMMENT_EXPANDED_PREFIX}https://github.com/owner/repo/issues/1`,
      ),
    ).toBeNull();
  });

  it('dismiss commits the pending action once', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });
    act(() => {
      result.current.dismiss(result.current.pending[0].id);
    });
    expect(action.commit).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toHaveLength(0);
  });

  it('runs advance and optimistic after dismissing while persistence is pending', async () => {
    let releasePersistence: () => void = () => undefined;
    const persistence = new Promise<void>((resolve) => {
      releasePersistence = resolve;
    });
    const putActionSpy = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockReturnValue(persistence);
    const advance = jest.fn();
    const optimistic = jest.fn();
    const { result } = renderHook(() => useConsoleActionQueue());
    try {
      act(() => {
        result.current.enqueue(
          makeAction({
            advance,
            optimistic,
            offline: [offlinePayload],
          }),
        );
      });
      expect(putActionSpy).toHaveBeenCalledTimes(1);

      act(() => {
        result.current.dismiss(result.current.pending[0].id);
      });
      expect(advance).not.toHaveBeenCalled();

      await act(async () => {
        releasePersistence();
        await persistence;
        await flushMicrotasks();
      });

      expect(advance).toHaveBeenCalledTimes(1);
      expect(optimistic).toHaveBeenCalledTimes(1);
    } finally {
      putActionSpy.mockRestore();
    }
  });

  it('dismiss then timer firing does not double-commit', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction();
    act(() => {
      result.current.enqueue(action);
    });
    act(() => {
      result.current.dismiss(result.current.pending[0].id);
    });
    expect(action.commit).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(6000);
    });
    expect(action.commit).toHaveBeenCalledTimes(1);
  });

  it('dismiss with an id that matches no pending entry is a no-op', () => {
    const { result } = renderHook(() => useConsoleActionQueue());
    expect(() => {
      act(() => {
        result.current.dismiss('nonexistent-id');
      });
    }).not.toThrow();
    expect(result.current.pending).toHaveLength(0);
  });

  it('stores a held action in IndexedDB with its payload, message and color', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());
    const action = makeAction({
      commit: jest
        .fn<Promise<void>, []>()
        .mockRejectedValue(new TypeError('Failed to fetch')),
      offline: [offlinePayload],
    });
    act(() => {
      result.current.enqueue(action);
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    const stored = await readStoredOfflineQueue();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      ...offlinePayload,
      message: 'Approved — PR #851',
      color: 'green',
    });
    expect(typeof stored[0].id).toBe('string');
    expect(typeof stored[0].enqueuedAt).toBe('number');
  });

  describe('writeState', () => {
    it('starts idle with attempt zero before any action is enqueued', () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      expect(result.current.writeState).toEqual({
        status: 'idle',
        attempt: 0,
      });
    });

    it('becomes unconfirmed with attempt one as soon as the commit is triggered, before it resolves', () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction();
      act(() => {
        result.current.enqueue(action);
      });
      expect(result.current.writeState).toEqual({
        status: 'idle',
        attempt: 0,
      });

      act(() => {
        result.current.dismiss(result.current.pending[0].id);
      });
      expect(action.commit).toHaveBeenCalledTimes(1);
      expect(result.current.writeState).toEqual({
        status: 'unconfirmed',
        attempt: 1,
      });
    });

    it('becomes succeeded with attempt one once the commit resolves', async () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction();
      act(() => {
        result.current.enqueue(action);
      });
      await act(async () => {
        result.current.dismiss(result.current.pending[0].id);
        await flushMicrotasks();
      });
      expect(result.current.writeState).toEqual({
        status: 'succeeded',
        attempt: 1,
      });
    });

    it('becomes failed with attempt one when the commit rejects with a non-network error', async () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction({
        commit: jest
          .fn<Promise<void>, []>()
          .mockRejectedValue(new Error('HTTP 422 review cannot be requested')),
      });
      act(() => {
        result.current.enqueue(action);
      });
      await act(async () => {
        jest.advanceTimersByTime(5000);
        await flushMicrotasks();
      });
      expect(result.current.writeState).toEqual({
        status: 'failed',
        attempt: 1,
      });
    });

    it('becomes offline with attempt one when the commit rejects with a network error and an offline payload is provided', async () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction({
        commit: jest
          .fn<Promise<void>, []>()
          .mockRejectedValue(new TypeError('Failed to fetch')),
        offline: [offlinePayload],
      });
      act(() => {
        result.current.enqueue(action);
      });
      await act(async () => {
        jest.advanceTimersByTime(5000);
        await flushMicrotasks();
      });
      expect(result.current.writeState).toEqual({
        status: 'offline',
        attempt: 1,
      });
    });

    it('increments attempt on retry and becomes succeeded when the retry commit resolves', async () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      const commit = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(new Error('HTTP 422'))
        .mockResolvedValue(undefined);
      const action = makeAction({ commit });
      act(() => {
        result.current.enqueue(action);
      });
      await act(async () => {
        jest.advanceTimersByTime(5000);
        await flushMicrotasks();
      });
      expect(result.current.writeState).toEqual({
        status: 'failed',
        attempt: 1,
      });

      const retry = result.current.error[0]?.retry;
      await act(async () => {
        retry?.();
        await flushMicrotasks();
      });
      expect(commit).toHaveBeenCalledTimes(2);
      expect(result.current.writeState).toEqual({
        status: 'succeeded',
        attempt: 2,
      });
    });

    it('increments attempt on retry and stays failed with the new attempt when the retry commit also rejects', async () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      const commit = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(new Error('HTTP 422'))
        .mockRejectedValueOnce(new Error('HTTP 500'));
      const action = makeAction({ commit });
      act(() => {
        result.current.enqueue(action);
      });
      await act(async () => {
        jest.advanceTimersByTime(5000);
        await flushMicrotasks();
      });
      expect(result.current.writeState).toEqual({
        status: 'failed',
        attempt: 1,
      });

      const retry = result.current.error[0]?.retry;
      await act(async () => {
        retry?.();
        await flushMicrotasks();
      });
      expect(commit).toHaveBeenCalledTimes(2);
      expect(result.current.writeState).toEqual({
        status: 'failed',
        attempt: 2,
      });
    });
  });

  describe('enqueueSequence', () => {
    it('starts at zero before any action is enqueued', () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      expect(result.current.enqueueSequence).toBe(0);
    });

    it('increments to one immediately when enqueue is called, before writeState moves away from idle and before the commit is attempted', () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      const action = makeAction();
      act(() => {
        result.current.enqueue(action);
      });
      expect(result.current.enqueueSequence).toBe(1);
      expect(result.current.writeState).toEqual({
        status: 'idle',
        attempt: 0,
      });
      expect(action.commit).not.toHaveBeenCalled();
    });

    it('increments by exactly one on every subsequent call to enqueue', () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue(makeAction({ message: 'first' }));
      });
      expect(result.current.enqueueSequence).toBe(1);

      act(() => {
        result.current.enqueue(makeAction({ message: 'second' }));
      });
      expect(result.current.enqueueSequence).toBe(2);

      act(() => {
        result.current.enqueue(makeAction({ message: 'third' }));
      });
      expect(result.current.enqueueSequence).toBe(3);
    });

    it('does not increment enqueueSequence for an action that stays on the current project, and still increments for one that does not', () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue(
          makeAction({
            message: 'Creating task — "Follow-up"',
            color: 'blue',
            staysOnCurrentProject: true,
          }),
        );
      });
      expect(result.current.enqueueSequence).toBe(0);

      act(() => {
        result.current.enqueue(makeAction({ message: 'Approved — PR #852' }));
      });
      expect(result.current.enqueueSequence).toBe(1);
    });

    it.each([
      {
        writeOutcome: 'succeeds',
        buildCommit: (): jest.Mock<Promise<void>, []> =>
          jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
      },
      {
        writeOutcome: 'fails with a non-network error',
        buildCommit: (): jest.Mock<Promise<void>, []> =>
          jest
            .fn<Promise<void>, []>()
            .mockRejectedValue(
              new Error('HTTP 422 review cannot be requested'),
            ),
      },
      {
        writeOutcome: 'is held offline because the network is unavailable',
        buildCommit: (): jest.Mock<Promise<void>, []> =>
          jest
            .fn<Promise<void>, []>()
            .mockRejectedValue(new TypeError('Failed to fetch')),
      },
    ])(
      'already carries the incremented value right after enqueue returns, before the undo-grace countdown starts and before the write is attempted, whatever the write later $writeOutcome',
      async ({ buildCommit }) => {
        const { result } = renderHook(() => useConsoleActionQueue());
        const action = makeAction({
          commit: buildCommit(),
          offline: [offlinePayload],
        });

        act(() => {
          result.current.enqueue(action);
        });

        expect(result.current.enqueueSequence).toBe(1);
        expect(action.commit).not.toHaveBeenCalled();
        expect(result.current.pending).toHaveLength(1);

        await act(async () => {
          jest.advanceTimersByTime(5000);
          await flushMicrotasks();
        });

        expect(action.commit).toHaveBeenCalledTimes(1);
        expect(result.current.enqueueSequence).toBe(1);
      },
    );

    it('does not change when the countdown elapses and the write is sent, only when enqueue itself is called again', async () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue(makeAction());
      });
      expect(result.current.enqueueSequence).toBe(1);

      await act(async () => {
        jest.advanceTimersByTime(5000);
        await flushMicrotasks();
      });
      expect(result.current.writeState.status).toBe('succeeded');
      expect(result.current.enqueueSequence).toBe(1);

      act(() => {
        result.current.enqueue(makeAction({ message: 'next action' }));
      });
      expect(result.current.enqueueSequence).toBe(2);
    });

    it('increments again when a new action is enqueued while the previous action is still pending in its undo-grace window', () => {
      const { result } = renderHook(() => useConsoleActionQueue());
      act(() => {
        result.current.enqueue(makeAction({ message: 'first' }));
      });
      expect(result.current.enqueueSequence).toBe(1);

      act(() => {
        jest.advanceTimersByTime(1000);
        result.current.enqueue(makeAction({ message: 'second' }));
      });
      expect(result.current.enqueueSequence).toBe(2);
    });
  });
});

describe('ConsoleActionPartiallySentError', () => {
  it.each([
    {
      causeKind: 'a network TypeError',
      sentStepCount: 1,
      cause: new TypeError('Failed to fetch'),
      expectedMessage: 'Failed to fetch',
    },
    {
      causeKind: 'a host rejection Error',
      sentStepCount: 2,
      cause: new Error('HTTP 500 close refused'),
      expectedMessage: 'HTTP 500 close refused',
    },
    {
      causeKind: 'a string',
      sentStepCount: 1,
      cause: 'status refused',
      expectedMessage: 'status refused',
    },
    {
      causeKind: 'a number',
      sentStepCount: 3,
      cause: 503,
      expectedMessage: '503',
    },
  ])(
    'is an Error carrying the sent step count, the cause and the message of $causeKind',
    ({ sentStepCount, cause, expectedMessage }) => {
      const partiallySentError = new ConsoleActionPartiallySentError(
        sentStepCount,
        cause,
      );

      expect(partiallySentError).toBeInstanceOf(Error);
      expect(partiallySentError).toBeInstanceOf(
        ConsoleActionPartiallySentError,
      );
      expect(partiallySentError).not.toBeInstanceOf(TypeError);
      expect(partiallySentError.sentStepCount).toBe(sentStepCount);
      expect(partiallySentError.cause).toBe(cause);
      expect(partiallySentError.message).toBe(expectedMessage);
    },
  );
});

describe('consoleActionStepsRun', () => {
  const settledRejection = (stepsRun: Promise<void>): Promise<unknown> =>
    stepsRun.then(
      () => null,
      (error: unknown) => error,
    );

  const buildSteps = (
    stepCount: number,
    rejectingStepIndex: number | null,
    stepFailure: unknown,
  ): jest.Mock<Promise<void>, []>[] =>
    Array.from({ length: stepCount }, (_unusedStep, stepIndex) =>
      stepIndex === rejectingStepIndex
        ? jest.fn<Promise<void>, []>().mockRejectedValue(stepFailure)
        : jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    );

  it('starts the second step only after the first step resolves and resolves once every step resolves', async () => {
    let resolveFirstStep: () => void = () => undefined;
    const firstStep = jest.fn<Promise<void>, []>(
      () =>
        new Promise<void>((resolve) => {
          resolveFirstStep = resolve;
        }),
    );
    const secondStep = jest
      .fn<Promise<void>, []>()
      .mockResolvedValue(undefined);

    const stepsRun = consoleActionStepsRun([firstStep, secondStep]);
    await flushMicrotasks();

    expect(firstStep).toHaveBeenCalledTimes(1);
    expect(secondStep).not.toHaveBeenCalled();

    resolveFirstStep();
    await expect(stepsRun).resolves.toBeUndefined();
    expect(secondStep).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      stepCount: 2,
      stepFailure: new TypeError('Failed to fetch'),
      expectedStepCallCounts: [1, 0],
    },
    {
      stepCount: 3,
      stepFailure: new Error('HTTP 500 comment refused'),
      expectedStepCallCounts: [1, 0, 0],
    },
  ])(
    'rejects with the first step error unchanged and runs no later step when the first of $stepCount steps rejects',
    async ({ stepCount, stepFailure, expectedStepCallCounts }) => {
      const steps = buildSteps(stepCount, 0, stepFailure);

      const rejection = await settledRejection(consoleActionStepsRun(steps));

      expect(rejection).toBe(stepFailure);
      expect(steps.map((step) => step.mock.calls.length)).toEqual(
        expectedStepCallCounts,
      );
    },
  );

  it.each([
    {
      stepCount: 2,
      rejectingStepIndex: 1,
      stepFailure: new TypeError('Failed to fetch'),
      expectedSentStepCount: 1,
      expectedStepCallCounts: [1, 1],
    },
    {
      stepCount: 3,
      rejectingStepIndex: 1,
      stepFailure: new Error('HTTP 500 close refused'),
      expectedSentStepCount: 1,
      expectedStepCallCounts: [1, 1, 0],
    },
    {
      stepCount: 3,
      rejectingStepIndex: 2,
      stepFailure: new TypeError('Failed to fetch'),
      expectedSentStepCount: 2,
      expectedStepCallCounts: [1, 1, 1],
    },
  ])(
    'rejects with a partially sent error counting $expectedSentStepCount sent steps and runs no later step when step index $rejectingStepIndex of $stepCount steps rejects',
    async ({
      stepCount,
      rejectingStepIndex,
      stepFailure,
      expectedSentStepCount,
      expectedStepCallCounts,
    }) => {
      const steps = buildSteps(stepCount, rejectingStepIndex, stepFailure);

      const rejection = await settledRejection(consoleActionStepsRun(steps));

      expect(rejection).toBeInstanceOf(ConsoleActionPartiallySentError);
      const partiallySentError = rejection as ConsoleActionPartiallySentError;
      expect(partiallySentError.sentStepCount).toBe(expectedSentStepCount);
      expect(partiallySentError.cause).toBe(stepFailure);
      expect(steps.map((step) => step.mock.calls.length)).toEqual(
        expectedStepCallCounts,
      );
    },
  );

  it.each([
    { stepCount: 2, sentStepCount: 0, expectedStepCallCounts: [1, 1] },
    { stepCount: 2, sentStepCount: 1, expectedStepCallCounts: [0, 1] },
    { stepCount: 3, sentStepCount: 1, expectedStepCallCounts: [0, 1, 1] },
    { stepCount: 3, sentStepCount: 2, expectedStepCallCounts: [0, 0, 1] },
    { stepCount: 2, sentStepCount: 2, expectedStepCallCounts: [0, 0] },
  ])(
    'runs only the steps from index $sentStepCount of $stepCount steps, never an earlier one, and resolves once they resolve',
    async ({ stepCount, sentStepCount, expectedStepCallCounts }) => {
      const steps = buildSteps(stepCount, null, null);

      await expect(
        consoleActionStepsRun(steps, sentStepCount),
      ).resolves.toBeUndefined();

      expect(steps.map((step) => step.mock.calls.length)).toEqual(
        expectedStepCallCounts,
      );
    },
  );

  it('runs the steps in order starting at the index of the sent step count', async () => {
    const stepRunOrder: string[] = [];
    const steps = ['comment', 'close', 'set status'].map(
      (stepName) => async (): Promise<void> => {
        stepRunOrder.push(stepName);
      },
    );

    await consoleActionStepsRun(steps, 1);

    expect(stepRunOrder).toEqual(['close', 'set status']);
  });

  it.each([
    {
      stepCount: 2,
      sentStepCount: 1,
      rejectingStepIndex: 1,
      stepFailure: new Error('HTTP 500 close refused'),
      expectedSentStepCount: 1,
      expectedStepCallCounts: [0, 1],
    },
    {
      stepCount: 2,
      sentStepCount: 1,
      rejectingStepIndex: 1,
      stepFailure: new TypeError('Failed to fetch'),
      expectedSentStepCount: 1,
      expectedStepCallCounts: [0, 1],
    },
    {
      stepCount: 3,
      sentStepCount: 1,
      rejectingStepIndex: 1,
      stepFailure: new Error('HTTP 500 close refused'),
      expectedSentStepCount: 1,
      expectedStepCallCounts: [0, 1, 0],
    },
    {
      stepCount: 3,
      sentStepCount: 1,
      rejectingStepIndex: 2,
      stepFailure: new Error('HTTP 500 status refused'),
      expectedSentStepCount: 2,
      expectedStepCallCounts: [0, 1, 1],
    },
    {
      stepCount: 3,
      sentStepCount: 2,
      rejectingStepIndex: 2,
      stepFailure: new TypeError('Failed to fetch'),
      expectedSentStepCount: 2,
      expectedStepCallCounts: [0, 0, 1],
    },
  ])(
    'rejects with a partially sent error counting $expectedSentStepCount sent steps and runs no earlier or later step when started at index $sentStepCount of $stepCount steps and step index $rejectingStepIndex rejects',
    async ({
      stepCount,
      sentStepCount,
      rejectingStepIndex,
      stepFailure,
      expectedSentStepCount,
      expectedStepCallCounts,
    }) => {
      const steps = buildSteps(stepCount, rejectingStepIndex, stepFailure);

      const rejection = await settledRejection(
        consoleActionStepsRun(steps, sentStepCount),
      );

      expect(rejection).toBeInstanceOf(ConsoleActionPartiallySentError);
      const partiallySentError = rejection as ConsoleActionPartiallySentError;
      expect(partiallySentError.sentStepCount).toBe(expectedSentStepCount);
      expect(partiallySentError.cause).toBe(stepFailure);
      expect(steps.map((step) => step.mock.calls.length)).toEqual(
        expectedStepCallCounts,
      );
    },
  );

  it('rejects with the first step error unchanged when started explicitly at index 0 and the first step rejects', async () => {
    const stepFailure = new Error('HTTP 500 comment refused');
    const steps = buildSteps(2, 0, stepFailure);

    const rejection = await settledRejection(consoleActionStepsRun(steps, 0));

    expect(rejection).toBe(stepFailure);
    expect(steps.map((step) => step.mock.calls.length)).toEqual([1, 0]);
  });
});

describe('useConsoleActionQueue waiting submits', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sends a submit that waited behind an in-flight submit once that submit has committed', async () => {
    const fetchMock = installOperationFetch();
    const { result } = renderHook(() => useConsoleActionQueue());
    let finishAhead: () => void = () => undefined;
    const ahead = makeAction({
      commit: jest.fn<Promise<void>, []>(
        () =>
          new Promise<void>((resolve) => {
            finishAhead = resolve;
          }),
      ),
      offline: [offlinePayload],
    });
    const waiting = makeAction({
      commit: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
      offline: [
        {
          ...offlinePayload,
          apiPath: '/api/waiting',
          requestBody: { ...offlinePayload.requestBody, action: 'waiting' },
        },
      ],
    });

    act(() => {
      result.current.enqueue(ahead);
      result.current.enqueue(waiting);
    });
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/waiting'),
    ).toHaveLength(0);

    await act(async () => {
      finishAhead();
      await flushMicrotasks();
    });
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/waiting'),
    ).toHaveLength(1);
  });

  const waitingDescriptor = (): ConsoleOfflineQueuedAction => ({
    id: 'waiting-comment',
    actionId: 'waiting-comment',
    message: 'Commented — o/r#866',
    color: 'blue',
    enqueuedAt: 1,
    itemUrl: 'https://github.com/o/r/issues/866',
    projectItemId: 'PVTI_2',
    itemNumber: 866,
    repo: 'o/r',
    nameWithOwner: 'o/r',
    isPr: false,
    apiPath: '/api/waiting',
    requestBody: { pjcode: 'acme', action: 'waiting' },
  });

  it('sends a submit that waited behind a held submit once that submit is undone', async () => {
    const fetchMock = installOperationFetch();
    const { result } = renderHook(() => useConsoleActionQueue());
    act(() => {
      result.current.enqueue(makeAction({ offline: [offlinePayload] }));
    });
    await act(async () => {
      await flushMicrotasks();
    });
    await act(async () => {
      await persistConsoleActionAndWait(waitingDescriptor());
    });
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/waiting'),
    ).toHaveLength(0);

    act(() => {
      result.current.undo(result.current.pending[0].id);
    });
    await act(async () => {
      await flushMicrotasks();
    });

    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/waiting'),
    ).toHaveLength(1);
  });

  it('sends a submit that waited behind a rejected submit once that submit is marked failed', async () => {
    const fetchMock = jest.fn(async (url: string) => {
      if (url === '/api/blocker') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'Rejected by the server' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());
    const blocker = makeAction({
      commit: jest
        .fn<Promise<void>, []>()
        .mockRejectedValue(
          new ConsoleOperationRejectedError('Rejected by the server', false),
        ),
      offline: [
        {
          ...offlinePayload,
          apiPath: '/api/blocker',
          requestBody: { ...offlinePayload.requestBody, action: 'blocker' },
        },
      ],
    });
    act(() => {
      result.current.enqueue(blocker);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    await act(async () => {
      await persistConsoleActionAndWait(waitingDescriptor());
    });
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/waiting'),
    ).toHaveLength(0);

    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
    });
    await act(async () => {
      await flushMicrotasks();
    });

    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/waiting'),
    ).toHaveLength(1);
  });

  it('never shows a back-online progress for actions pressed in quick succession while the console stays online', async () => {
    const attempted: string[] = [];
    let releaseFirst: (() => void) | undefined;
    global.fetch = jest.fn(async (url: string) => {
      attempted.push(url);
      if (url === '/api/first') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());

    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'first',
          commit: directCommit('/api/first'),
          offline: [pressedPayload('first', '/api/first')],
        }),
      );
    });
    await passUndoWindow();

    let releaseStoreRead: (() => void) | undefined;
    const realListActions = durableSubmitQueueStore.listActions.bind(
      durableSubmitQueueStore,
    );
    const listActionsSpy = jest
      .spyOn(durableSubmitQueueStore, 'listActions')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseStoreRead = () => {
              listActionsSpy.mockRestore();
              resolve(realListActions());
            };
          }),
      );
    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'second',
          commit: directCommit('/api/second'),
          offline: [pressedPayload('second', '/api/second')],
        }),
      );
    });
    await passUndoWindow();
    const progressWhileReplayReads = result.current.consoleFlushProgress;
    const attemptedWhileReplayReads = [...attempted];

    await act(async () => {
      releaseStoreRead?.();
    });
    await settleAfterRelease();
    await act(async () => {
      releaseFirst?.();
    });
    await settleAfterRelease();

    expect({
      progressWhileReplayReads,
      attemptedWhileReplayReads,
      attempted,
      progressAfter: result.current.consoleFlushProgress,
    }).toEqual({
      progressWhileReplayReads: null,
      attemptedWhileReplayReads: ['/api/first'],
      attempted: ['/api/first', '/api/second'],
      progressAfter: null,
    });
  });

  it('does not send an action still inside its undo window when an earlier action completes and replays the queue', async () => {
    const attempted: string[] = [];
    let releaseFirst: (() => void) | undefined;
    global.fetch = jest.fn(async (url: string) => {
      attempted.push(url);
      if (url === '/api/first') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());

    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'first',
          commit: directCommit('/api/first'),
          offline: [pressedPayload('first', '/api/first')],
        }),
      );
    });
    await passUndoWindow();
    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'second',
          commit: directCommit('/api/second'),
          offline: [pressedPayload('second', '/api/second')],
        }),
      );
    });
    await act(async () => {
      releaseFirst?.();
    });
    await settleAfterRelease();
    const secondId = result.current.pending.find(
      (view) => view.message === 'second',
    )?.id;
    expect(secondId).toBeDefined();

    act(() => {
      result.current.undo(secondId as string);
    });
    await passUndoWindow();

    expect(attempted).toEqual(['/api/first']);
  });

  it('shows the back-online progress while the held actions are sent after a real offline period, sending each once in press order', async () => {
    let consoleReachable = false;
    let holdFirstDelivery = true;
    let releaseFlushedFirst: (() => void) | undefined;
    const delivered: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/connectivity') {
        if (!consoleReachable) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (!consoleReachable) throw new TypeError('Failed to fetch');
      delivered.push(url);
      if (url === '/api/first' && holdFirstDelivery) {
        holdFirstDelivery = false;
        await new Promise<void>((resolve) => {
          releaseFlushedFirst = resolve;
        });
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());

    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'first',
          commit: directCommit('/api/first'),
          offline: [pressedPayload('first', '/api/first')],
        }),
      );
    });
    await passUndoWindow();
    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'second',
          commit: directCommit('/api/second'),
          offline: [pressedPayload('second', '/api/second')],
        }),
      );
    });
    await passUndoWindow();

    consoleReachable = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await settleAfterRelease();
    const progressDuringSend = result.current.consoleFlushProgress;
    const deliveredDuringSend = [...delivered];

    await act(async () => {
      releaseFlushedFirst?.();
    });
    await settleAfterRelease();

    expect({
      progressDuringSendIsShown: progressDuringSend !== null,
      deliveredDuringSend,
      deliveredAll: delivered,
    }).toEqual({
      progressDuringSendIsShown: true,
      deliveredDuringSend: ['/api/first'],
      deliveredAll: ['/api/first', '/api/second'],
    });
  });

  it('does not count or relabel an action pressed while the reconnect drain is still sending as back-online progress', async () => {
    let consoleReachable = false;
    let releaseFlushedFirst: (() => void) | undefined;
    const firstDeliveryReleased = new Promise<void>((resolve) => {
      releaseFlushedFirst = resolve;
    });
    const delivered: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/connectivity') {
        if (!consoleReachable) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (!consoleReachable) throw new TypeError('Failed to fetch');
      if (!delivered.includes(url)) delivered.push(url);
      if (url === '/api/first') await firstDeliveryReleased;
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());

    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'first',
          commit: directCommit('/api/first'),
          offline: [pressedPayload('first', '/api/first')],
        }),
      );
    });
    await passUndoWindow();
    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'second',
          commit: directCommit('/api/second'),
          offline: [pressedPayload('second', '/api/second')],
        }),
      );
    });
    await passUndoWindow();

    consoleReachable = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await settleAfterRelease();
    const progressOfReconnectDrain = result.current.consoleFlushProgress;

    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'third',
          commit: directCommit('/api/third'),
          offline: [pressedPayload('third', '/api/third')],
        }),
      );
    });
    await passUndoWindow();
    const progressWhilePressedAfterReconnect =
      result.current.consoleFlushProgress;

    await act(async () => {
      releaseFlushedFirst?.();
    });
    await settleAfterRelease();

    expect({
      progressOfReconnectDrain,
      progressWhilePressedAfterReconnect,
      delivered,
    }).toEqual({
      progressOfReconnectDrain: { sent: 0, total: 2, kind: 'reconnected' },
      progressWhilePressedAfterReconnect: {
        sent: 0,
        total: 2,
        kind: 'reconnected',
      },
      delivered: ['/api/first', '/api/second', '/api/third'],
    });
  });

  it('does not label a replay as back-online progress when the reconnect drain went offline before the console is reachable again', async () => {
    let probeReachable = false;
    let firstDeliveryFails = true;
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/connectivity') {
        if (!probeReachable) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (url === '/api/first' && firstDeliveryFails) {
        throw new TypeError('Failed to fetch');
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleActionQueue());

    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'first',
          commit: directCommit('/api/first'),
          offline: [pressedPayload('first', '/api/first')],
        }),
      );
    });
    await passUndoWindow();
    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'second',
          commit: directCommit('/api/second'),
          offline: [pressedPayload('second', '/api/second')],
        }),
      );
    });
    await passUndoWindow();

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await settleAfterRelease();
    expect(result.current.consoleOnline).toBe(false);

    probeReachable = false;
    let releaseStoreRead: (() => void) | undefined;
    const realListActions = durableSubmitQueueStore.listActions.bind(
      durableSubmitQueueStore,
    );
    const listActionsSpy = jest
      .spyOn(durableSubmitQueueStore, 'listActions')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseStoreRead = () => {
              listActionsSpy.mockRestore();
              resolve(realListActions());
            };
          }),
      );
    try {
      await act(async () => {
        window.dispatchEvent(new Event('online'));
      });
      await settleAfterRelease();
      const progressWhileStillUnreachable = result.current.consoleFlushProgress;

      firstDeliveryFails = false;
      await act(async () => {
        releaseStoreRead?.();
      });
      await settleAfterRelease();

      expect(progressWhileStillUnreachable).toBeNull();
    } finally {
      listActionsSpy.mockRestore();
    }
  });

  it('shows a neutral progress for actions left from a previous page load that are sent at mount without an observed offline period', async () => {
    setPersistedConsoleActionsForStory([
      {
        id: 'previous',
        actionId: 'previous',
        message: 'previous',
        color: 'green',
        enqueuedAt: 1,
        ...pressedPayload('previous', '/api/review'),
      },
    ]);
    let releaseSend: (() => void) | undefined;
    global.fetch = jest.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleActionQueue());
    await settleAfterRelease();
    const progressDuringSend = result.current.consoleFlushProgress;

    await act(async () => {
      releaseSend?.();
    });
    await settleAfterRelease();

    expect({
      progressDuringSend,
      progressAfter: result.current.consoleFlushProgress,
    }).toEqual({
      progressDuringSend: { sent: 0, total: 1, kind: 'previousLoad' },
      progressAfter: null,
    });
  });
});

describe('useConsoleActionQueue persistence and replay ordering', () => {
  it('sends a reorder operation only once when its durable save fails during replay', async () => {
    const reorderActionId = 'reorder-save-failure';
    const previousAction = {
      id: 'reorder-previous',
      actionId: 'reorder-previous',
      message: 'previous reorder',
      color: 'green' as const,
      enqueuedAt: 1,
      ...pressedPayload('previous', '/api/reorderstory'),
    };
    await persistConsoleActionAndWait(previousAction);
    let releasePreviousRequest!: () => void;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/reorderstory') {
        const body = JSON.parse(String(init?.body)) as { actionId?: string };
        if (body.actionId === previousAction.id) {
          await new Promise<void>((resolve) => {
            releasePreviousRequest = resolve;
          });
        }
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const saveFailure = new Error('device save failed');
    jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockRejectedValueOnce(saveFailure);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settleAfterRelease();
    act(() => {
      result.current.enqueue(
        makeAction({
          message: 'reorder operation',
          commitWithActionId: (_sentStepCount, actionId) =>
            fetch('/api/reorderstory', {
              method: 'POST',
              body: JSON.stringify({ actionId }),
            }).then(() => undefined),
          offline: [
            {
              ...pressedPayload('reorder', '/api/reorderstory'),
              id: reorderActionId,
              requestBody: { pjcode: 'acme', actionId: reorderActionId },
            },
          ],
        }),
      );
    });
    await act(async () => {
      await flushMicrotasks();
    });
    releasePreviousRequest();
    await settleAfterRelease();

    const reorderRequests = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === '/api/reorderstory' &&
        JSON.parse(String(init?.body)).actionId === reorderActionId,
    );
    expect(reorderRequests).toHaveLength(1);
  });
});

describe('client diagnostics flush triggers in the console action queue', () => {
  test('flushes client diagnostics on mount and when the window comes online', () => {
    const flushMock = flushClientDiagnostics as unknown as jest.Mock;
    flushMock.mockClear();
    const { unmount } = renderHook(() => useConsoleActionQueue());
    expect(flushMock).toHaveBeenCalled();
    flushMock.mockClear();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(flushMock).toHaveBeenCalled();
    unmount();
  });
});

describe('client diagnostics reconnect flush in the console action queue', () => {
  test('flushes client diagnostics when the connectivity hook reports online', () => {
    const flushMock = flushClientDiagnostics as unknown as jest.Mock;
    flushMock.mockClear();
    const { unmount } = renderHook(() => useConsoleActionQueue());
    flushMock.mockClear();
    act(() => {
      mockConnectivityOptions.onOnline?.();
    });
    expect(flushMock).toHaveBeenCalled();
    unmount();
  });
});

it('surfaces a stored listActions rejection from console action hydration', async () => {
  jest.resetModules();
  const failure = new Error('stored queue unavailable');
  jest.doMock('../lib/durableSubmitQueueStore', () => {
    const actual = jest.requireActual('../lib/durableSubmitQueueStore');
    return {
      ...actual,
      durableSubmitQueueStore: {
        ...actual.durableSubmitQueueStore,
        listActions: jest.fn().mockRejectedValue(failure),
      },
    };
  });

  try {
    await jest.isolateModulesAsync(async () => {
      const { hydrateConsoleActionQueue } =
        await import('./consoleActionDelivery');
      await expect(hydrateConsoleActionQueue()).rejects.toBe(failure);
    });
  } finally {
    jest.dontMock('../lib/durableSubmitQueueStore');
  }
});
