import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import {
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  persistConsoleAction,
  removePersistedConsoleAction,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const makeAction = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `message-${id}`,
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/owner/repo/issues/1',
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: `/api/${id}`,
  requestBody: { pjcode: 'pj', url: 'https://github.com/owner/repo/issues/1' },
});

describe('persisted console action delivery with navigator.onLine false', () => {
  let originalFetch: typeof fetch;
  let originalOnlineDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalFetch = global.fetch;
    originalOnlineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine',
    );
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalOnlineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnlineDescriptor);
    } else {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: true,
      });
    }
  });

  it('delivers a persisted submit when the server answers', async () => {
    const action = makeAction('online-flag-success');
    persistConsoleAction(action);
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(flushPersistedConsoleActions()).resolves.toBe('drained');
    const requestedUrls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(requestedUrls.filter((url) => url === action.apiPath)).toHaveLength(
      1,
    );
    expect(loadPersistedConsoleActions()).toEqual([]);
  });

  it('does not send a persisted submit while the browser reports offline and the server does not answer the probe', async () => {
    const action = makeAction('online-flag-unreachable');
    persistConsoleAction(action);
    const fetchMock = jest
      .fn()
      .mockRejectedValue(new TypeError('fetch failed'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(flushPersistedConsoleActions()).resolves.toBe('offline');
    const requestedUrls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(requestedUrls).not.toContain(action.apiPath);
    expect(loadPersistedConsoleActions()).toEqual([
      expect.objectContaining({ id: action.id }),
    ]);
    removePersistedConsoleAction(action.id);
  });

  it('keeps a persisted submit queued when the fetch fails', async () => {
    const action = makeAction('online-flag-failure');
    persistConsoleAction(action);
    const fetchMock = jest
      .fn()
      .mockRejectedValue(new TypeError('fetch failed'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(flushPersistedConsoleActions()).resolves.toBe('offline');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(loadPersistedConsoleActions()).toEqual([
      expect.objectContaining({ id: action.id }),
    ]);
    removePersistedConsoleAction(action.id);
  });
});
