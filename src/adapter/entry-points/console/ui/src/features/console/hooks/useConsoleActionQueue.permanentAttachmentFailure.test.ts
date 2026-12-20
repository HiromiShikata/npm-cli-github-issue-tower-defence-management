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
import * as consoleApi from '../lib/consoleApi';
import { ConsoleAttachmentPermanentFailureError } from '../lib/consoleApi';
import {
  nextAutoRetryAt,
  selectAutoRetryableSubmits,
} from '../logic/failedSubmitAutoRetry';
import { replayCreateTaskWithAttachments } from '../pages/ConsolePage';
import {
  CREATE_TASK_WITH_ATTACHMENTS_PATH,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  persistConsoleAction,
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
const POLICY_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';
const RATE_LIMIT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const ACTION_ID = 'att-permanent-1';

const makeFile = (name: string): File => {
  const file = new File(['x'], name);
  (file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer =
    async () => new Uint8Array([120]).buffer;
  return file;
};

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

describe('a task with an attachment that failed permanently in the persisted queue', () => {
  const loadAttachments = attachmentBlobStore.loadAttachments as jest.Mock;
  let attachmentRequests: string[];

  beforeEach(() => {
    localStorage.clear();
    attachmentRequests = [];
    loadAttachments.mockReset();
    loadAttachments.mockResolvedValue([makeFile('big.png')]);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(consoleApi, 'postConsoleComment').mockResolvedValue({
      posted: true,
      comment: {
        id: 1,
        author: 'bot',
        body: 'x',
        createdAt: '2026-06-19T00:00:00.000Z',
      },
    });
  });

  afterEach(() => {
    setAttachmentTaskDeliverer(null);
    jest.restoreAllMocks();
    localStorage.clear();
  });

  const failUploadWith = (failure: Error): void => {
    jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => {
        attachmentRequests.push(request.fileName);
        throw failure;
      });
  };

  it('keeps a permanently failed attachment submit as a definitive refusal that the automatic retry never selects', async () => {
    setAttachmentTaskDeliverer(replayCreateTaskWithAttachments);
    failUploadWith(new ConsoleAttachmentPermanentFailureError(POLICY_REASON));
    persistConsoleAction(attachmentEntry());

    await flushPersistedConsoleActions();

    const failed = loadPersistedConsoleActions();
    expect(failed).toHaveLength(1);
    expect(failed[0].definitiveRefusal).toBe(true);
    expect(failed[0].failedReason).toBe(
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: big.png (${POLICY_REASON}).`,
    );
    expect(attachmentRequests).toEqual(['big.png']);
    for (const trigger of [
      'page_load',
      'online',
      'visible',
      'backoff',
    ] as const) {
      expect(
        selectAutoRetryableSubmits(
          failed,
          new Map(),
          Number.MAX_SAFE_INTEGER,
          trigger,
        ),
      ).toEqual([]);
    }
    expect(nextAutoRetryAt(failed, new Map(), 0)).toBeNull();
  });

  it('keeps a transiently failed attachment submit retryable and selected by the automatic retry', async () => {
    setAttachmentTaskDeliverer(replayCreateTaskWithAttachments);
    failUploadWith(new Error(RATE_LIMIT_REASON));
    persistConsoleAction(attachmentEntry());

    await flushPersistedConsoleActions();

    const failed = loadPersistedConsoleActions();
    expect(failed).toHaveLength(1);
    expect(failed[0].definitiveRefusal).not.toBe(true);
    expect(failed[0].failedReason).toBe(
      `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: big.png (${RATE_LIMIT_REASON}).`,
    );
    expect(
      selectAutoRetryableSubmits(failed, new Map(), 1000, 'page_load'),
    ).toHaveLength(1);
    expect(nextAutoRetryAt(failed, new Map(), 0)).not.toBeNull();
  });

  it('does not run the delivery of a permanently failed submit again on page load or after any backoff', async () => {
    jest.useFakeTimers();
    try {
      const deliver = jest.fn(async () => {
        throw new ConsoleAttachmentPermanentFailureError(
          'could not be attached and will not be retried',
        );
      });
      setAttachmentTaskDeliverer(deliver);
      setPersistedConsoleActionsForStory([
        attachmentEntry({
          failedReason: 'could not be attached and will not be retried',
          definitiveRefusal: true,
        }),
      ]);

      const { result } = renderHook(() => useConsoleActionQueue());
      await settle();
      for (let step = 0; step < 6; step += 1) {
        await act(async () => {
          jest.advanceTimersByTime(5 * 60 * 1000);
        });
        await settle();
      }

      expect(deliver).not.toHaveBeenCalled();
      expect(result.current.consoleFailedSubmits.map((s) => s.id)).toEqual([
        ACTION_ID,
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the permanent failure reason as an error and does not re-send it automatically after its first replay', async () => {
    jest.useFakeTimers();
    try {
      const deliver = jest.fn(async () => {
        throw new ConsoleAttachmentPermanentFailureError(
          'could not be attached and will not be retried; attach them again',
        );
      });
      setAttachmentTaskDeliverer(deliver);
      setPersistedConsoleActionsForStory([
        attachmentEntry({ failedReason: 'earlier transient failure' }),
      ]);

      const { result } = renderHook(() => useConsoleActionQueue());
      await settle();
      const sendsAfterPageLoad = deliver.mock.calls.length;
      for (let step = 0; step < 6; step += 1) {
        await act(async () => {
          jest.advanceTimersByTime(5 * 60 * 1000);
        });
        await settle();
      }

      expect(sendsAfterPageLoad).toBe(1);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(
        result.current.consoleFailedSubmits.map((s) => s.definitiveRefusal),
      ).toEqual([true]);
      expect(result.current.error.map((e) => e.reason)).toEqual([
        'could not be attached and will not be retried; attach them again',
      ]);
    } finally {
      jest.useRealTimers();
    }
  });
});
