import 'fake-indexeddb/auto';

import {
  flushPersistedConsoleActions,
  persistConsoleActionAndWait,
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
});
