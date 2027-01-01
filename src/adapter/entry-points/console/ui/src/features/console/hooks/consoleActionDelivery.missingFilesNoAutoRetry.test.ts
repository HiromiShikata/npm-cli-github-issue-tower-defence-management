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
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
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
    }) as unknown as typeof fetch;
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

  it('is not resent automatically, keeps its text with the red notice, and sends once on manual retry', async () => {
    await persistConsoleActionAndWait(commentAction());
    await flushPersistedConsoleActions();
    expect(storedAction()?.failedReason).toMatch(MISSING_NOTICE);
    const postsAfterFirstFailure = commentPosts;

    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    const automaticRetriesPerCheckpoint: number[] = [automaticRetriesOf()];
    for (const stepMs of BACKOFF_STEPS_MS) {
      await act(async () => {
        jest.advanceTimersByTime(stepMs);
      });
      await settle();
      automaticRetriesPerCheckpoint.push(automaticRetriesOf());
    }
    expect(automaticRetriesPerCheckpoint).toEqual(
      new Array<number>(BACKOFF_STEPS_MS.length + 1).fill(0),
    );
    expect(commentPosts).toBe(postsAfterFirstFailure);

    const failed = storedAction();
    expect(failed?.requestBody.body).toBe(HELD_BODY);
    expect(failed?.definitiveRefusal).toBe(true);
    expect(failed?.failedReason).toMatch(MISSING_NOTICE);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (
        result.current.error.some((notice) =>
          MISSING_NOTICE.test(notice.reason),
        )
      ) {
        break;
      }
      await settle();
    }
    expect(result.current.error.length).toBeGreaterThan(0);
    expect(
      result.current.error.every((notice) =>
        MISSING_NOTICE.test(notice.reason),
      ),
    ).toBe(true);

    await attachmentBlobStore.putAttachments(HELD_ID, [
      new File(['png'], 'shot.png', { type: 'image/png' }),
    ]);
    retryFailedPersistedConsoleAction(ACTION_ID);
    const retried = storedAction();
    expect(retried).toBeDefined();
    await expect(
      deliverPersistedConsoleAction(retried as ConsoleOfflineQueuedAction),
    ).resolves.toEqual(expect.objectContaining({ ok: true }));
    expect(commentPosts).toBe(postsAfterFirstFailure + 1);
  });
});
