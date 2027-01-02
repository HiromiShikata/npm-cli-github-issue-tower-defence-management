import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

if (typeof File.prototype.arrayBuffer !== 'function') {
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    value(this: Blob): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    },
    configurable: true,
  });
}

import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { ConsoleOperationRejectedError } from '../lib/consoleApi';
import { CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX } from '../logic/clientDiagnosticsRecorder';
import { overlayStorageKey } from '../logic/overlay';
import type {
  ConsoleOfflinePayload,
  ConsoleOfflineQueuedAction,
} from './useConsoleActionQueue';

type DiagnosticEvent = Record<string, unknown>;

const loadDelivery = async () => import('./consoleActionDelivery');

const events = (): DiagnosticEvent[] =>
  Object.keys(localStorage)
    .filter((key) => key.startsWith(CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX))
    .flatMap(
      (key) =>
        JSON.parse(localStorage.getItem(key) ?? '[]') as DiagnosticEvent[],
    );

const action = (
  id: string,
  apiPath: string,
  requestBody: Record<string, unknown>,
): ConsoleOfflineQueuedAction => ({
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
  apiPath,
  requestBody,
});

const heldPayload = (
  id: string,
  apiPath: string,
  requestBody: Record<string, unknown>,
): ConsoleOfflinePayload => ({
  id,
  itemUrl: 'https://github.com/o/r/issues/1',
  projectItemId: `item-${id}`,
  itemNumber: 1,
  itemTitle: null,
  repo: 'r',
  nameWithOwner: 'o/r',
  isPr: false,
  apiPath,
  requestBody,
});

beforeEach(() => {
  jest.resetModules();
  jest.useFakeTimers({ now: 5000 });
  localStorage.clear();
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    value: true,
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  localStorage.clear();
});

describe('submit diagnostics replay content', () => {
  test('does not resend a removed action after a later removal races queue refresh', async () => {
    const {
      flushPersistedConsoleActions,
      holdPersistedConsoleActions,
      persistConsoleActionAndWait,
      removePersistedConsoleAction,
    } = await loadDelivery();
    const { durableSubmitQueueStore } =
      await import('../lib/durableSubmitQueueStore');
    const queuedA = action('replay-race-a', '/api/reorderstory', {
      pjcode: 'acme',
      actionId: 'replay-race-a',
    });
    const queuedB = action('replay-race-b', '/api/reorderstory', {
      pjcode: 'acme',
      actionId: 'replay-race-b',
    });
    const gates = new Map<string, () => void>();
    const gatePromises = new Map<string, Promise<void>>();
    for (const queued of [queuedA, queuedB]) {
      let openGate!: () => void;
      gatePromises.set(
        queued.id,
        new Promise<void>((resolve) => {
          openGate = resolve;
        }),
      );
      gates.set(queued.id, openGate);
    }
    const removeAction = durableSubmitQueueStore.removeAction.bind(
      durableSubmitQueueStore,
    );
    const removeActionSpy = jest
      .spyOn(durableSubmitQueueStore, 'removeAction')
      .mockImplementation(async (id, audit) => {
        await gatePromises.get(id);
        await removeAction(id, audit);
      });
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;

    try {
      await persistConsoleActionAndWait(queuedA);
      await persistConsoleActionAndWait(queuedB);
      holdPersistedConsoleActions([queuedB.id]);
      const flushing = flushPersistedConsoleActions();
      removePersistedConsoleAction(queuedA.id, 'delivered');
      removePersistedConsoleAction(queuedB.id, 'delivered');
      gates.get(queuedA.id)?.();
      await Promise.resolve();
      await Promise.resolve();
      jest.runOnlyPendingTimers();
      await Promise.resolve();

      const requestFor = (queued: ConsoleOfflineQueuedAction): number =>
        (global.fetch as jest.Mock).mock.calls.filter(
          ([url, init]) =>
            url === queued.apiPath &&
            JSON.parse(String(init?.body)).actionId === queued.actionId,
        ).length;
      expect(requestFor(queuedB)).toBe(0);

      gates.get(queuedB.id)?.();
      await flushing;
      expect(requestFor(queuedB)).toBe(0);
    } finally {
      removeActionSpy.mockRestore();
    }
  });

  test('stamps the overlay with the replay delivery time', async () => {
    const {
      awaitPersistedConsoleAction,
      flushPersistedConsoleActions,
      persistConsoleAction,
    } = await loadDelivery();
    const queued = action('replay-overlay-1', '/api/comment', {
      pjcode: 'acme',
      projectItemId: 'PVTI_REPLAY',
      comment: 'sent',
    });
    localStorage.setItem(
      overlayStorageKey('acme'),
      JSON.stringify({
        PVTI_REPLAY: { ts: 1000, mode: 'prs', done: true },
      }),
    );
    persistConsoleAction(queued, 'queued_action');
    await awaitPersistedConsoleAction(queued.id);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;

    await flushPersistedConsoleActions();

    expect(
      JSON.parse(localStorage.getItem(overlayStorageKey('acme')) ?? '{}'),
    ).toMatchObject({ PVTI_REPLAY: { ts: 5000 } });
  });

  test.each(['undone', 'discarded'] as const)(
    'does not stamp the overlay when a queued action is %s',
    async (reason) => {
      const {
        awaitPersistedConsoleAction,
        persistConsoleAction,
        removePersistedConsoleAction,
      } = await loadDelivery();
      const id = `replay-overlay-${reason}`;
      const queued = action(id, '/api/comment', {
        pjcode: 'acme',
        projectItemId: 'PVTI_REPLAY',
        comment: 'not sent',
      });
      localStorage.setItem(
        overlayStorageKey('acme'),
        JSON.stringify({
          PVTI_REPLAY: { ts: 1000, mode: 'prs', done: true },
        }),
      );
      persistConsoleAction(queued, 'queued_action');
      await awaitPersistedConsoleAction(queued.id);

      removePersistedConsoleAction(queued.id, reason);

      expect(
        JSON.parse(localStorage.getItem(overlayStorageKey('acme')) ?? '{}'),
      ).toMatchObject({ PVTI_REPLAY: { ts: 1000 } });
    },
  );

  test.each([
    {
      name: 'comment text',
      action: action('comment-1', '/api/comment', {
        comment: 'full comment text',
        statusName: 'In progress',
        title: 'ignored title',
        attachmentReferenceIds: ['att-comment'],
      }),
    },
    {
      name: 'status change',
      action: action('status-1', '/api/status', {
        comment: 'status note',
        statusName: 'Done',
        title: 'status title',
        attachmentReferenceIds: ['att-status-1', 'att-status-2'],
      }),
    },
    {
      name: 'task title and attachment references',
      action: action('task-1', '/api/task', {
        title: 'new task title',
        statusName: 'Todo',
        comment: 'task details',
        attachmentReferenceIds: ['file-ref-1', 'file-ref-2'],
      }),
    },
  ])(
    'records the full request body when $name is persisted',
    async ({ action: queued }) => {
      const { awaitPersistedConsoleAction, persistConsoleAction } =
        await loadDelivery();
      persistConsoleAction(queued, 'queued_action');
      await awaitPersistedConsoleAction(queued.id);

      expect(events()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'submit_persisted',
            actionId: queued.id,
            apiPath: queued.apiPath,
            requestBody: queued.requestBody,
          }),
        ]),
      );
    },
  );

  test('records each offline payload with its api path and full request body', async () => {
    const { diagnoseOfflinePayloadsHeld } = await loadDelivery();
    const payloads = [
      heldPayload('held-comment', '/api/comment', { comment: 'held' }),
      heldPayload('held-status', '/api/status', { statusName: 'Done' }),
      heldPayload('held-task', '/api/task', {
        title: 'held task',
        attachmentReferenceIds: ['ref-1'],
      }),
    ];

    diagnoseOfflinePayloadsHeld(payloads);

    expect(
      events()
        .filter((event) => event.type === 'submit_held_offline')
        .map((event) => ({
          actionId: event.actionId,
          apiPath: event.apiPath,
          requestBody: event.requestBody,
        })),
    ).toEqual(
      payloads.map((payload) => ({
        actionId: payload.id,
        apiPath: payload.apiPath,
        requestBody: payload.requestBody,
      })),
    );
  });

  test.each([
    {
      name: 'server rejection',
      response: { ok: false, status: 422, json: async () => ({ error: 'no' }) },
      reason: 'rejected',
      errorName: new ConsoleOperationRejectedError('no', null, 422).name,
      errorMessage: expect.any(String),
    },
    {
      name: 'network failure',
      response: new TypeError('network down'),
      reason: 'network',
      errorName: 'ConsoleNetworkError',
      errorMessage: 'network down',
    },
  ])(
    'records exactly one resend failure for a $name',
    async ({ response, reason, errorName, errorMessage }) => {
      const {
        awaitPersistedConsoleAction,
        flushPersistedConsoleActions,
        persistConsoleAction,
      } = await loadDelivery();
      const queued = action(`resend-${reason}`, '/api/comment', {
        comment: 'retry me',
      });
      persistConsoleAction(queued, 'queued_action');
      await awaitPersistedConsoleAction(queued.id);
      global.fetch = jest.fn(async () => {
        if (response instanceof Error) throw response;
        return response;
      }) as unknown as typeof fetch;

      await flushPersistedConsoleActions();

      const failed = events().filter(
        (event) =>
          event.type === 'submit_resend_failed' && event.actionId === queued.id,
      );
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({
        actionId: queued.id,
        apiPath: queued.apiPath,
        reason,
        errorName,
        errorMessage,
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      });
    },
  );

  test('does not record a resend failure after delivery', async () => {
    const {
      awaitPersistedConsoleAction,
      flushPersistedConsoleActions,
      persistConsoleAction,
    } = await loadDelivery();
    const queued = action('delivered-1', '/api/comment', { comment: 'sent' });
    persistConsoleAction(queued, 'queued_action');
    await awaitPersistedConsoleAction(queued.id);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;

    await flushPersistedConsoleActions();

    expect(
      events().filter((event) => event.type === 'submit_resend_failed'),
    ).toEqual([]);
  });

  test('records a network failure when delivery stops on a network-class error', async () => {
    const {
      awaitPersistedConsoleAction,
      flushPersistedConsoleActions,
      persistConsoleAction,
    } = await loadDelivery();
    const queued = action('gate-stopped-1', '/api/comment', {
      comment: 'held',
    });
    persistConsoleAction(queued, 'queued_action');
    await awaitPersistedConsoleAction(queued.id);
    global.fetch = jest.fn(async () => {
      throw new TypeError('offline during resend');
    }) as unknown as typeof fetch;

    await flushPersistedConsoleActions();

    expect(events()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'submit_resend_failed',
          actionId: queued.id,
          apiPath: queued.apiPath,
          reason: 'network',
          errorName: 'ConsoleNetworkError',
          errorMessage: 'offline during resend',
        }),
      ]),
    );
  });

  test('diagnostics send rejection does not change delivery', async () => {
    const {
      awaitPersistedConsoleAction,
      flushPersistedConsoleActions,
      persistConsoleAction,
    } = await loadDelivery();
    class RejectedDiagnosticsRequest {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      open(): void {}
      setRequestHeader(): void {}
      send(): void {
        queueMicrotask(() => this.onerror?.());
      }
    }
    global.XMLHttpRequest =
      RejectedDiagnosticsRequest as unknown as typeof XMLHttpRequest;
    const queued = action('diagnostics-rejected-1', '/api/comment', {
      comment: 'still deliver',
    });
    persistConsoleAction(queued, 'queued_action');
    await awaitPersistedConsoleAction(queued.id);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;

    await expect(flushPersistedConsoleActions()).resolves.toBe('drained');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('records attachment resend diagnostics without a file name or operation text', async () => {
    const {
      awaitPersistedConsoleAction,
      flushPersistedConsoleActions,
      persistConsoleAction,
    } = await loadDelivery();
    await attachmentBlobStore.putAttachments('diag-held', [
      new File(['png'], 'private-name.png'),
    ]);
    const queued = action('diag-attachment', '/api/comment', {
      body: '![held upload](held-attachment:diag-held)',
    });
    persistConsoleAction(queued, 'queued_action');
    await awaitPersistedConsoleAction(queued.id);
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: 'upload failed' }),
    })) as unknown as typeof fetch;

    await flushPersistedConsoleActions();

    const failed = events().find(
      (event) =>
        event.type === 'submit_resend_failed' && event.actionId === queued.id,
    );
    expect(failed).toMatchObject({
      failedStage: 'attachment_upload',
      attachmentByteSize: 3,
      attachmentReceivedBytes: 0,
      attachmentsSentCount: 0,
      attachmentsTotalCount: 1,
    });
    expect(failed).not.toHaveProperty('fileName');
    expect(failed).not.toHaveProperty('text');
    await attachmentBlobStore.deleteAttachments('diag-held');
  });

  test('records operation-send diagnostics separately from attachment diagnostics', async () => {
    const {
      awaitPersistedConsoleAction,
      flushPersistedConsoleActions,
      persistConsoleAction,
    } = await loadDelivery();
    const queued = action('diag-operation', '/api/comment', {
      body: 'plain operation',
    });
    persistConsoleAction(queued, 'queued_action');
    await awaitPersistedConsoleAction(queued.id);
    global.fetch = jest.fn(async () => {
      throw new TypeError('operation connection lost');
    }) as unknown as typeof fetch;

    await flushPersistedConsoleActions();

    const failed = events().find(
      (event) =>
        event.type === 'submit_resend_failed' && event.actionId === queued.id,
    );
    expect(failed).toMatchObject({
      failedStage: 'operation_send',
      attachmentByteSize: 0,
      attachmentReceivedBytes: 0,
      attachmentsSentCount: 0,
      attachmentsTotalCount: 0,
    });
    expect(failed).not.toHaveProperty('fileName');
    expect(failed).not.toHaveProperty('text');
  });

  test('resets attachment diagnostics before a later operation-send failure', async () => {
    const {
      awaitPersistedConsoleAction,
      flushPersistedConsoleActions,
      persistConsoleAction,
    } = await loadDelivery();
    await attachmentBlobStore.putAttachments('diag-retry', [
      new File(['png'], 'retry.png'),
    ]);
    const queued = action('diag-retry', '/api/comment', {
      body: '![held upload](held-attachment:diag-retry)',
    });
    persistConsoleAction(queued, 'queued_action');
    await awaitPersistedConsoleAction(queued.id);
    let fetchCount = 0;
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      fetchCount += 1;
      if (fetchCount === 1) throw new TypeError('attachment connection lost');
      if (fetchCount === 2) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ receivedBytes: 0, result: null }),
        };
      }
      if (fetchCount === 3) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            receivedBytes: 3,
            result: {
              fileName: 'retry.png',
              status: 'uploaded',
              markdown: '![retry](https://example.com/retry.png)',
            },
          }),
        };
      }
      expect(url).toBe(queued.apiPath);
      throw new TypeError('operation connection lost');
    }) as unknown as typeof fetch;

    await flushPersistedConsoleActions();
    await flushPersistedConsoleActions();

    const failed = events().filter(
      (event) =>
        event.type === 'submit_resend_failed' && event.actionId === queued.id,
    );
    expect(failed).toHaveLength(2);
    expect(failed[1]).toMatchObject({
      failedStage: 'operation_send',
      attachmentByteSize: 0,
      attachmentReceivedBytes: 0,
      attachmentsSentCount: 0,
      attachmentsTotalCount: 0,
    });
    await attachmentBlobStore.deleteAttachments('diag-retry');
  });
});
