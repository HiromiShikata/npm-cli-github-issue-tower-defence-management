import 'fake-indexeddb/auto';

import {
  deliverPersistedConsoleAction,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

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
  });

  it('starts sending an online persisted action within one second without an offline hold', async () => {
    const queued = action('online-within-one-second');
    const sendTimes: number[] = [];
    global.fetch = jest.fn((url: string) => {
      if (url !== '/api/triage')
        return Promise.reject(new Error(`unexpected request: ${url}`));
      sendTimes.push(Date.now());
      return Promise.resolve(response({ ok: true }));
    }) as unknown as typeof fetch;

    const savedAt = Date.now();
    await persistConsoleActionAndWait(queued);
    await flushPersistedConsoleActions();

    expect(sendTimes).toHaveLength(1);
    expect(sendTimes[0] - savedAt).toBeLessThanOrEqual(1000);
    expect(loadPersistedConsoleActions()).toEqual([]);
    removePersistedConsoleAction(queued.id, 'discarded');
  });

  it('removes an action within two seconds after in_progress becomes completed', async () => {
    const queued = action('completed-after-in-progress');
    const statuses = ['in_progress', 'completed'];
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/triage') return Promise.resolve(response({ ok: true, state: 'in_progress', actionId: queued.id }));
      if (url === '/api/actionstatus') return Promise.resolve(response({ ok: true, state: statuses.shift() }));
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }) as unknown as typeof fetch;

    await persistConsoleActionAndWait(queued);
    const answeredAt = Date.now();
    await deliverPersistedConsoleAction(queued);

    expect(Date.now() - answeredAt).toBeLessThanOrEqual(2000);
    expect(loadPersistedConsoleActions()).toEqual([]);
  });

  it('surfaces a failed server action and does not classify it as offline retry', async () => {
    const queued = action('failed-server-action');
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/triage') return Promise.resolve(response({ ok: true, state: 'in_progress', actionId: queued.id }));
      if (url === '/api/actionstatus') return Promise.resolve(response({ ok: true, state: 'failed', error: 'GitHub write rejected' }));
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
});
