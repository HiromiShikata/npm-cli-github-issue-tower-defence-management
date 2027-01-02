import { createSubmitRemovalAuditRecord } from '../lib/clientDiagnostics';
import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX } from '../logic/clientDiagnosticsRecorder';
import {
  awaitPersistedConsoleAction,
  deliverConsoleAction,
  diagnoseOfflinePayloadsHeld,
  hydrateConsoleActionQueue,
  markPersistedSubmitFailed,
  persistConsoleAction,
  removePersistedConsoleAction,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

jest.mock('../lib/attachmentBlobStore', () => ({
  attachmentBlobStore: { deleteAttachments: jest.fn(() => Promise.resolve()) },
}));

type Event = Record<string, unknown>;

class UnreachableXMLHttpRequest {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  timeout = 0;
  open(): void {}
  setRequestHeader(): void {}
  send(): void {
    queueMicrotask(() => this.onerror?.());
  }
}

beforeEach(() => {
  globalThis.XMLHttpRequest =
    UnreachableXMLHttpRequest as unknown as typeof XMLHttpRequest;
  globalThis.localStorage.clear();
});

const bufferedEvents = (): Event[] =>
  Object.keys(globalThis.localStorage)
    .filter((key) => key.startsWith(CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX))
    .flatMap(
      (key) =>
        JSON.parse(globalThis.localStorage.getItem(key) ?? '[]') as Event[],
    );

const eventsOfType = (type: string): Event[] =>
  bufferedEvents().filter((event) => event.type === type);

const waitUntil = async (predicate: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 100 && !predicate(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const makeAction = (
  id: string,
): ConsoleOfflineQueuedAction & { itemTitle: string | null } =>
  ({
    id,
    actionId: id,
    message: 'Commented',
    color: 'blue',
    enqueuedAt: 0,
    itemUrl: 'https://github.com/o/r/issues/720',
    projectItemId: 'PVTI_1',
    itemNumber: 720,
    itemTitle: null,
    repo: 'o/r',
    nameWithOwner: 'o/r',
    isPr: false,
    apiPath: '/api/comment',
    requestBody: {},
  }) as ConsoleOfflineQueuedAction & { itemTitle: string | null };

describe('console action queue diagnostics on the IndexedDB queue', () => {
  test('records the start of the first send of an action with its identifier and time', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => '{"ok":true}',
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;
    try {
      const start = bufferedEvents().length;
      await deliverConsoleAction(makeAction('first-send'));
      await whenPersistedWritesSettled();
      const started = bufferedEvents()
        .slice(start)
        .filter((event) => event.type === 'submit_first_send_started');
      expect(started).toEqual([
        expect.objectContaining({
          actionId: 'first-send',
          firstSendStartedAt: expect.any(String),
        }),
      ]);
      expect(
        Number.isNaN(Date.parse(String(started[0].firstSendStartedAt))),
      ).toBe(false);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('records a durable write once it commits, with its source and counts', async () => {
    const start = bufferedEvents().length;
    persistConsoleAction(makeAction('d1'), 'direct_comment');
    await awaitPersistedConsoleAction('d1');
    expect(bufferedEvents().slice(start)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'submit_persisted',
          source: 'direct_comment',
          actionId: 'd1',
          apiPath: '/api/comment',
          issueNumber: 720,
          pendingCount: 1,
          failedCount: 0,
        }),
      ]),
    );
  });

  test('emits one removal event per call, marking a repeat removal as not present', async () => {
    persistConsoleAction(makeAction('r1'), 'queued_action');
    await awaitPersistedConsoleAction('r1');
    const start = bufferedEvents().length;
    removePersistedConsoleAction('r1', 'undone');
    removePersistedConsoleAction('r1', 'delivered');
    const removals = bufferedEvents()
      .slice(start)
      .filter((event) => event.type === 'submit_removed');
    expect(removals).toEqual([
      expect.objectContaining({
        reason: 'undone',
        actionId: 'r1',
        presentInQueue: true,
        pendingCount: 0,
      }),
      expect.objectContaining({
        reason: 'delivered',
        actionId: 'r1',
        presentInQueue: false,
      }),
    ]);
  });

  test('marks a submit failed with the reason and its identifiers', async () => {
    persistConsoleAction(makeAction('f1'), 'failed_submit');
    await awaitPersistedConsoleAction('f1');
    const start = bufferedEvents().length;
    markPersistedSubmitFailed('f1', 'HTTP 422');
    expect(bufferedEvents().slice(start)).toEqual([
      expect.objectContaining({
        type: 'submit_marked_failed',
        reason: 'HTTP 422',
        actionId: 'f1',
        apiPath: '/api/comment',
        pendingCount: 0,
        failedCount: 1,
      }),
    ]);
  });

  test('reports one held-offline event per queued payload', () => {
    const start = bufferedEvents().length;
    diagnoseOfflinePayloadsHeld([makeAction('h1'), makeAction('h2')]);
    const held = bufferedEvents()
      .slice(start)
      .filter((event) => event.type === 'submit_held_offline');
    expect(held.map((event) => event.actionId)).toEqual(['h1', 'h2']);
  });

  test('start-up migration reports each legacy submit with its own actionId', async () => {
    persistConsoleAction(makeAction('k1'), 'direct_comment');
    await awaitPersistedConsoleAction('k1');
    globalThis.localStorage.setItem(
      'console-action-delivery-queue',
      JSON.stringify([makeAction('k1'), makeAction('l3')]),
    );
    await hydrateConsoleActionQueue();
    const events = bufferedEvents();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'submit_removed',
          reason: 'legacy_dropped',
          actionId: 'k1',
          presentInQueue: true,
        }),
        expect.objectContaining({
          type: 'submit_removed',
          reason: 'legacy_migrated',
          actionId: 'l3',
          presentInQueue: true,
        }),
        expect.objectContaining({
          type: 'mount_snapshot',
          legacyCount: 2,
        }),
      ]),
    );
    expect(
      events.filter(
        (event) =>
          event.type === 'submit_removed' &&
          String(event.reason).startsWith('legacy_'),
      ),
    ).toHaveLength(2);
  });

  test('a failed write reports persist_threw with the counts the store holds', async () => {
    const putSpy = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockRejectedValueOnce(new Error('disk full'));
    try {
      persistConsoleAction(makeAction('p1'), 'direct_comment');
      await awaitPersistedConsoleAction('p1').catch(() => undefined);
      await waitUntil(() =>
        bufferedEvents().some((event) => event.type === 'persist_threw'),
      );
      const stored = await durableSubmitQueueStore.listActions();
      expect(stored.some((action) => action.id === 'p1')).toBe(false);
      const failed = eventsOfType('persist_threw');
      expect(failed).toEqual([
        expect.objectContaining({
          actionId: 'p1',
          source: 'direct_comment',
          errorName: 'Error',
          errorMessage: 'disk full',
          pendingCount: stored.filter((a) => a.failedReason === undefined)
            .length,
          failedCount: stored.filter((a) => a.failedReason !== undefined)
            .length,
        }),
      ]);
    } finally {
      putSpy.mockRestore();
    }
  });

  test('removing an id absent from the queue still reports one event, not present', () => {
    removePersistedConsoleAction('absent-1', 'undone');
    const removals = eventsOfType('submit_removed').filter(
      (event) => event.actionId === 'absent-1',
    );
    expect(removals).toEqual([
      expect.objectContaining({
        actionId: 'absent-1',
        reason: 'undone',
        presentInQueue: false,
      }),
    ]);
  });

  test('a normal queue load reports the stored submits in the mount snapshot', async () => {
    for (const action of await durableSubmitQueueStore.listActions()) {
      await durableSubmitQueueStore.removeAction(
        action.id,
        createSubmitRemovalAuditRecord(action.id, 'test'),
      );
    }
    await durableSubmitQueueStore.putAction(makeAction('n1'));
    await jest.isolateModulesAsync(async () => {
      const fresh = await import('./consoleActionDelivery');
      await fresh.hydrateConsoleActionQueue();
    });
    expect(eventsOfType('mount_snapshot').at(-1)).toEqual(
      expect.objectContaining({
        legacyCount: 0,
        actionIds: ['n1'],
        pendingCount: 1,
        failedCount: 0,
      }),
    );
  });

  test('an empty queue load reports an empty mount snapshot', async () => {
    for (const action of await durableSubmitQueueStore.listActions()) {
      await durableSubmitQueueStore.removeAction(
        action.id,
        createSubmitRemovalAuditRecord(action.id, 'test'),
      );
    }
    await jest.isolateModulesAsync(async () => {
      const fresh = await import('./consoleActionDelivery');
      await fresh.hydrateConsoleActionQueue();
    });
    expect(eventsOfType('mount_snapshot').at(-1)).toEqual(
      expect.objectContaining({
        legacyCount: 0,
        actionIds: [],
        pendingCount: 0,
        failedCount: 0,
      }),
    );
  });

  test('a corrupt legacy key records the error name only, never the parse message', async () => {
    globalThis.localStorage.setItem(
      'console-offline-action-queue',
      '[not json',
    );
    await jest.isolateModulesAsync(async () => {
      const fresh = await import('./consoleActionDelivery');
      await expect(fresh.hydrateConsoleActionQueue()).rejects.toThrow();
    });
    const failures = bufferedEvents().filter(
      (event) => event.type === 'queue_load_failed',
    );
    expect(failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'legacy_migration',
          errorName: 'SyntaxError',
        }),
      ]),
    );
    for (const failure of failures) {
      expect(failure).not.toHaveProperty('errorMessage');
    }
    expect(bufferedEvents()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'queue_load_failed',
          reason: 'legacy_count',
          errorName: 'SyntaxError',
        }),
      ]),
    );
  });

  test('a failed write whose stored count cannot be read reports persist_threw without counts', async () => {
    const putSpy = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockRejectedValueOnce(new Error('disk full'));
    const listSpy = jest
      .spyOn(durableSubmitQueueStore, 'listActions')
      .mockRejectedValueOnce(new Error('read failed'));
    try {
      persistConsoleAction(makeAction('p2'), 'queued_action');
      await awaitPersistedConsoleAction('p2').catch(() => undefined);
      await waitUntil(() =>
        eventsOfType('persist_threw').some((event) => event.actionId === 'p2'),
      );
      const events = eventsOfType('persist_threw').filter(
        (event) => event.actionId === 'p2',
      );
      expect(events).toEqual([
        expect.objectContaining({
          source: 'queued_action',
          errorMessage: 'disk full',
          reason: 'stored_count_unavailable',
        }),
      ]);
      expect(events[0]).not.toHaveProperty('pendingCount');
    } finally {
      putSpy.mockRestore();
      listSpy.mockRestore();
    }
  });

  test('a removal does not report submit_persisted', async () => {
    persistConsoleAction(makeAction('q1'), 'queued_action');
    await awaitPersistedConsoleAction('q1');
    const before = eventsOfType('submit_persisted').filter(
      (event) => event.actionId === 'q1',
    ).length;
    removePersistedConsoleAction('q1', 'delivered');
    await whenPersistedWritesSettled();
    const after = eventsOfType('submit_persisted').filter(
      (event) => event.actionId === 'q1',
    ).length;
    expect(after).toBe(before);
  });

  test('a failed known-ids read does not block the legacy migration', async () => {
    globalThis.localStorage.setItem(
      'console-action-delivery-queue',
      JSON.stringify([makeAction('x9')]),
    );
    await jest.isolateModulesAsync(async () => {
      const store = await import('../lib/durableSubmitQueueStore');
      const spy = jest
        .spyOn(store.durableSubmitQueueStore, 'listActions')
        .mockRejectedValueOnce(new Error('read failed'));
      const fresh = await import('./consoleActionDelivery');
      await fresh.hydrateConsoleActionQueue();
      spy.mockRestore();
    });
    const stored = await durableSubmitQueueStore.listActions();
    expect(stored.map((action) => action.id)).toContain('x9');
    expect(eventsOfType('queue_load_failed')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'legacy_known_ids',
          errorName: 'Error',
        }),
      ]),
    );
    expect(eventsOfType('submit_removed')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'legacy_unclassified',
          actionId: 'x9',
          presentInQueue: true,
        }),
      ]),
    );
  });

  test('a failed stored-list read is reported and rethrown at start-up', async () => {
    await jest.isolateModulesAsync(async () => {
      const store = await import('../lib/durableSubmitQueueStore');
      const spy = jest
        .spyOn(store.durableSubmitQueueStore, 'listActions')
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('final read failed'));
      const fresh = await import('./consoleActionDelivery');
      await expect(fresh.hydrateConsoleActionQueue()).rejects.toThrow(
        'final read failed',
      );
      spy.mockRestore();
    });
    expect(eventsOfType('queue_load_failed')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'stored_list',
          errorMessage: 'final read failed',
        }),
      ]),
    );
  });

  test('a partial legacy migration reports the entries of the key it removed', async () => {
    globalThis.localStorage.setItem(
      'console-action-delivery-queue',
      JSON.stringify([makeAction('m1')]),
    );
    globalThis.localStorage.setItem(
      'console-offline-action-queue',
      '[not json',
    );
    await jest.isolateModulesAsync(async () => {
      const fresh = await import('./consoleActionDelivery');
      await expect(fresh.hydrateConsoleActionQueue()).rejects.toThrow();
    });
    expect(eventsOfType('submit_removed')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'legacy_migrated',
          actionId: 'm1',
          presentInQueue: true,
        }),
      ]),
    );
    expect(eventsOfType('queue_load_failed')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'legacy_migration' }),
      ]),
    );
  });
  test('marking an absent submit failed still reports one event with its id', () => {
    markPersistedSubmitFailed('absent-2', 'HTTP 500');
    const events = eventsOfType('submit_marked_failed').filter(
      (event) => event.actionId === 'absent-2',
    );
    expect(events).toEqual([
      expect.objectContaining({
        reason: 'HTTP 500',
        actionId: 'absent-2',
        pendingCount: 0,
        failedCount: 0,
      }),
    ]);
  });
});
