import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import {
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
} from './consoleActionDelivery';
import {
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

jest.mock('../lib/clientDiagnostics', () => ({
  ...jest.requireActual('../lib/clientDiagnostics'),
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
}));

it('does not restore an in-flight sent action to the pending list when reopened', async () => {
  const originalFetch = global.fetch;
  const originalSocket = global.WebSocket;
  global.WebSocket = undefined as unknown as typeof WebSocket;
  const action: ConsoleOfflineQueuedAction = {
    id: 'in-flight-reopen',
    actionId: 'in-flight-reopen',
    message: 'close',
    color: 'green',
    enqueuedAt: Date.now(),
    itemUrl: 'https://github.com/example/repo/issues/1',
    projectItemId: 'item-1',
    itemNumber: 1,
    repo: 'repo',
    nameWithOwner: 'example/repo',
    isPr: false,
    apiPath: '/api/triage',
    requestBody: { actionId: 'in-flight-reopen' },
  };
  global.fetch = jest.fn(
    () => new Promise(() => undefined),
  ) as unknown as typeof fetch;
  await persistConsoleActionAndWait(action);
  const first = renderHook(() => useConsoleActionQueue());
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  first.unmount();
  const reopened = renderHook(() => useConsoleActionQueue());
  try {
    await waitFor(() =>
      expect(reopened.result.current.consoleQueuedSubmits).toEqual([]),
    );
  } finally {
    reopened.unmount();
    removePersistedConsoleAction(action.id, 'discarded');
    global.fetch = originalFetch;
    global.WebSocket = originalSocket;
  }
});
