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

const okResponse = {
  ok: true,
  status: 200,
  json: async () => ({ ok: true }),
};

describe('consoleActionDelivery persisted flush browser online gate', () => {
  let originalFetch: typeof fetch;
  let originalOnlineDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    localStorage.clear();
    originalFetch = global.fetch;
    originalOnlineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine',
    );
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

  it.each([
    {
      name: 'keeps a queued submit when navigator.onLine is false',
      online: false,
      expectedOutcome: 'offline',
      expectedStoredActions: [expect.objectContaining({ id: 'a' })],
      expectedFetchCalls: 0,
    },
    {
      name: 'drains a queued submit when navigator.onLine is true',
      online: true,
      expectedOutcome: 'drained',
      expectedStoredActions: [],
      expectedFetchCalls: 1,
    },
  ])(
    '$name',
    async ({
      online,
      expectedOutcome,
      expectedStoredActions,
      expectedFetchCalls,
    }) => {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: online,
      });
      persistConsoleAction(makeAction('a'));
      const fetchMock = jest.fn(async () => okResponse);
      global.fetch = fetchMock as unknown as typeof fetch;

      expect(await flushPersistedConsoleActions()).toBe(expectedOutcome);
      expect(fetchMock).toHaveBeenCalledTimes(expectedFetchCalls);
      const storedActions = loadPersistedConsoleActions();
      expect(storedActions).toEqual(expectedStoredActions);
      expect(storedActions).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ failedReason: expect.anything() }),
        ]),
      );
    },
  );
});
