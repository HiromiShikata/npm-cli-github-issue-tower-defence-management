import { createSubmitRemovalAuditRecord } from '../lib/clientDiagnostics';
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
import { ConsoleNetworkError } from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import {
  CREATE_TASK_WITH_ATTACHMENTS_PATH,
  setAttachmentTaskDeliverer,
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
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

describe('useConsoleActionQueue attachment submit failure behaviour kept by the rate-limit wait change', () => {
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

  it('shows the error toast of a plain failure of the attachment submit and lists the entry as failed without a rate-limit wait', async () => {
    setAttachmentTaskDeliverer(
      jest.fn(async () => {
        throw new Error(RATE_LIMIT_REASON);
      }),
    );
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    expect(result.current.error.map((e) => e.reason)).toEqual([
      RATE_LIMIT_REASON,
    ]);
    expect(result.current.consoleFailedSubmits.map((s) => s.id)).toEqual([
      ACTION_ID,
    ]);
    const stored = await durableSubmitQueueStore.listActions();
    expect(Object.keys(stored[0])).not.toContain('retryNotBeforeEpochMs');
  });

  it.each<[string, () => Promise<void>]>([
    ['the page becomes visible', fireVisible],
    ['the browser comes back online', fireOnline],
  ])(
    'sends a plainly failed attachment submit again at once when %s',
    async (_name, trigger) => {
      const deliver = jest.fn(async () => {
        throw new Error(RATE_LIMIT_REASON);
      });
      setAttachmentTaskDeliverer(deliver);
      setPersistedConsoleActionsForStory([attachmentEntry()]);

      renderHook(() => useConsoleActionQueue());
      await settle();
      const sendsBeforeTrigger = deliver.mock.calls.length;
      await trigger();

      expect(deliver.mock.calls.length).toBe(sendsBeforeTrigger + 1);
    },
  );

  it('keeps a network error of the attachment submit queued as pending without an error toast', async () => {
    setAttachmentTaskDeliverer(
      jest.fn(async () => {
        throw new ConsoleNetworkError('upload timed out');
      }),
    );
    setPersistedConsoleActionsForStory([attachmentEntry()]);

    const { result } = renderHook(() => useConsoleActionQueue());
    await settle();

    expect({
      failed: result.current.consoleFailedSubmits.map((s) => s.id),
      queued: result.current.consoleQueuedSubmits.map((s) => s.id),
      toasts: result.current.error.map((e) => e.reason),
    }).toEqual({ failed: [], queued: [ACTION_ID], toasts: [] });
  });

  it('round-trips the fields of a persisted action through the durable store unchanged', async () => {
    const entry = attachmentEntry({ failedReason: RATE_LIMIT_REASON });

    await durableSubmitQueueStore.putAction(entry);

    expect(await durableSubmitQueueStore.listActions()).toEqual([entry]);
    await durableSubmitQueueStore.removeAction(
      entry.id,
      createSubmitRemovalAuditRecord(entry.id, 'test'),
    );
  });
});
