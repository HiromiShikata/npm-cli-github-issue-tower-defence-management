import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { ConsoleNetworkError } from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import {
  type AttachmentSubmissionProgress,
  persistAttachmentProgress,
  replayCreateTaskWithAttachments,
} from './ConsolePage';

jest.mock('../lib/attachmentBlobStore', () => ({
  attachmentBlobStore: {
    putAttachments: jest.fn(),
    loadAttachments: jest.fn(),
    deleteAttachments: jest.fn(),
  },
}));

const makeAction = (
  requestBody: Record<string, unknown>,
): ConsoleOfflineQueuedAction =>
  ({
    id: 'action-1',
    actionId: 'action-1',
    apiPath: '/console-create-task-with-attachments',
    requestBody: {
      pjcode: 'acme',
      nameWithOwner: 'acme/repo',
      title: 'Task with files',
      storyName: '',
      agentOptionId: null,
      body: null,
      actionId: 'action-1',
      attachmentCount: 1,
      ...requestBody,
    },
    message: 'Create task',
    color: 'blue',
    enqueuedAt: 0,
  }) as unknown as ConsoleOfflineQueuedAction;

describe('replayCreateTaskWithAttachments', () => {
  const loadAttachments = attachmentBlobStore.loadAttachments as jest.Mock;

  beforeEach(() => {
    loadAttachments.mockReset();
    loadAttachments.mockResolvedValue([
      new File(['x'], 'a.txt', { type: 'text/plain' }),
    ]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('loads the stored files for the action and reports a network failure as ConsoleNetworkError', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    await expect(
      replayCreateTaskWithAttachments(makeAction({})),
    ).rejects.toBeInstanceOf(ConsoleNetworkError);
    expect(loadAttachments).toHaveBeenCalledWith('action-1', 1);
  });

  it('rejects with the stored-files error when the attachment bytes are gone', async () => {
    loadAttachments.mockRejectedValue(
      new Error(
        'The attachment files for this task are no longer stored in this browser.',
      ),
    );
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      replayCreateTaskWithAttachments(makeAction({})),
    ).rejects.toThrow('no longer stored in this browser');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('saves the press-time progress into the persisted entry so a replay resumes without repeating a step', async () => {
    setPersistedConsoleActionsForStory([
      {
        id: 'action-1',
        actionId: 'action-1',
        apiPath: '/console-create-task-with-attachments',
        requestBody: { pjcode: 'acme', attachmentCount: 2 },
        message: 'Create task',
        color: 'blue',
        enqueuedAt: 0,
      },
    ] as unknown as ConsoleOfflineQueuedAction[]);
    const progress: AttachmentSubmissionProgress = {
      actionId: 'action-1',
      issueUrl: 'https://github.com/acme/repo/issues/9',
      uploadedMarkdownByFileName: new Map([['a.txt', '![a.txt](https://x/a)']]),
      commentedFileNames: new Set(['a.txt']),
      permanentFailureByFileName: new Map(),
    };
    persistAttachmentProgress('action-1', progress);
    progress.onProgress?.(progress);

    await whenPersistedWritesSettled();
    const stored = (await durableSubmitQueueStore.listActions()) as Array<{
      id: string;
      requestBody: { progress?: unknown };
    }>;
    expect(stored[0]?.requestBody.progress).toEqual({
      issueUrl: 'https://github.com/acme/repo/issues/9',
      uploaded: { 'a.txt': '![a.txt](https://x/a)' },
      commented: ['a.txt'],
      postCreationStepsIncomplete: false,
      permanentFailures: {},
    });
    localStorage.clear();
  });

  it('saves the permanent failures of the progress into the persisted entry', async () => {
    setPersistedConsoleActionsForStory([
      {
        id: 'action-1',
        actionId: 'action-1',
        apiPath: '/console-create-task-with-attachments',
        requestBody: { pjcode: 'acme', attachmentCount: 2 },
        message: 'Create task',
        color: 'blue',
        enqueuedAt: 0,
      },
    ] as unknown as ConsoleOfflineQueuedAction[]);
    const progress: AttachmentSubmissionProgress = {
      actionId: 'action-1',
      issueUrl: 'https://github.com/acme/repo/issues/9',
      uploadedMarkdownByFileName: new Map([['a.txt', '![a.txt](https://x/a)']]),
      commentedFileNames: new Set(['a.txt']),
      permanentFailureByFileName: new Map([['b.txt', 'HTTP 422 reason']]),
    };
    persistAttachmentProgress('action-1', progress);
    progress.onProgress?.(progress);

    await whenPersistedWritesSettled();
    const stored = (await durableSubmitQueueStore.listActions()) as Array<{
      id: string;
      requestBody: { progress?: { permanentFailures?: unknown } };
    }>;
    expect(stored[0]?.requestBody.progress?.permanentFailures).toEqual({
      'b.txt': 'HTTP 422 reason',
    });
    localStorage.clear();
  });

  it('sends no request when a seeded replay already has every upload, comment and the issue', async () => {
    const fetchMock = jest.fn(async (_input: RequestInfo | URL) => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '{}',
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await replayCreateTaskWithAttachments(
      makeAction({
        progress: {
          issueUrl: 'https://github.com/acme/repo/issues/9',
          uploaded: { 'a.txt': '![a.txt](https://x/a)' },
          commented: ['a.txt'],
        },
      }),
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs only the incomplete post-creation step of a seeded replay', async () => {
    const fetchMock = jest.fn(async (_input: RequestInfo | URL) => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '{}',
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await replayCreateTaskWithAttachments(
      makeAction({
        storyName: 'Story A',
        progress: {
          issueUrl: 'https://github.com/acme/repo/issues/9',
          uploaded: { 'a.txt': '![a.txt](https://x/a)' },
          commented: ['a.txt'],
          postCreationStepsIncomplete: true,
        },
      }),
    ).catch(() => undefined);

    expect(fetchMock).toHaveBeenCalled();
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/api/createissue'))).toBe(true);
    expect(urls.some((url) => url.includes('upload'))).toBe(false);
    expect(urls.some((url) => url.includes('comment'))).toBe(false);
  });
});
