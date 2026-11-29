import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { ConsoleNetworkError } from '../lib/consoleApi';
import { replayCreateTaskWithAttachments } from './ConsolePage';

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
    global.fetch = jest.fn() as unknown as typeof fetch;

    await expect(
      replayCreateTaskWithAttachments(makeAction({})),
    ).rejects.toThrow('no longer stored in this browser');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
