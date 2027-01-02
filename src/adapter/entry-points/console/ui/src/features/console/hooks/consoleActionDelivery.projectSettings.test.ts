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
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: 'Save project settings',
  color: 'blue',
  enqueuedAt: Date.now(),
  itemUrl: '',
  projectItemId: 'project-settings:acme',
  itemNumber: 0,
  itemTitle: null,
  repo: '',
  nameWithOwner: '',
  isPr: false,
  apiPath: '/api/projectsettings',
  requestBody: { actionId: id, pjcode: 'acme', maximumPreparingIssuesCount },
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

  test('sends the newer value after an older save already in flight completes', async () => {
    const first = action('settings-in-flight-first', 4);
    const second = action('settings-in-flight-second', 5);
    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const requests: Record<string, unknown>[] = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      if (body.actionId === first.id) await firstResponse;
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    await persistConsoleActionAndWait(first);
    const flushing = flushPersistedConsoleActions();
    await Promise.resolve();
    await persistConsoleActionAndWait(second);
    releaseFirst();
    await flushing;
    expect(requests).toEqual([first.requestBody, second.requestBody]);
  });

  test('sends a newer save even when the older connection never answers', async () => {
    jest.useFakeTimers();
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
    await persistConsoleActionAndWait(first);
    void flushPersistedConsoleActions();
    await Promise.resolve();
    await persistConsoleActionAndWait(second);
    jest.advanceTimersByTime(2000);
    await Promise.resolve();
    await Promise.resolve();
    expect(requests).toContainEqual(second.requestBody);
    jest.useRealTimers();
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
