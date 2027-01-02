import 'fake-indexeddb/auto';

import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import {
  flushPersistedConsoleActions,
  persistConsoleActionAndWait,
  savePersistedConsoleActions,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const action = (
  id: string,
  maximumPreparingIssuesCount: number,
  pjcode = 'acme',
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: 'Save project settings',
  color: 'blue',
  enqueuedAt: Date.now(),
  itemUrl: '',
  projectItemId: `project-settings:${pjcode}`,
  itemNumber: 0,
  itemTitle: null,
  repo: '',
  nameWithOwner: '',
  isPr: false,
  apiPath: '/api/projectsettings',
  requestBody: { actionId: id, pjcode, maximumPreparingIssuesCount },
});

beforeEach(async () => {
  localStorage.clear();
  await whenPersistedWritesSettled();
});
afterEach(() => {
  jest.restoreAllMocks();
  localStorage.clear();
});

describe('project settings action delivery', () => {
  test('replaces an unsent older save with the newer value', async () => {
    const first = action('settings-first', 4);
    const second = action('settings-second', 5);
    const requests: Record<string, unknown>[] = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    await persistConsoleActionAndWait(first);
    await persistConsoleActionAndWait(second);
    await flushPersistedConsoleActions();
    expect(requests).toEqual([second.requestBody]);
  });

  test('does not send a newer save until the older in-flight request settles', async () => {
    const first = action('settings-in-flight-first', 4);
    const second = action('settings-in-flight-second', 5);
    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const requests: Record<string, unknown>[] = [];
    let serverMaximumPreparingIssuesCount: number | undefined;
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      if (body.actionId === first.id) await firstResponse;
      serverMaximumPreparingIssuesCount = Number(
        body.maximumPreparingIssuesCount,
      );
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    await persistConsoleActionAndWait(first);
    const flushing = flushPersistedConsoleActions();
    for (let i = 0; i < 200 && requests.length === 0; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(requests).toEqual([first.requestBody]);
    await persistConsoleActionAndWait(second);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests).toEqual([first.requestBody]);
    releaseFirst();
    await flushing;
    expect(requests).toEqual([first.requestBody, second.requestBody]);
    expect(serverMaximumPreparingIssuesCount).toBe(5);
  });

  test('does not send an older unsent save while a flush is running after a newer save replaces it', async () => {
    const blocker = action('settings-flush-blocker', 9, 'beta');
    const older = action('settings-flush-unsent-older', 4);
    const newer = action('settings-flush-unsent-newer', 5);
    const requests: Record<string, unknown>[] = [];
    let resolveBlockerStarted!: () => void;
    const blockerStarted = new Promise<void>((resolve) => {
      resolveBlockerStarted = resolve;
    });
    let releaseBlocker!: () => void;
    const blockerResponse = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      if (body.actionId === blocker.id) {
        resolveBlockerStarted();
        await blockerResponse;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    await persistConsoleActionAndWait(blocker);
    const flushing = flushPersistedConsoleActions();
    await blockerStarted;
    await persistConsoleActionAndWait(older);
    await persistConsoleActionAndWait(newer);
    expect(requests).toEqual([blocker.requestBody]);
    releaseBlocker();
    await flushing;
    expect(requests).toEqual([blocker.requestBody, newer.requestBody]);
  });

  test('sends only the newer save after the older connection times out', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const first = action('settings-hanging-first', 4);
      const second = action('settings-hanging-second', 5);
      const requests: Record<string, unknown>[] = [];
      global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push(body);
        if (body.actionId === first.id) return new Promise<Response>(() => {});
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }) as unknown as typeof fetch;
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: true,
      });
      const { setImmediate: realSetImmediate } =
        jest.requireActual<typeof import('node:timers')>('node:timers');
      const waitUntilRequested = async (id: string): Promise<void> => {
        for (let attempt = 0; attempt < 1000; attempt++) {
          if (requests.some((body) => body.actionId === id)) return;
          await new Promise<void>((resolve) => realSetImmediate(resolve));
        }
        throw new Error(`request ${id} was never sent`);
      };
      await persistConsoleActionAndWait(first);
      void flushPersistedConsoleActions();
      await waitUntilRequested(first.id);
      await persistConsoleActionAndWait(second);
      for (let attempt = 0; attempt < 100; attempt++) {
        jest.advanceTimersByTime(1000);
        if (requests.some((body) => body.actionId === second.id)) break;
        await new Promise<void>((resolve) => realSetImmediate(resolve));
      }
      await waitUntilRequested(second.id);
      const actionIds = requests.map((body) => body.actionId);
      const secondIndex = actionIds.indexOf(second.id);
      expect(secondIndex).toBeGreaterThan(actionIds.lastIndexOf(first.id));
      expect(requests[secondIndex]).toEqual(second.requestBody);
      expect(actionIds.slice(secondIndex + 1)).not.toContain(first.id);
    } finally {
      jest.useRealTimers();
    }
  });

  test('keeps the older save queued and delivers it when the newer durable write fails', async () => {
    const older = action('settings-failed-newer-older', 4);
    const newer = action('settings-failed-newer-newer', 5);
    const requests: Record<string, unknown>[] = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    let releaseOlderWrite!: () => void;
    const olderWrite = new Promise<void>((resolve) => {
      releaseOlderWrite = resolve;
    });
    const realPutAction = durableSubmitQueueStore.putAction.bind(
      durableSubmitQueueStore,
    );
    jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockImplementation(async (queuedAction) => {
        if (queuedAction.id === older.id) {
          await olderWrite;
        }
        if (queuedAction.id === newer.id) {
          throw new Error('IndexedDB unavailable');
        }
        await realPutAction(queuedAction);
      });
    const olderPersistence = persistConsoleActionAndWait(older);
    await Promise.resolve();
    await expect(persistConsoleActionAndWait(newer)).rejects.toThrow(
      'IndexedDB unavailable',
    );
    const queuedIdsBeforeOlderWriteSettles = (
      await durableSubmitQueueStore.listActions()
    ).map((queuedAction) => queuedAction.id);
    releaseOlderWrite();
    await olderPersistence;
    expect(queuedIdsBeforeOlderWriteSettles).toContain(older.id);
    await flushPersistedConsoleActions();
    expect(requests).toEqual([older.requestBody]);
  });

  test('flush refreshes actions stored by another writer after the persisted list was loaded', async () => {
    const loaded = action('settings-flush-loaded', 4);
    const writtenByAnotherWriter = action('settings-flush-another-writer', 5);
    const requests: Record<string, unknown>[] = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    await persistConsoleActionAndWait(loaded);
    savePersistedConsoleActions([loaded]);
    await durableSubmitQueueStore.putAction(writtenByAnotherWriter);
    savePersistedConsoleActions([loaded]);
    await flushPersistedConsoleActions();
    expect(requests).toContainEqual(writtenByAnotherWriter.requestBody);
  });
});
