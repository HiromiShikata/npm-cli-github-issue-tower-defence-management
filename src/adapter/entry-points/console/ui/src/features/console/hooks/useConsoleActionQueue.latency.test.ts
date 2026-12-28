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

  it('surfaces a failed server action and does not classify it as offline retry', async () => {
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
    expect(loadPersistedConsoleActions()).toEqual([
      expect.objectContaining({
        id: queued.id,
        failedReason: 'GitHub write rejected',
      }),
    ]);
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('keeps an accepted action visible until status settles and then shows its failure', async () => {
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
      expect(result.current.consoleQueuedSubmits).toEqual([
        expect.objectContaining({ id: queued.id }),
      ]);
      expect(result.current.consoleFailedSubmits).toEqual([]);

      releaseStatus();
      await waitFor(() => {
        expect(result.current.consoleQueuedSubmits).toEqual([]);
        expect(result.current.consoleFailedSubmits).toEqual([
          expect.objectContaining({
            id: queued.id,
            failedReason: 'GitHub write rejected',
          }),
        ]);
      });
    } finally {
      releaseStatus();
      unmount();
      removePersistedConsoleAction(queued.id, 'discarded');
    }
  });
});
