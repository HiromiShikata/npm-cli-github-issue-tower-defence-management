import { setImmediate as realSetImmediate } from 'node:timers';
import { createSubmitRemovalAuditRecord } from '../lib/clientDiagnostics';
import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import {
  createDurableSubmitQueueStore,
  durableSubmitQueueStore,
} from '../lib/durableSubmitQueueStore';
import {
  awaitPersistedConsoleAction,
  CREATE_TASK_WITH_ATTACHMENTS_PATH,
  flushPersistedConsoleActions,
  hasPendingPersistedConsoleActions,
  hasPendingPersistedConsoleActionsAhead,
  holdPersistedConsoleActions,
  hydrateConsoleActionQueue,
  loadPersistedConsoleActions,
  persistConsoleAction,
  releasePersistedConsoleActions,
  removePersistedConsoleAction,
  retryFailedPersistedConsoleAction,
  SUBMIT_REQUEST_TIMEOUT_MS,
  setAttachmentTaskDeliverer,
  setPersistedConsoleActionsForStory,
  setPersistedSubmitFailureHandler,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';
import {
  CONSOLE_CONNECTIVITY_PROBE_PATH,
  CONSOLE_CONNECTIVITY_PROBE_TIMEOUT_MS,
} from './useConsoleConnectivity';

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

const storedIds = (): string[] =>
  (
    loadPersistedConsoleActions() as {
      id: string;
    }[]
  ).map((action) => action.id);

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const waitUntilCalled = async (mock: jest.Mock): Promise<void> => {
  while (mock.mock.calls.length === 0) {
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
};

describe('consoleActionDelivery persisted flush', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    localStorage.clear();
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('sends persisted actions one at a time in press order and empties the store', async () => {
    ['a', 'b', 'c'].forEach((id) => {
      persistConsoleAction(makeAction(id));
    });
    const sentPaths: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await tick();
      inFlight -= 1;
      sentPaths.push(String(url));
      return okResponse;
    }) as unknown as typeof fetch;

    expect(await flushPersistedConsoleActions()).toBe('drained');
    expect({ sentPaths, maxInFlight, stored: storedIds() }).toEqual({
      sentPaths: ['/api/a', '/api/b', '/api/c'],
      maxInFlight: 1,
      stored: [],
    });
  });

  test.each([0, 1])(
    'does not resend a delivered submit removed during queue refresh after %i microtask ticks',
    async (microtaskTicks) => {
      persistConsoleAction(makeAction('removed-during-refresh'));
      await awaitPersistedConsoleAction('removed-during-refresh');
      global.fetch = jest.fn() as unknown as typeof fetch;

      const flush = flushPersistedConsoleActions();
      for (let tickCount = 0; tickCount < microtaskTicks; tickCount += 1)
        await Promise.resolve();
      removePersistedConsoleAction('removed-during-refresh', 'delivered');

      await flush;
      await whenPersistedWritesSettled();
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it('sends the persisted id as actionId so a resend after a crash is recognised by the server', async () => {
    persistConsoleAction(makeAction('a'));
    const bodies: unknown[] = [];
    global.fetch = jest.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return okResponse;
      },
    ) as unknown as typeof fetch;

    await flushPersistedConsoleActions();
    expect(bodies).toEqual([
      {
        pjcode: 'pj',
        url: 'https://github.com/owner/repo/issues/1',
        actionId: 'a',
      },
    ]);
  });

  it('stops at a network failure, keeps that action and every later one pending, and reports offline', async () => {
    ['a', 'b', 'c'].forEach((id) => {
      persistConsoleAction(makeAction(id));
    });
    const attempted: string[] = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      attempted.push(String(url));
      if (String(url) === '/api/b') throw new TypeError('Failed to fetch');
      return okResponse;
    }) as unknown as typeof fetch;

    expect(await flushPersistedConsoleActions()).toBe('offline');
    expect({
      attempted,
      stored: storedIds(),
      failed: loadPersistedConsoleActions().map(
        (action) => action.failedReason,
      ),
    }).toEqual({
      attempted: ['/api/a', '/api/b'],
      stored: ['b', 'c'],
      failed: [undefined, undefined],
    });
    expect(hasPendingPersistedConsoleActions()).toBe(true);
  });

  it('marks a server-rejected action failed with its reason and continues with the next action', async () => {
    ['a', 'b', 'c'].forEach((id) => {
      persistConsoleAction(makeAction(id));
    });
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      if (String(url) === '/api/b') {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: 'item is closed' }),
        };
      }
      return okResponse;
    }) as unknown as typeof fetch;

    expect(await flushPersistedConsoleActions()).toBe('drained');
    expect(loadPersistedConsoleActions()).toEqual([
      expect.objectContaining({ id: 'b', failedReason: 'item is closed' }),
    ]);
  });

  it('does not resend a failed action on a later flush, and resends it after retry clears the reason', async () => {
    ['a', 'b'].forEach((id) => {
      persistConsoleAction(makeAction(id));
    });
    const attempted: string[] = [];
    let bAttempts = 0;
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      attempted.push(String(url));
      if (String(url) === '/api/b') {
        bAttempts += 1;
        if (bAttempts === 1) {
          return {
            ok: false,
            status: 500,
            json: async () => ({ error: 'boom' }),
          };
        }
      }
      return okResponse;
    }) as unknown as typeof fetch;
    await flushPersistedConsoleActions();
    attempted.length = 0;

    await flushPersistedConsoleActions();
    expect(attempted).toEqual([]);

    retryFailedPersistedConsoleAction('b');
    await flushPersistedConsoleActions();
    expect({ attempted, stored: storedIds() }).toEqual({
      attempted: ['/api/b'],
      stored: [],
    });
  });

  it('passes keepalive to every request of a keepalive flush', async () => {
    ['a', 'b'].forEach((id) => {
      persistConsoleAction(makeAction(id));
    });
    const keepaliveFlags: unknown[] = [];
    global.fetch = jest.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        keepaliveFlags.push(init?.keepalive);
        return okResponse;
      },
    ) as unknown as typeof fetch;

    await flushPersistedConsoleActions({ keepalive: true });
    expect(keepaliveFlags).toEqual([true, true]);
  });
  it('stores the real server error for a gateway unavailable response', async () => {
    persistConsoleAction(makeAction('a'));
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'upstream down' }),
    })) as unknown as typeof fetch;

    expect(await flushPersistedConsoleActions()).not.toBe('offline');
    expect(
      loadPersistedConsoleActions().map((action) => ({
        id: action.id,
        failedReason: action.failedReason,
      })),
    ).toEqual([{ id: 'a', failedReason: 'upstream down' }]);
  });

  it('treats a request without a response within the timeout as a network failure and keeps the action pending', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      persistConsoleAction(makeAction('a'));
      const fetchMock = jest.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      await awaitPersistedConsoleAction('a');
      const outcome = flushPersistedConsoleActions();
      await waitUntilCalled(fetchMock);
      jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);
      // The timed-out submit is probed; the probe gets no answer either, so the
      while (
        !fetchMock.mock.calls.some(
          ([url]) => url === CONSOLE_CONNECTIVITY_PROBE_PATH,
        )
      ) {
        await new Promise<void>((resolve) => realSetImmediate(resolve));
      }
      jest.advanceTimersByTime(CONSOLE_CONNECTIVITY_PROBE_TIMEOUT_MS);

      expect(await outcome).toBe('offline');
      expect(storedIds()).toEqual(['a']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stores an action once when the same id is persisted twice, keeping its press order', () => {
    persistConsoleAction(makeAction('a'));
    persistConsoleAction(makeAction('b'));
    persistConsoleAction(makeAction('a'));
    expect(storedIds()).toEqual(['a', 'b']);
  });

  it('refreshes the durable store before a second tab flushes submits and after another tab removes one', async () => {
    const action = makeAction('cross-tab');
    setPersistedConsoleActionsForStory([]);
    persistConsoleAction(action);
    await awaitPersistedConsoleAction(action.id);

    const secondTabStore = createDurableSubmitQueueStore(() => indexedDB);
    expect((await secondTabStore.listActions()).map(({ id }) => id)).toEqual([
      action.id,
    ]);
    expect(loadPersistedConsoleActions()).toEqual([action]);

    await secondTabStore.removeAction(
      action.id,
      createSubmitRemovalAuditRecord(action.id, 'test'),
    );
    expect(await secondTabStore.listActions()).toEqual([]);
    const fetchMock = jest.fn(async (_url: string) => okResponse);
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(flushPersistedConsoleActions()).resolves.toBe('drained');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('attachment task entries', () => {
    const attachmentEntry = (id: string) => ({
      ...makeAction(id),
      apiPath: CREATE_TASK_WITH_ATTACHMENTS_PATH,
      requestBody: {
        pjcode: 'pj',
        title: 'T',
        actionId: id,
        attachmentCount: 1,
      },
    });
    const storedFile = () =>
      new File(['bytes'], 'a.txt', { type: 'text/plain' });

    afterEach(() => {
      setAttachmentTaskDeliverer(null);
    });

    it('replays through the attachment deliverer in press order and deletes the stored files only after success', async () => {
      await attachmentBlobStore.putAttachments('att-1', [storedFile()]);
      persistConsoleAction(attachmentEntry('att-1'));
      const replayed: string[] = [];
      setAttachmentTaskDeliverer(async (action) => {
        const files = await attachmentBlobStore.loadAttachments(action.id, 1);
        replayed.push(`${action.id}:${files[0].name}`);
      });

      expect(await flushPersistedConsoleActions()).toBe('drained');
      expect(replayed).toEqual(['att-1:a.txt']);
      await expect(
        attachmentBlobStore.loadAttachments('att-1', 1),
      ).rejects.toThrow('no longer stored');
    });

    it('keeps the stored files and the entry when the replay hits a network failure', async () => {
      await attachmentBlobStore.putAttachments('att-2', [storedFile()]);
      persistConsoleAction(attachmentEntry('att-2'));
      setAttachmentTaskDeliverer(async () => {
        throw new TypeError('Failed to fetch');
      });

      expect(await flushPersistedConsoleActions()).toBe('offline');
      expect(storedIds()).toEqual(['att-2']);
      expect(
        (await attachmentBlobStore.loadAttachments('att-2', 1)).length,
      ).toBe(1);
    });

    it('keeps the stored files and marks the entry failed with the reported reason when the replay reports a failure', async () => {
      await attachmentBlobStore.putAttachments('att-5', [storedFile()]);
      persistConsoleAction(attachmentEntry('att-5'));
      setAttachmentTaskDeliverer(async () => {
        throw new Error('The attachment a.txt could not be uploaded.');
      });

      expect(await flushPersistedConsoleActions()).toBe('drained');
      expect(
        loadPersistedConsoleActions().map((action) => action.failedReason),
      ).toEqual(['The attachment a.txt could not be uploaded.']);
      expect(
        (await attachmentBlobStore.loadAttachments('att-5', 1)).length,
      ).toBe(1);
    });

    it('marks the entry failed with a visible reason when no replay is available, and keeps it', async () => {
      persistConsoleAction(attachmentEntry('att-3'));

      expect(await flushPersistedConsoleActions()).toBe('drained');
      expect(
        loadPersistedConsoleActions().map((action) => action.failedReason),
      ).toEqual(['Creating a task with attachments is not available here.']);
    });

    it('deletes the stored files when the submit is discarded', async () => {
      await attachmentBlobStore.putAttachments('att-4', [storedFile()]);
      persistConsoleAction(attachmentEntry('att-4'));

      removePersistedConsoleAction('att-4');

      await expect(
        attachmentBlobStore.loadAttachments('att-4', 1),
      ).rejects.toThrow('no longer stored');
    });
  });

  it('still loads the stored submits when a legacy key is malformed, rejects with the failure, and keeps the legacy key', async () => {
    const legacyKey = 'console-action-delivery-queue';
    const legacyValue = '{"not":"a list"}';
    await durableSubmitQueueStore.putAction(makeAction('stored'));
    localStorage.setItem(legacyKey, legacyValue);

    await expect(hydrateConsoleActionQueue()).rejects.toThrow(
      'does not hold a list of submits',
    );
    expect(storedIds()).toEqual(['stored']);
    expect(localStorage.getItem(legacyKey)).toBe(legacyValue);
    localStorage.removeItem(legacyKey);
  });

  it('reports a failed save to the failure handler and rejects the awaited save', async () => {
    const failures: string[] = [];
    setPersistedSubmitFailureHandler((_action, cause) => {
      failures.push(cause instanceof Error ? cause.message : String(cause));
    });
    const putSpy = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockRejectedValueOnce(new Error('IndexedDB is full'));
    try {
      persistConsoleAction(makeAction('unsaved'));
      await expect(awaitPersistedConsoleAction('unsaved')).rejects.toThrow(
        'IndexedDB is full',
      );
      await whenPersistedWritesSettled();
      expect(failures).toEqual(['IndexedDB is full']);
    } finally {
      putSpy.mockRestore();
      setPersistedSubmitFailureHandler(null);
    }
  });

  it('counts a held submit as ahead of a later submit', async () => {
    persistConsoleAction(makeAction('held-ahead'));
    await whenPersistedWritesSettled();
    holdPersistedConsoleActions(['held-ahead']);
    persistConsoleAction(makeAction('later'));
    await whenPersistedWritesSettled();

    expect(hasPendingPersistedConsoleActionsAhead(['later'])).toBe(true);
    releasePersistedConsoleActions(['held-ahead']);
  });

  it('sends nothing behind a held submit, then sends in press order once it is released', async () => {
    persistConsoleAction(makeAction('first'));
    persistConsoleAction(makeAction('second'));
    await whenPersistedWritesSettled();
    holdPersistedConsoleActions(['first']);
    const fetchMock = jest.fn(async (_url: string) => okResponse);
    global.fetch = fetchMock as unknown as typeof fetch;

    expect(await flushPersistedConsoleActions()).toBe('drained');
    expect(fetchMock).not.toHaveBeenCalled();

    releasePersistedConsoleActions(['first']);
    expect(await flushPersistedConsoleActions()).toBe('drained');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/first',
      '/api/second',
    ]);
  });
});
