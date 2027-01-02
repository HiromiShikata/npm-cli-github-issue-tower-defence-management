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

import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { recordClientDiagnostic } from '../lib/clientDiagnostics';
import { COMMENT_OPERATION_PATH } from '../lib/consoleApi';
import {
  deliverPersistedConsoleAction,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  persistConsoleActionAndWait,
  retryFailedPersistedConsoleAction,
  savePersistedConsoleActions,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

jest.mock('../lib/clientDiagnostics', () => {
  const actual = jest.requireActual('../lib/clientDiagnostics');
  return {
    ...actual,
    flushClientDiagnostics: jest.fn(() => Promise.resolve()),
    recordClientDiagnostic: jest.fn(),
  };
});

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const ACTION_ID = 'missing-files-comment-1';
const HELD_ID = 'held-missing-1';
const HELD_BODY = `note text\n![shot.png](held-attachment:${HELD_ID})`;
const UPLOADED_MARKDOWN =
  '![shot.png](https://github.com/user-attachments/assets/shot-2)';
const MISSING_NOTICE = /no longer stored in this browser/;

const BACKOFF_STEPS_MS: ReadonlyArray<number> = [
  30_000, 60_000, 120_000, 300_000,
];

const response = (body: unknown, ok = true): Response =>
  ({
    ok,
    status: ok ? 200 : 500,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as Response;

const commentAction = (): ConsoleOfflineQueuedAction => ({
  id: ACTION_ID,
  actionId: ACTION_ID,
  message: 'comment with a held image',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: ITEM_URL,
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: COMMENT_OPERATION_PATH,
  requestBody: {
    pjcode: 'pj',
    url: ITEM_URL,
    body: HELD_BODY,
    actionId: ACTION_ID,
  },
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let round = 0; round < 10; round += 1) {
      await whenPersistedWritesSettled();
      await new Promise<void>((resolve) => {
        realSetImmediate(resolve);
      });
    }
  });
};

const storedAction = (): ConsoleOfflineQueuedAction | undefined =>
  loadPersistedConsoleActions().find(({ id }) => id === ACTION_ID);

describe('a comment whose held image files are missing from this browser', () => {
  let originalFetch: typeof fetch;
  let commentPosts: number;

  beforeEach(async () => {
    localStorage.clear();
    await attachmentBlobStore.deleteAttachments(HELD_ID);
    (recordClientDiagnostic as jest.Mock).mockClear();
    originalFetch = global.fetch;
    commentPosts = 0;
    const uploadFetch = jest.fn(
      async (url: RequestInfo | URL, _init?: RequestInit) => {
        const requestUrl = String(url);
        if (requestUrl === '/api/upload')
          return response({
            ok: true,
            results: [
              {
                fileName: 'shot.png',
                status: 'uploaded',
                markdown: UPLOADED_MARKDOWN,
              },
            ],
          });
        if (requestUrl === COMMENT_OPERATION_PATH) commentPosts += 1;
        return response({ ok: true, commentPosted: true, statusSet: true });
      },
    );
    global.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(url, init)) as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
    await attachmentBlobStore.deleteAttachments(HELD_ID);
    await whenPersistedWritesSettled();
    localStorage.clear();
  });

  const automaticRetriesOf = (): number =>
    (recordClientDiagnostic as jest.Mock).mock.calls.filter(
      ([fields]: [{ type: string; actionId?: string }]) =>
        fields.type === 'submit_auto_retried' && fields.actionId === ACTION_ID,
    ).length;

  const heldReadsSpy = (): jest.SpiedFunction<
    typeof attachmentBlobStore.loadAttachments
  > => jest.spyOn(attachmentBlobStore, 'loadAttachments');

  const heldReadsOf = (
    spy: jest.SpiedFunction<typeof attachmentBlobStore.loadAttachments>,
  ): number => spy.mock.calls.filter(([heldId]) => heldId === HELD_ID).length;

  const missingNoticeCountOf = (
    error: ReadonlyArray<{ reason: string }>,
  ): number =>
    error.filter((notice) => MISSING_NOTICE.test(notice.reason)).length;

  const advanceThroughBackoff = async (): Promise<void> => {
    for (const stepMs of BACKOFF_STEPS_MS) {
      await act(async () => {
        jest.advanceTimersByTime(stepMs);
      });
      await settle();
    }
  };

  it('an old stored entry without the refusal flag gets one automatic attempt and one notice on page load, then no further attempt', async () => {
    await persistConsoleActionAndWait(commentAction());
    await flushPersistedConsoleActions();
    expect(storedAction()?.failedReason).toMatch(MISSING_NOTICE);
    savePersistedConsoleActions(
      loadPersistedConsoleActions().map((action) =>
        action.id === ACTION_ID
          ? { ...action, definitiveRefusal: undefined }
          : action,
      ),
    );
    expect(storedAction()?.definitiveRefusal).toBeUndefined();
    const postsBeforeLoad = commentPosts;
    const reads = heldReadsSpy();
    const readsBeforeLoad = heldReadsOf(reads);

    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    expect(automaticRetriesOf()).toBe(1);
    expect(heldReadsOf(reads) - readsBeforeLoad).toBe(1);
    expect(missingNoticeCountOf(result.current.error)).toBe(1);

    await advanceThroughBackoff();

    expect(automaticRetriesOf()).toBe(1);
    expect(heldReadsOf(reads) - readsBeforeLoad).toBe(1);
    expect(missingNoticeCountOf(result.current.error)).toBe(1);
    expect(commentPosts).toBe(postsBeforeLoad);
    const refused = storedAction();
    expect(refused?.definitiveRefusal).toBe(true);
    expect(refused?.requestBody.body).toBe(HELD_BODY);
  });

  it('after a reload of an already refused entry there is no new attempt and no new notice, and the text stays in the not-sent list until a manual retry sends it once', async () => {
    await persistConsoleActionAndWait(commentAction());
    await flushPersistedConsoleActions();
    expect(storedAction()?.definitiveRefusal).toBe(true);
    const postsBeforeLoad = commentPosts;
    const reads = heldReadsSpy();
    const readsBeforeLoad = heldReadsOf(reads);

    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    await advanceThroughBackoff();

    expect(automaticRetriesOf()).toBe(0);
    expect(heldReadsOf(reads)).toBe(readsBeforeLoad);
    expect(missingNoticeCountOf(result.current.error)).toBe(0);
    expect(commentPosts).toBe(postsBeforeLoad);
    const notSent = result.current.consoleFailedSubmits.find(
      ({ id }) => id === ACTION_ID,
    );
    expect(notSent?.requestBody.body).toBe(HELD_BODY);
    expect(notSent?.failedReason).toMatch(MISSING_NOTICE);

    await attachmentBlobStore.putAttachments(HELD_ID, [
      new File(['png'], 'shot.png', { type: 'image/png' }),
    ]);
    retryFailedPersistedConsoleAction(ACTION_ID);
    const retried = storedAction();
    expect(retried).toBeDefined();
    await expect(
      deliverPersistedConsoleAction(retried as ConsoleOfflineQueuedAction),
    ).resolves.toEqual(expect.objectContaining({ ok: true }));
    expect(commentPosts).toBe(postsBeforeLoad + 1);
  });
});
