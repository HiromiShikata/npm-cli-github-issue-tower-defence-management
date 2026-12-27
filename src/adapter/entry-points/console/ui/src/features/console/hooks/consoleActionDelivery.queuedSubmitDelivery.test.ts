import { createSubmitRemovalAuditRecord } from '../lib/clientDiagnostics';
import 'fake-indexeddb/auto';

import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import {
  awaitPersistedConsoleAction,
  flushPersistedConsoleActions,
  hydrateConsoleActionQueue,
  persistConsoleAction,
  removePersistedConsoleAction,
  savePersistedConsoleActions,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const makeAction = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: id,
  color: 'blue',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/o/r/issues/1',
  projectItemId: `item-${id}`,
  itemNumber: 1,
  itemTitle: null,
  repo: 'r',
  nameWithOwner: 'o/r',
  isPr: false,
  apiPath: '/api/comment',
  requestBody: { body: id },
});

const response = (status: number, body: string): Response =>
  ({
    ok: status < 300,
    status,
    text: async () => body,
  }) as Response;

describe('queued console submit delivery', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('does not delete a hydrated submit when a stale save list omits it', async () => {
    const action = makeAction('hydrated-submit');
    await durableSubmitQueueStore.removeAction(
      action.id,
      createSubmitRemovalAuditRecord(action.id, 'test'),
    );
    await durableSubmitQueueStore.putAction(action);

    await hydrateConsoleActionQueue();
    savePersistedConsoleActions([]);
    await awaitPersistedConsoleAction(action.id);

    expect(
      (await durableSubmitQueueStore.listActions()).map(
        (queuedAction) => queuedAction.id,
      ),
    ).toContain(action.id);

    removePersistedConsoleAction(action.id, 'delivered');
    await awaitPersistedConsoleAction(action.id);
    expect(await durableSubmitQueueStore.listActions()).toHaveLength(0);
  });

  test.each([
    ['json-success', response(200, '{"ok":true}'), false],
    ['json-failure', response(200, '{"ok":false}'), true],
    ['proxy-html', response(200, '<html>proxy failure</html>'), true],
  ])(
    'keeps the persisted submit unless the response is a successful JSON object with ok not false: %s',
    async (id, serverResponse, remainsQueued) => {
      const action = makeAction(id);
      await durableSubmitQueueStore.removeAction(
        action.id,
        createSubmitRemovalAuditRecord(action.id, 'test'),
      );
      persistConsoleAction(action, 'queued_action');
      await awaitPersistedConsoleAction(action.id);
      const fetchMock = jest.fn<
        ReturnType<typeof fetch>,
        Parameters<typeof fetch>
      >();
      fetchMock.mockResolvedValue(serverResponse);
      global.fetch = fetchMock;

      await flushPersistedConsoleActions();

      const queuedIds = (await durableSubmitQueueStore.listActions()).map(
        (queuedAction) => queuedAction.id,
      );
      expect(queuedIds.includes(action.id)).toBe(remainsQueued);
    },
  );
});
