import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import { COMMENT_OPERATION_PATH } from '../lib/consoleApi';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';

const makeAction = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `message-${id}`,
  color: 'green',
  enqueuedAt: 1,
  itemUrl: ITEM_URL,
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: COMMENT_OPERATION_PATH,
  requestBody: { pjcode: 'pj', url: ITEM_URL, body: id, actionId: id },
});

describe('replacePersistedConsoleActionsForStory', () => {
  beforeEach(() => {
    jest.resetModules();
  });

  const loadModules = async () => ({
    delivery: await import('./consoleActionDelivery'),
    store: (await import('../lib/durableSubmitQueueStore'))
      .durableSubmitQueueStore,
  });

  it('deletes the actions stored by an earlier story when given an empty array', async () => {
    const first = await loadModules();
    await first.delivery.persistConsoleActionAndWait(makeAction('q1'));
    await first.delivery.persistConsoleActionAndWait(makeAction('q2'));
    expect((await first.store.listActions()).map((a) => a.id)).toEqual([
      'q1',
      'q2',
    ]);

    jest.resetModules();
    const next = await loadModules();
    await next.delivery.replacePersistedConsoleActionsForStory([]);

    expect(await next.store.listActions()).toEqual([]);
    expect(next.delivery.loadPersistedConsoleActions()).toEqual([]);
  });

  it('keeps the given actions and deletes the stored ones outside them', async () => {
    const { delivery, store } = await loadModules();
    await delivery.persistConsoleActionAndWait(makeAction('old'));

    await delivery.replacePersistedConsoleActionsForStory([makeAction('f1')]);

    expect((await store.listActions()).map((a) => a.id)).toEqual(['f1']);
    expect(delivery.loadPersistedConsoleActions().map((a) => a.id)).toEqual([
      'f1',
    ]);
  });
});
