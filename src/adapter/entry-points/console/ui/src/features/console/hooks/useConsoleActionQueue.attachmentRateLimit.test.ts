import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { ConsoleAttachmentTransientFailureError } from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import {
  CREATE_TASK_WITH_ATTACHMENTS_PATH,
  setAttachmentTaskDeliverer,
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  type ConsoleOfflinePayload,
  type ConsoleOfflineQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

jest.mock('../lib/attachmentBlobStore', () => ({
  attachmentBlobStore: {
    putAttachments: jest.fn(),
    loadAttachments: jest.fn(),
    deleteAttachments: jest.fn(),
  },
}));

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

const ISSUE_URL = 'https://github.com/acme-labs/portal/issues/42';
const ACTION_ID = 'att-rate-limit-1';
const RATE_LIMIT_REASON = `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: big.png (asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)).`;
const START_EPOCH_MS = Date.UTC(2026, 11, 8, 3, 14, 0);
const ONE_MINUTE_MS = 60 * 1000;
const WAIT_MS = 10 * ONE_MINUTE_MS;
const RETRY_NOT_BEFORE_EPOCH_MS = START_EPOCH_MS + WAIT_MS;

const attachmentEntry = (
  overrides: Partial<ConsoleOfflineQueuedAction> = {},
): ConsoleOfflineQueuedAction => ({
  id: ACTION_ID,
  actionId: ACTION_ID,
  message: 'Creating task — with attachment',
  color: 'blue',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/acme-labs/portal',
  projectItemId: '',
  itemNumber: 0,
  itemTitle: null,
  repo: 'portal',
  nameWithOwner: 'acme-labs/portal',
  isPr: false,
  apiPath: CREATE_TASK_WITH_ATTACHMENTS_PATH,
  requestBody: {
    pjcode: 'acme',
    nameWithOwner: 'acme-labs/portal',
    title: 'New task',
    storyName: '',
    actionId: ACTION_ID,
    attachmentCount: 1,
    progress: { issueUrl: ISSUE_URL, uploaded: {}, commented: [] },
  },
  ...overrides,
});

const transientFailure = (
  rateLimited: boolean,
  retryNotBeforeEpochMs: number | null,
  hasPermanentFailure = false,
): ConsoleAttachmentTransientFailureError =>
  new ConsoleAttachmentTransientFailureError(RATE_LIMIT_REASON, {
    rateLimited,
    retryNotBeforeEpochMs,
    hasPermanentFailure,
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

const advanceByMs = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
};

const fireVisible = async (): Promise<void> => {
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle();
};

const fireOnline = async (): Promise<void> => {
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await settle();
};

const storedEntries = async (): Promise<ConsoleOfflineQueuedAction[]> =>
  durableSubmitQueueStore.listActions();

describe('useConsoleActionQueue attachment submit that fails transiently with a rate limit', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START_EPOCH_MS);
    localStorage.clear();
    (attachmentBlobStore.loadAttachments as jest.Mock).mockResolvedValue([]);
  });

  afterEach(() => {
    setAttachmentTaskDeliverer(null);
    jest.useRealTimers();
    localStorage.clear();
  });

  it('shows no error toast on the first failure, lists the entry as not sent and persists the reported wait', async () => {
    const deliver = jest.fn(async () => {
      throw transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS);
    });
    setAttachmentTaskDeliverer(deliver);
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);

    expect(deliver).toHaveBeenCalledTimes(1);
    expect(result.current.error).toEqual([]);
    expect(
      result.current.consoleFailedSubmits.map((s) => [s.id, s.failedReason]),
    ).toEqual([[ACTION_ID, RATE_LIMIT_REASON]]);
    const stored = await storedEntries();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      failedReason: RATE_LIMIT_REASON,
      rateLimited: true,
      retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
    });
  });

  it('shows the red error toast on the first failure when a permanent failure comes with the rate-limited one, and still persists the reported wait', async () => {
    const deliver = jest.fn(async () => {
      throw transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS, true);
    });
    setAttachmentTaskDeliverer(deliver);
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);

    expect(deliver).toHaveBeenCalledTimes(1);
    expect(result.current.error).toHaveLength(1);
    expect(result.current.error[0]).toMatchObject({
      reason: expect.stringContaining(RATE_LIMIT_REASON),
    });
    const stored = await storedEntries();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      failedReason: RATE_LIMIT_REASON,
      rateLimited: true,
      retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
    });
  });

  it('shows the red error toast when a permanent failure is found on the auto-retry round after a silent first rate-limited failure, and still persists the new wait', async () => {
    const secondWaitEpochMs = RETRY_NOT_BEFORE_EPOCH_MS + WAIT_MS;
    const deliver = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS))
      .mockRejectedValueOnce(transientFailure(true, secondWaitEpochMs, true))
      .mockResolvedValue(undefined);
    setAttachmentTaskDeliverer(deliver);
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);
    const toastsAfterFirstFailure = result.current.error.length;
    await advanceByMs(WAIT_MS + 1000);

    expect(deliver).toHaveBeenCalledTimes(2);
    expect(toastsAfterFirstFailure).toBe(0);
    expect(result.current.error).toHaveLength(1);
    expect(result.current.error[0]).toMatchObject({
      reason: expect.stringContaining(RATE_LIMIT_REASON),
    });
    const stored = await storedEntries();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      failedReason: RATE_LIMIT_REASON,
      rateLimited: true,
      retryNotBeforeEpochMs: secondWaitEpochMs,
    });
  });

  it.each<[string, () => Promise<void>]>([
    ['the page becomes visible', fireVisible],
    ['the browser comes back online', fireOnline],
  ])(
    'does not send again before the reported time when %s, and sends once after it, delivering with no error toast',
    async (_name, trigger) => {
      const deliver = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(
          transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS),
        )
        .mockResolvedValue(undefined);
      setAttachmentTaskDeliverer(deliver);
      setPersistedConsoleActionsForStory([attachmentEntry()]);

      const { result } = renderHook(() => useConsoleActionQueue());
      await settle();
      await trigger();
      await advanceByMs(5 * ONE_MINUTE_MS);
      await trigger();
      await advanceByMs(4 * ONE_MINUTE_MS);
      await trigger();
      const sendsBeforeTime = deliver.mock.calls.length;
      await advanceByMs(ONE_MINUTE_MS + 1000);

      expect(sendsBeforeTime).toBe(1);
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(result.current.error).toEqual([]);
      expect(result.current.consoleFailedSubmits).toEqual([]);
      expect(await storedEntries()).toEqual([]);
    },
  );

  it('keeps waiting for the reported time across repeated rate-limited failures and never shows a toast', async () => {
    const secondWaitEpochMs = RETRY_NOT_BEFORE_EPOCH_MS + WAIT_MS;
    const deliver = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS))
      .mockRejectedValueOnce(transientFailure(true, secondWaitEpochMs))
      .mockResolvedValue(undefined);
    setAttachmentTaskDeliverer(deliver);
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    await advanceByMs(WAIT_MS + 1000);
    const sendsAfterFirstWait = deliver.mock.calls.length;
    const toastsAfterAutoRetry = result.current.error.length;
    await fireVisible();
    await fireOnline();
    await advanceByMs(WAIT_MS - 5000);
    const sendsBeforeSecondWait = deliver.mock.calls.length;
    await advanceByMs(10_000);

    expect({
      sendsAfterFirstWait,
      toastsAfterAutoRetry,
      sendsBeforeSecondWait,
      sendsAfterSecondWait: deliver.mock.calls.length,
      toastsAtEnd: result.current.error.length,
      failedAtEnd: result.current.consoleFailedSubmits.length,
    }).toEqual({
      sendsAfterFirstWait: 2,
      toastsAfterAutoRetry: 0,
      sendsBeforeSecondWait: 2,
      sendsAfterSecondWait: 3,
      toastsAtEnd: 0,
      failedAtEnd: 0,
    });
  });

  it('waits at least the first backoff step when no wait is reported, ignores visible and online meanwhile, and sends after the ladder step', async () => {
    const deliver = jest
      .fn<Promise<void>, []>()
      .mockRejectedValue(transientFailure(true, null));
    setAttachmentTaskDeliverer(deliver);
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const stored = await storedEntries();
    await advanceByMs(20_000);
    await fireVisible();
    await fireOnline();
    const sendsBeforeFirstStep = deliver.mock.calls.length;
    await advanceByMs(41_000);

    expect(stored[0].rateLimited).toBe(true);
    expect(stored[0].retryNotBeforeEpochMs).toBeGreaterThanOrEqual(
      START_EPOCH_MS + 30_000,
    );
    expect(stored[0].retryNotBeforeEpochMs).toBeLessThanOrEqual(
      START_EPOCH_MS + 60_000,
    );
    expect(sendsBeforeFirstStep).toBe(1);
    expect(deliver.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(result.current.error).toEqual([]);
  });

  it.each<[string, number, number]>([
    ['a time still in the future', RETRY_NOT_BEFORE_EPOCH_MS, 0],
    ['a time already passed', START_EPOCH_MS - 1000, 1],
  ])(
    'after a reload honours the persisted wait of %s on page load: %s sends',
    async (_name, retryNotBeforeEpochMs, expectedSendsOnPageLoad) => {
      const deliver = jest.fn(async () => {
        throw transientFailure(true, retryNotBeforeEpochMs + WAIT_MS);
      });
      setAttachmentTaskDeliverer(deliver);
      setPersistedConsoleActionsForStory([
        attachmentEntry({
          failedReason: RATE_LIMIT_REASON,
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      ]);

      const { result } = renderHook(() => useConsoleActionQueue());
      await settle();
      await fireVisible();
      await fireOnline();

      expect(deliver).toHaveBeenCalledTimes(expectedSendsOnPageLoad);
      expect(result.current.error).toEqual([]);
      expect(result.current.consoleFailedSubmits.map((s) => s.id)).toEqual([
        ACTION_ID,
      ]);
    },
  );

  it('sends a persisted rate-limited entry once its persisted time has passed after the reload', async () => {
    const deliver = jest.fn(async () => undefined);
    setAttachmentTaskDeliverer(deliver);
    setPersistedConsoleActionsForStory([
      attachmentEntry({
        failedReason: RATE_LIMIT_REASON,
        rateLimited: true,
        retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
      }),
    ]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const sendsOnPageLoad = deliver.mock.calls.length;
    await advanceByMs(WAIT_MS + 1000);

    expect(sendsOnPageLoad).toBe(0);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(result.current.consoleFailedSubmits).toEqual([]);
    expect(await storedEntries()).toEqual([]);
  });

  it('keeps a transient failure that is not rate limited without a toast, without a persisted wait, and sends again at once when the page becomes visible', async () => {
    const deliver = jest
      .fn<Promise<void>, []>()
      .mockRejectedValue(transientFailure(false, null));
    setAttachmentTaskDeliverer(deliver);
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);
    const stored = await storedEntries();
    const sendsBeforeVisible = deliver.mock.calls.length;
    await fireVisible();

    expect(result.current.error).toEqual([]);
    expect(stored).toHaveLength(1);
    expect(stored[0].failedReason).toBe(RATE_LIMIT_REASON);
    expect(stored[0].rateLimited === true).toBe(false);
    expect(stored[0].retryNotBeforeEpochMs).toBeUndefined();
    expect(deliver.mock.calls.length).toBe(sendsBeforeVisible + 1);
  });

  it.each<[string, (queue: ReturnType<typeof useConsoleActionQueue>) => void]>([
    ['Retry', (queue) => queue.retryFailedSubmit(ACTION_ID)],
    ['Retry all', (queue) => queue.retryAllFailedSubmits()],
  ])(
    'sends at once on a manual %s before the reported time and shows no toast when it fails again, storing the new wait',
    async (_name, retry) => {
      const nextWaitEpochMs = START_EPOCH_MS + 2 * WAIT_MS;
      const deliver = jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(
          transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS),
        )
        .mockRejectedValue(transientFailure(true, nextWaitEpochMs));
      setAttachmentTaskDeliverer(deliver);
      setPersistedConsoleActionsForStory([attachmentEntry()]);

      const { result } = renderHook(() => useConsoleActionQueue());
      await settle();
      const sendsBeforeRetry = deliver.mock.calls.length;
      act(() => {
        retry(result.current);
      });
      await settle();
      await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);

      expect(sendsBeforeRetry).toBe(1);
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(result.current.error).toEqual([]);
      expect(result.current.consoleFailedSubmits.map((s) => s.id)).toEqual([
        ACTION_ID,
      ]);
      expect((await storedEntries())[0]).toMatchObject({
        rateLimited: true,
        retryNotBeforeEpochMs: nextWaitEpochMs,
      });
    },
  );

  it('shows no error toast and waits for the reported time when the live commit of the submit fails with the rate-limited error', async () => {
    const deliver = jest.fn(async () => undefined);
    setAttachmentTaskDeliverer(deliver);
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const {
      id: _ignored,
      failedReason: _unused,
      ...payload
    } = attachmentEntry() as ConsoleOfflineQueuedAction;
    const offlinePayload = payload as ConsoleOfflinePayload;

    act(() => {
      result.current.enqueue({
        message: 'Creating task — "live"',
        color: 'blue',
        commit: () =>
          Promise.reject(transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS)),
        advance: () => undefined,
        offline: [offlinePayload],
      });
    });
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);
    await fireVisible();
    await fireOnline();
    await advanceByMs(4 * ONE_MINUTE_MS);
    const sendsBeforeTime = deliver.mock.calls.length;
    const toastsBeforeTime = result.current.error.length;
    const storedBeforeTime = await storedEntries();
    await advanceByMs(WAIT_MS);

    expect(toastsBeforeTime).toBe(0);
    expect(sendsBeforeTime).toBe(0);
    expect(storedBeforeTime).toHaveLength(1);
    expect(storedBeforeTime[0]).toMatchObject({
      rateLimited: true,
      retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
    });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(result.current.error).toEqual([]);
  });

  it('shows no error toast when the live commit fails with a transient error that is not rate limited', async () => {
    setAttachmentTaskDeliverer(
      jest.fn(async () => {
        throw transientFailure(false, null);
      }),
    );
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();
    const {
      id: _ignored,
      failedReason: _unused,
      ...payload
    } = attachmentEntry() as ConsoleOfflineQueuedAction;
    const offlinePayload = payload as ConsoleOfflinePayload;

    act(() => {
      result.current.enqueue({
        message: 'Creating task — "live"',
        color: 'blue',
        commit: () => Promise.reject(transientFailure(false, null)),
        advance: () => undefined,
        offline: [offlinePayload],
      });
    });
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);

    expect(result.current.error).toEqual([]);
    expect(result.current.consoleFailedSubmits.map((s) => s.id)).toEqual([
      ACTION_ID,
    ]);
  });

  it('delivers a later operation while an attachment submit waits on HTTP 429', async () => {
    const attachmentDeliver = jest
      .fn<Promise<void>, []>()
      .mockRejectedValue(transientFailure(true, RETRY_NOT_BEFORE_EPOCH_MS));
    setAttachmentTaskDeliverer(attachmentDeliver);
    setPersistedConsoleActionsForStory([attachmentEntry()]);
    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    const laterPayload = attachmentEntry({
      id: 'later-operation',
      actionId: 'later-operation',
      message: 'Later operation',
      apiPath: '/api/triage',
      requestBody: {
        pjcode: 'acme',
        action: 'close',
        issueUrl: ISSUE_URL,
        projectItemId: 'project-item-later',
        actionId: 'later-operation',
      },
    });
    const laterCommit = jest
      .fn<Promise<void>, []>()
      .mockResolvedValue(undefined);
    act(() => {
      result.current.enqueue({
        message: laterPayload.message,
        color: laterPayload.color,
        commit: laterCommit,
        advance: jest.fn(),
        offline: [laterPayload],
      });
    });
    await advanceByMs(ACTION_TOAST_DELAY_MS + 1000);

    expect(attachmentDeliver).toHaveBeenCalledTimes(1);
    expect(laterCommit).toHaveBeenCalledTimes(1);
    expect(
      result.current.consoleFailedSubmits.map((submit) => submit.id),
    ).toEqual([ACTION_ID]);
  });
});
