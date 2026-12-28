import 'fake-indexeddb/auto';

import { act, renderHook, waitFor } from '@testing-library/react';

import {
  deliverPersistedConsoleAction,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
} from './consoleActionDelivery';
import {
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

const action = (actionId: string): ConsoleOfflineQueuedAction => ({
  id: actionId,
  actionId,
  message: 'close issue',
  color: 'green',
  enqueuedAt: Date.now(),
  itemUrl: 'https://github.com/acme/repo/issues/1',
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'acme/repo',
  isPr: false,
  apiPath: '/api/triage',
  requestBody: {
    pjcode: 'acme',
    action: 'close',
    issueUrl: 'https://github.com/acme/repo/issues/1',
    projectItemId: 'item-1',
    actionId,
  },
});

const response = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  }) as Response;

const liveAction = (
  actionId: string,
  itemUrl: string,
  projectItemId: string,
  allowConcurrentCommit = false,
): Parameters<ReturnType<typeof useConsoleActionQueue>['enqueue']>[0] => ({
  message: actionId,
  color: 'green',
  advance: jest.fn(),
  commit: jest.fn(async () => {
    await fetch('/api/triage', {
      method: 'POST',
      body: JSON.stringify({ actionId }),
    });
  }),
  allowConcurrentCommit,
  offline: [
    {
      ...action(actionId),
      itemUrl,
      projectItemId,
      requestBody: {
        actionId,
        issueUrl: itemUrl,
        projectItemId,
      },
    },
  ],
});

describe('console action queue latency contract', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it.each([
    '/api/review',
    '/api/triage',
    '/api/intmux',
    '/api/comment',
    '/api/createissue',
    '/api/renameissue',
    '/api/deleteallcomments',
    '/api/setdependedissueurl',
    '/api/addstory',
    '/api/deletestory',
    '/api/renamestory',
    '/api/reorderstory',
    '/api/sortstoriesbycolor',
    '/api/storycolor',
    '/api/storydescription',
  ])(
    'sends acceptsInProgress for $0 when replaying an action',
    async (apiPath) => {
      const queued = {
        ...action(`accepted-${apiPath.slice('/api/'.length)}`),
        apiPath,
        requestBody: {
          pjcode: 'acme',
          issueUrl: 'https://github.com/acme/repo/issues/1',
          url: 'https://github.com/acme/repo/issues/1',
          projectItemId: 'item-1',
        },
      };
      global.fetch = jest.fn((_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body).toMatchObject({
          actionId: queued.id,
          acceptsInProgress: true,
        });
        return Promise.resolve(response({ ok: true }));
      }) as unknown as typeof fetch;

      await persistConsoleActionAndWait(queued);
      await expect(deliverPersistedConsoleAction(queued)).resolves.toEqual({
        ok: true,
      });
      expect(loadPersistedConsoleActions()).toEqual([]);
    },
  );

  it('keeps an online queue-order hold out of the offline state while an earlier send is slow', async () => {
    const earlier = action('earlier-slow-send');
    const queued = action('online-queue-order-hold');
    const sendTimes: number[] = [];
    let releaseEarlier: () => void = () => undefined;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url !== '/api/triage')
        return Promise.reject(new Error(`unexpected request: ${url}`));
      sendTimes.push(Date.now());
      const actionId = (JSON.parse(String(init?.body)) as { actionId: string })
        .actionId;
      if (actionId === earlier.id) {
        return new Promise<Response>((resolve) => {
          releaseEarlier = () =>
            resolve(response({ ok: true, state: 'completed' }));
        });
      }
      return Promise.resolve(response({ ok: true, state: 'completed' }));
    }) as unknown as typeof fetch;

    await persistConsoleActionAndWait(earlier);
    const earlierDelivery = deliverPersistedConsoleAction(earlier);
    await Promise.resolve();
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    const outcomes: string[] = [];
    try {
      await act(async () => {
        result.current.enqueue({
          message: 'queue-order hold',
          color: 'green',
          advance: jest.fn(),
          commit: jest.fn().mockResolvedValue(undefined),
          onUncommitted: (outcome) => outcomes.push(outcome.status),
          offline: [{ ...queued, itemTitle: null }],
        });
        await Promise.resolve();
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 50));

      expect(sendTimes[0] - earlier.enqueuedAt).toBeLessThanOrEqual(1000);
      expect(outcomes).not.toContain('held_offline');
      expect(result.current.writeState.status).not.toBe('offline');
    } finally {
      releaseEarlier();
      await earlierDelivery.catch(() => undefined);
      unmount();
      removePersistedConsoleAction(earlier.id, 'discarded');
      removePersistedConsoleAction(queued.id, 'discarded');
    }
  });

  it('removes an accepted action from the persisted queue before its write fails', async () => {
    const queued = action('failed-server-action');
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/triage')
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: queued.id }),
        );
      if (url === '/api/actionstatus')
        return Promise.resolve(
          response({
            ok: true,
            state: 'failed',
            error: 'GitHub write rejected',
          }),
        );
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }) as unknown as typeof fetch;

    await persistConsoleActionAndWait(queued);
    const outcome = await flushPersistedConsoleActions();

    expect(outcome).toBe('drained');
    expect(loadPersistedConsoleActions()).toEqual([]);
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('sends another item immediately while the first item remains in its undo window', async () => {
    const fetchMock = jest.fn((_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(response({ ok: true, actionId: body.actionId }));
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    try {
      await act(async () => {
        result.current.enqueue(
          liveAction(
            'item-a-held',
            'https://github.com/acme/repo/issues/1',
            'item-a',
          ),
        );
        result.current.enqueue(
          liveAction(
            'item-b-immediate',
            'https://github.com/acme/repo/issues/2',
            'item-b',
            true,
          ),
        );
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.pending).toHaveLength(2));
      await act(async () => {
        result.current.dismiss(result.current.pending[1].id);
        await Promise.resolve();
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(
        (
          JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<
            string,
            unknown
          >
        ).actionId,
      ).toBe('item-b-immediate');
      expect(result.current.writeState.status).not.toBe('offline');
    } finally {
      for (const entry of result.current.pending) result.current.undo(entry.id);
      unmount();
    }
  });

  it('does not send a same-item action before the earlier held action', async () => {
    const fetchMock = jest.fn(() => Promise.resolve(response({ ok: true })));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    try {
      await act(async () => {
        result.current.enqueue(
          liveAction(
            'same-item-held',
            'https://github.com/acme/repo/issues/3',
            'item-c',
          ),
        );
        result.current.enqueue(
          liveAction(
            'same-item-later',
            'https://github.com/acme/repo/issues/3',
            'item-c',
          ),
        );
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.pending).toHaveLength(2));
      await act(async () => {
        result.current.dismiss(result.current.pending[1].id);
        await Promise.resolve();
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.current.writeState.status).not.toBe('offline');
    } finally {
      for (const entry of result.current.pending) result.current.undo(entry.id);
      unmount();
    }
  });

  it('removes an accepted action at acceptance and shows a failed background write', async () => {
    const queued = action('visible-in-progress-action');
    let releaseStatus: () => void = () => undefined;
    const pendingStatus = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/triage') {
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: queued.id }),
        );
      }
      if (url === '/api/actionstatus') {
        return pendingStatus.then(() =>
          response({
            ok: true,
            state: 'failed',
            error: 'GitHub write rejected',
          }),
        );
      }
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }) as unknown as typeof fetch;

    await persistConsoleActionAndWait(queued);
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    try {
      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/actionstatus',
          expect.any(Object),
        );
      });
      expect(result.current.consoleQueuedSubmits).toEqual([]);
      expect(result.current.consoleFailedSubmits).toEqual([]);

      releaseStatus();
      await waitFor(() => {
        expect(result.current.consoleFailedSubmits).toEqual([
          {
            id: queued.id,
            actionId: queued.actionId,
            message: queued.message,
            color: queued.color,
            enqueuedAt: queued.enqueuedAt,
            itemUrl: queued.itemUrl,
            projectItemId: queued.projectItemId,
            itemNumber: queued.itemNumber,
            repo: queued.repo,
            nameWithOwner: queued.nameWithOwner,
            isPr: queued.isPr,
            apiPath: queued.apiPath,
            requestBody: queued.requestBody,
            failedReason: 'GitHub write rejected',
          },
        ]);
      });
    } finally {
      releaseStatus();
      unmount();
      removePersistedConsoleAction(queued.id, 'discarded');
    }
  });

  it('restores a failed accepted action after reopening without showing it as queued', async () => {
    const queued = action('reopened-failed-background-action');
    let releaseStatus: () => void = () => undefined;
    const pendingStatus = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/triage')
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: queued.id }),
        );
      if (url === '/api/actionstatus')
        return pendingStatus.then(() =>
          response({
            ok: true,
            state: 'failed',
            error: 'GitHub write rejected after reopening',
          }),
        );
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }) as unknown as typeof fetch;

    await persistConsoleActionAndWait(queued);
    const first = renderHook(() => useConsoleActionQueue());
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/actionstatus',
        expect.any(Object),
      );
    });
    first.unmount();

    const reopened = renderHook(() => useConsoleActionQueue());
    try {
      await waitFor(() => {
        expect(reopened.result.current.consoleQueuedSubmits).toEqual([]);
        expect(reopened.result.current.consoleFailedSubmits).toEqual([]);
      });
      releaseStatus();
      await waitFor(() => {
        expect(reopened.result.current.consoleFailedSubmits).toEqual([
          expect.objectContaining({
            id: queued.id,
            failedReason: 'GitHub write rejected after reopening',
          }),
        ]);
        expect(reopened.result.current.consoleQueuedSubmits).toEqual([]);
      });
    } finally {
      releaseStatus();
      reopened.unmount();
      removePersistedConsoleAction(queued.id, 'discarded');
    }
  });

  it('sends a second same-item action after first acceptance without waiting for the first write', async () => {
    let releaseStatus: () => void = () => undefined;
    const pendingStatus = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    const sentActionIds: string[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        actionId: string;
      };
      if (url === '/api/triage') {
        sentActionIds.push(body.actionId);
        return Promise.resolve(
          response({ ok: true, state: 'in_progress', actionId: body.actionId }),
        );
      }
      if (url === '/api/actionstatus') {
        return pendingStatus.then(() =>
          response({
            ok: true,
            state: 'completed',
            statusCode: 200,
            result: { ok: true },
          }),
        );
      }
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }) as unknown as typeof fetch;
    const { result, unmount } = renderHook(() => useConsoleActionQueue());
    try {
      await act(async () => {
        result.current.enqueue(
          liveAction(
            'same-item-first-accepted',
            'https://github.com/acme/repo/issues/4',
            'item-d',
          ),
        );
        result.current.enqueue(
          liveAction(
            'same-item-second-after-acceptance',
            'https://github.com/acme/repo/issues/4',
            'item-d',
          ),
        );
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.pending).toHaveLength(2));
      const firstPendingId = result.current.pending[0].id;
      const secondPendingId = result.current.pending[1].id;
      await act(async () => {
        result.current.dismiss(firstPendingId);
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(sentActionIds).toEqual(['same-item-first-accepted']),
      );
      await act(async () => {
        result.current.dismiss(secondPendingId);
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(sentActionIds).toEqual([
          'same-item-first-accepted',
          'same-item-second-after-acceptance',
        ]),
      );
    } finally {
      releaseStatus();
      for (const entry of result.current.pending) result.current.undo(entry.id);
      unmount();
    }
  });
});
