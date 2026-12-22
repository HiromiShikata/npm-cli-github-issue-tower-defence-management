import 'fake-indexeddb/auto';

import {
  CONSOLE_SERVER_REACHABLE_EVENT,
} from '../lib/consoleApi';
import { deliverConsoleAction } from './consoleActionDelivery';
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

const responseWithJson = (payload: unknown): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(payload),
  }) as Response;

describe('deliverConsoleAction server reachable event', () => {
  let originalFetch: typeof fetch;
  let eventListener: jest.Mock;

  beforeEach(() => {
    originalFetch = global.fetch;
    eventListener = jest.fn();
    window.addEventListener(CONSOLE_SERVER_REACHABLE_EVENT, eventListener);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    window.removeEventListener(CONSOLE_SERVER_REACHABLE_EVENT, eventListener);
    jest.restoreAllMocks();
  });

  it('reports the time immediately before the successful fetch', async () => {
    let currentTime = 200;
    jest.spyOn(performance, 'now').mockImplementation(() => currentTime);
    global.fetch = jest.fn(async () => {
      currentTime += 40;
      return responseWithJson({ ok: true, id: 'payload-1' });
    }) as unknown as typeof fetch;

    await deliverConsoleAction(makeAction('reachable-time'));

    expect(eventListener).toHaveBeenCalledTimes(1);
    expect(
      (eventListener.mock.calls[0][0] as CustomEvent).detail,
    ).toEqual({ requestStartedAt: 200 });
  });
});
