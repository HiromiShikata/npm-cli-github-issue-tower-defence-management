import { setImmediate as realSetImmediate } from 'node:timers';
import type {
  ConsoleActionQueue,
  ConsoleOfflineQueuedAction,
} from './useConsoleActionQueue';

jest.resetModules();
jest.doMock('../lib/clientDiagnosticsTransport', () => ({
  sendClientDiagnostics: jest.fn(() => Promise.resolve()),
}));
jest.doMock('../lib/clientDiagnostics', () => ({
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
  recordClientDiagnostic: jest.fn(),
}));
jest.doMock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));
const { act, renderHook } = require('@testing-library/react');
const { ACTION_TOAST_DELAY_MS } = require('../logic/actionToast');
const {
  deliverPersistedConsoleAction,
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} = require('./consoleActionDelivery');
const { useConsoleActionQueue } = require('./useConsoleActionQueue');

const action = (id: string, item: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: 'close issue',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: `https://github.com/acme/repo/issues/${item}`,
  projectItemId: item,
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'acme/repo',
  isPr: false,
  apiPath: '/api/triage',
  requestBody: {
    pjcode: 'acme',
    action: 'close',
    issueUrl: `https://github.com/acme/repo/issues/${item}`,
    projectItemId: item,
    actionId: id,
  },
});
const response = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  }) as Response;
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) {
      await whenPersistedWritesSettled();
      await new Promise<void>((resolve) => realSetImmediate(resolve));
    }
  });
};
const enqueue = (
  queue: () => ConsoleActionQueue,
  queued: ConsoleOfflineQueuedAction,
): void => {
  act(() =>
    queue().enqueue({
      message: queued.message,
      color: queued.color,
      offline: [queued],
      commit: () => deliverPersistedConsoleAction(queued),
      advance: () => undefined,
    }),
  );
};

describe('same item acceptance', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it.each([
    {
      name: 'same item',
      secondItem: 'item-1',
      beforeReply: ['first-item-1'],
      afterReply: ['first-item-1', 'second-item-1'],
    },
    {
      name: 'different item',
      secondItem: 'item-2',
      beforeReply: ['first-item-2', 'second-item-2'],
      afterReply: ['first-item-2', 'second-item-2'],
    },
  ])(
    'sends the next action for $name without waiting for status polling',
    async ({ secondItem, beforeReply, afterReply }) => {
      const sends: string[] = [];
      let reply!: (response: Response) => void;
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        if (url === '/api/triage') {
          const id = (JSON.parse(String(init?.body)) as { actionId: string })
            .actionId;
          sends.push(id);
          if (id === `first-${secondItem}`)
            return new Promise<Response>((resolve) => {
              reply = resolve;
            });
          return Promise.resolve(response({ ok: true }));
        }
        if (url === '/api/actionstatus')
          return new Promise<Response>(() => undefined);
        return Promise.resolve(response({ ok: true }));
      }) as unknown as typeof fetch;
      const { result } = renderHook(() => useConsoleActionQueue());
      await settle();
      enqueue(() => result.current, action(`first-${secondItem}`, 'item-1'));
      await settle();
      enqueue(() => result.current, action(`second-${secondItem}`, secondItem));
      await settle();
      for (
        let elapsed = 0;
        elapsed < ACTION_TOAST_DELAY_MS * 2;
        elapsed += 100
      ) {
        await act(async () => {
          jest.advanceTimersByTime(100);
        });
        await settle();
      }
      expect(sends).toEqual(beforeReply);
      await act(async () => {
        reply(
          response({
            ok: true,
            state: 'in_progress',
            actionId: `first-${secondItem}`,
          }),
        );
      });
      await settle();
      expect(sends).toEqual(afterReply);
    },
  );
});
