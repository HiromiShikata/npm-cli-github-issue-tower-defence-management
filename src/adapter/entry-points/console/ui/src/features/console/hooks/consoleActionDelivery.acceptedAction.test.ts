import 'fake-indexeddb/auto';

import { setImmediate as realSetImmediate } from 'node:timers';

import {
  deliverPersistedConsoleAction,
  loadPersistedConsoleActions,
  loadUnsettledConsoleActions,
  persistConsoleActionAndWait,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const action = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: 'close issue',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/example/repo/issues/1',
  projectItemId: 'PVTI_1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'example/repo',
  isPr: false,
  apiPath: '/api/triage',
  requestBody: {
    pjcode: 'example',
    action: 'close',
    issueUrl: 'https://github.com/example/repo/issues/1',
    projectItemId: 'PVTI_1',
  },
});

const response = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  }) as Response;

const overlay = (ts: number): void => {
  localStorage.setItem(
    'pv_overlay_example',
    JSON.stringify({
      PVTI_1: { ts, mode: 'prs', done: true },
    }),
  );
};

const readOverlay = (): { PVTI_1: { ts: number } } =>
  JSON.parse(localStorage.getItem('pv_overlay_example') ?? '{}') as {
    PVTI_1: { ts: number };
  };

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
};

beforeEach(() => {
  jest.useFakeTimers({ now: 1000 });
  localStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  localStorage.clear();
});

describe('accepted console actions', () => {
  it('keeps an accepted action unsettled until completion and stamps its finish time', async () => {
    overlay(900);
    let resolveStatus!: (value: Response) => void;
    const statusRequested = new Promise<void>((resolve) => {
      resolveStatus = (value) => {
        jest.setSystemTime(3000);
        statusResponse = value;
        resolve();
      };
    });
    let statusResponse: Response | undefined;
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/triage')
        return response({ state: 'in_progress', actionId: 'accepted-1' });
      if (url === '/api/actionstatus') {
        await statusRequested;
        return statusResponse as Response;
      }
      return response({ ok: true });
    }) as unknown as typeof fetch;

    const queued = action('accepted-1');
    await persistConsoleActionAndWait(queued);
    const delivery = deliverPersistedConsoleAction(queued);
    await settle();
    expect(loadUnsettledConsoleActions()).toEqual([
      expect.objectContaining({ id: queued.id }),
    ]);
    resolveStatus(
      response({ ok: true, state: 'completed', result: { ok: true } }),
    );
    await settle();
    await expect(delivery).resolves.toEqual({ ok: true });
    await whenPersistedWritesSettled();

    expect(loadPersistedConsoleActions()).toEqual([]);
    expect(readOverlay().PVTI_1.ts).toBe(3000);
  });

  it('keeps an accepted action failed and leaves its overlay timestamp unchanged when completion fails', async () => {
    overlay(900);
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/triage')
        return response({
          state: 'in_progress',
          actionId: 'accepted-failed-1',
        });
      if (url === '/api/actionstatus') {
        return response({
          ok: true,
          state: 'failed',
          statusCode: 500,
          error: 'close failed',
        });
      }
      return response({ ok: true });
    }) as unknown as typeof fetch;

    const queued = action('accepted-failed-1');
    await persistConsoleActionAndWait(queued);
    await expect(deliverPersistedConsoleAction(queued)).rejects.toThrow(
      'close failed',
    );
    await whenPersistedWritesSettled();

    expect(loadPersistedConsoleActions()).toEqual([
      expect.objectContaining({ id: queued.id, failedReason: 'close failed' }),
    ]);
    expect(readOverlay().PVTI_1.ts).toBe(900);
  });
});
