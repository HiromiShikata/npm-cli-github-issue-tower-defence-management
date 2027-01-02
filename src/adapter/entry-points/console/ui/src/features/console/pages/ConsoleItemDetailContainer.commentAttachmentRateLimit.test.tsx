import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleCaches } from '../hooks/useConsoleCaches';
import type { ConsoleOperationsApi } from '../hooks/useConsoleOperations';
import {
  ConsoleAttachmentPermanentFailureError,
  ConsoleAttachmentTransientFailureError,
} from '../lib/consoleApi';
import { registerPendingUploadBatch } from '../lib/pendingUploads';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleComment } from '../logic/types';
import { restoreUnsentCommentSend } from '../logic/unsentCommentSendStorage';
import {
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
} from '../testing/fixtures';
import { ConsoleItemDetailContainer } from './ConsoleItemDetailContainer';

jest.mock(
  '../logic/unsentCommentSendStorage',
  () => ({
    recordUnsentCommentSend: jest.fn((_itemKey: string, body: string) => body),
    restoreUnsentCommentSend: jest.fn(),
    settleUnsentCommentSend: jest.fn(),
    updateUnsentCommentSendBody: jest.fn(),
  }),
  { virtual: true },
);

const item = consoleListItemsFixture[2];

const buildCaches = (): ConsoleCaches => {
  const client = {
    fetchItemBody: async () => '# body',
    fetchCrossReferences: async () => [],
    fetchComments: async (): Promise<ConsoleComment[]> => [],
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({
      state: 'open' as const,
      merged: false,
      isPullRequest: false,
      title: 'Issue',
      stateReason: '',
    }),
    fetchPullRequestStatus: async () => ({
      found: false,
      isConflicted: false,
      mergeableStatus: 'UNKNOWN' as const,
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    }),
  };
  return {
    client,
    body: new ResourceCache(client.fetchItemBody),
    comments: new ResourceCache(client.fetchComments),
    crossReferences: new ResourceCache(client.fetchCrossReferences),
    files: new ResourceCache(client.fetchPrFiles),
    commits: new ResourceCache(client.fetchPrCommits),
    relatedPrs: new ResourceCache(client.fetchRelatedPrs),
    state: new ResourceCache(client.fetchIssueState),
    prStatus: new ResourceCache(client.fetchPullRequestStatus),
  } as ConsoleCaches;
};

const buildOperations = (): ConsoleOperationsApi =>
  ({
    addComment: jest.fn(async () => ({
      id: 1,
      author: 'HiromiShikata',
      body: 'comment body',
      createdAt: '2026-06-19T11:58:00.000Z',
    })),
    addCommentAndMoveToAwaitingWorkspace: jest.fn(async () => ({
      id: 1,
      author: 'HiromiShikata',
      body: 'comment body',
      createdAt: '2026-06-19T11:58:00.000Z',
    })),
    uploadAttachment: jest.fn(async () => ''),
  }) as unknown as ConsoleOperationsApi;

const storedClientDiagnosticsRaw = (): string =>
  JSON.stringify(
    Object.keys(globalThis.localStorage)
      .filter((key) => key.startsWith('console-client-diagnostics:'))
      .flatMap(
        (key) =>
          JSON.parse(globalThis.localStorage.getItem(key) ?? '[]') as unknown[],
      ),
  );

describe('ConsoleItemDetailContainer pending comment with a rate-limited upload', () => {
  it('posts a received image when its uploading line remains in the draft', async () => {
    let resolveUpload!: (rawResult: string) => void;
    const operations = buildOperations();
    operations.uploadAttachment = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    ) as typeof operations.uploadAttachment;
    const onCommentError = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item}
        caches={buildCaches()}
        operations={operations}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.now()}
        onQueueAction={jest.fn()}
        onCommentError={onCommentError}
      />,
    );
    const file = new File(['image'], 'received.png', { type: 'image/png' });
    fireEvent.change(view.getByLabelText('Attach files'), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(operations.uploadAttachment).toHaveBeenCalledTimes(1),
    );

    resolveUpload(
      JSON.stringify([
        {
          fileName: 'received.png',
          status: 'uploaded',
          markdown: '![received.png](https://example.test/received.png)',
        },
      ]),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: {
        value: 'Keep this text\n\n![uploading received.png]()',
      },
    });
    fireEvent.click(view.getByText('Comment'));

    await waitFor(() => {
      const body = (operations.addComment as jest.Mock).mock.calls[0]?.[1];
      expect(body).toContain(
        '![received.png](https://example.test/received.png)',
      );
    });
    expect(onCommentError).not.toHaveBeenCalledWith(
      expect.stringContaining('Comment not posted'),
      expect.anything(),
    );
  });

  it('queues the comment with the held image reference when the upload settles as held', async () => {
    registerPendingUploadBatch(
      item.projectItemId,
      ['screenshot.png'],
      Promise.resolve('![held upload screenshot.png](held-attachment:held-1)'),
    );
    const onQueueAction = jest.fn();
    const onCommentError = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item}
        caches={buildCaches()}
        operations={buildOperations()}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.now()}
        onQueueAction={onQueueAction}
        onCommentError={onCommentError}
      />,
    );
    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: {
        value: 'Keep this text\n\n![uploading screenshot.png]()',
      },
    });
    fireEvent.click(view.getByText('Comment & Close'));

    await waitFor(() => expect(onQueueAction).toHaveBeenCalledTimes(1));
    const queued = onQueueAction.mock.calls[0][0];
    expect(queued.offline).toHaveLength(2);
    expect(JSON.stringify(queued.offline)).toContain('Keep this text');
    expect(JSON.stringify(queued.offline)).toContain('held-attachment:held-1');
    expect(JSON.stringify(queued.offline)).not.toContain('![uploading');
    expect(onCommentError).not.toHaveBeenCalledWith(
      expect.stringContaining('Comment not posted'),
      expect.anything(),
    );
  });

  it('does not queue an upload placeholder when the pending upload rejects with a rate limit', async () => {
    const uploadFailure = new ConsoleAttachmentTransientFailureError(
      'asset upload policy request was rate-limited (HTTP 429)',
      { rateLimited: true, retryNotBeforeEpochMs: Date.now() + 60_000 },
    );
    registerPendingUploadBatch(
      item.projectItemId,
      ['screenshot.png'],
      Promise.reject(uploadFailure),
    );
    const onQueueAction = jest.fn();
    const onCommentError = jest.fn();
    const restoreCallCount = (restoreUnsentCommentSend as jest.Mock).mock.calls
      .length;
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item}
        caches={buildCaches()}
        operations={buildOperations()}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.now()}
        onQueueAction={onQueueAction}
        onCommentError={onCommentError}
      />,
    );
    const textarea = view.getByPlaceholderText('Leave a comment…');
    fireEvent.change(textarea, {
      target: {
        value: 'Keep this text\n\n![uploading screenshot.png]()',
      },
    });
    fireEvent.click(view.getByText('Comment & Close'));

    await waitFor(() => {
      const queued = onQueueAction.mock.calls[0]?.[0];
      const restored = (restoreUnsentCommentSend as jest.Mock).mock.calls
        .slice(restoreCallCount)
        .some(([draft]) => draft.includes('Keep this text'));
      expect(Boolean(queued) || restored).toBe(true);
      if (queued) {
        expect(JSON.stringify(queued.offline)).not.toContain('![uploading');
      }
    });
  });

  it('queues a comment whose held image is rate limited at submit instead of failing it', async () => {
    const heldItem = { ...item, projectItemId: 'held-rate-limited-item' };
    const operations = buildOperations();
    operations.addComment = jest.fn().mockRejectedValue(
      new ConsoleAttachmentTransientFailureError('HTTP 429', {
        rateLimited: true,
        retryNotBeforeEpochMs: Date.now() + 600_000,
      }),
    ) as typeof operations.addComment;
    const onQueueAction = jest.fn();
    const onCommentError = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={heldItem}
        caches={buildCaches()}
        operations={operations}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.now()}
        onQueueAction={onQueueAction}
        onCommentError={onCommentError}
      />,
    );
    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: {
        value:
          'Keep this held text\n\n![held upload a.png](held-attachment:h-1)',
      },
    });
    fireEvent.click(view.getByText('Comment'));
    await waitFor(() => {
      const raw = storedClientDiagnosticsRaw();
      const events: Array<{ type?: string }> =
        raw === null ? [] : JSON.parse(raw);
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'submit_held_offline' }),
        ]),
      );
    });
    expect(onCommentError).not.toHaveBeenCalledWith(
      expect.stringContaining('Comment not posted'),
      expect.anything(),
    );
  });

  it('hands a submit-and-move comment whose held image is rate limited to the offline hold, not a failure notice', async () => {
    const operations = buildOperations();
    operations.addCommentAndMoveToAwaitingWorkspace = jest
      .fn()
      .mockRejectedValue(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs: Date.now() + 600_000,
        }),
      ) as typeof operations.addCommentAndMoveToAwaitingWorkspace;
    const onQueueAction = jest.fn();
    const onCommentError = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item}
        caches={buildCaches()}
        operations={operations}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.now()}
        onQueueAction={onQueueAction}
        onCommentError={onCommentError}
      />,
    );
    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: {
        value:
          'Move this held text\n\n![held upload a.png](held-attachment:h-1)',
      },
    });
    fireEvent.click(view.getByText('Comment & Awaiting Workspace'));

    await waitFor(() => expect(onQueueAction).toHaveBeenCalledTimes(1));
    await expect(
      onQueueAction.mock.calls[0][0].commit(),
    ).rejects.toBeInstanceOf(ConsoleAttachmentTransientFailureError);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const raw = storedClientDiagnosticsRaw();
    const events: Array<{ type?: string }> =
      raw === null ? [] : JSON.parse(raw);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'submit_held_offline' }),
      ]),
    );
    expect(onCommentError.mock.calls.flat().join(' ')).not.toContain(
      'may already be posted',
    );
    expect(onCommentError.mock.calls.flat().join(' ')).not.toContain(
      'Comment not posted',
    );
  });

  it('does not queue a permanently failed upload and restores the typed draft', async () => {
    const uploadFailure = new ConsoleAttachmentPermanentFailureError(
      'file type is not accepted',
    );
    registerPendingUploadBatch(
      item.projectItemId,
      ['permanent-failure.png'],
      Promise.reject(uploadFailure),
    );
    const onQueueAction = jest.fn();
    const onCommentError = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item}
        caches={buildCaches()}
        operations={buildOperations()}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.now()}
        onQueueAction={onQueueAction}
        onCommentError={onCommentError}
      />,
    );
    const textarea = view.getByPlaceholderText('Leave a comment…');
    fireEvent.change(textarea, {
      target: {
        value: 'Restore this text\n\n![uploading permanent-failure.png]()',
      },
    });
    fireEvent.click(view.getByText('Comment & Close'));

    await waitFor(() => {
      expect(onCommentError).toHaveBeenCalledWith(
        expect.stringContaining('Comment not posted'),
        expect.anything(),
      );
    });
    expect(onQueueAction).not.toHaveBeenCalled();
    expect(restoreUnsentCommentSend).toHaveBeenCalledWith(
      expect.stringContaining('Restore this text'),
    );
  });

  it('restores the uploaded image markdown, not the placeholder, when the comment fails after its upload resolved', async () => {
    const uploadedMarkdown =
      '![screenshot.png](https://github.com/user-attachments/assets/9)';
    const restoreItem = { ...item, projectItemId: 'restore-item' };
    registerPendingUploadBatch(
      restoreItem.projectItemId,
      ['screenshot.png'],
      Promise.resolve(uploadedMarkdown),
    );
    const operations = buildOperations();
    operations.addComment = jest
      .fn()
      .mockRejectedValue(
        new Error('comment post failed'),
      ) as typeof operations.addComment;
    const onQueueAction = jest.fn();
    const onCommentError = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={restoreItem}
        caches={buildCaches()}
        operations={operations}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        storyColors={consoleStoryColorsFixture}
        agentOptions={[]}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.now()}
        onQueueAction={onQueueAction}
        onCommentError={onCommentError}
      />,
    );
    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: {
        value: 'Keep this text\n\n![uploading screenshot.png]()',
      },
    });
    fireEvent.click(view.getByText('Comment'));

    await waitFor(() => {
      expect(operations.addComment).toHaveBeenCalled();
    });

    const storageModule = jest.requireMock(
      '../logic/unsentCommentSendStorage',
    ) as { updateUnsentCommentSendBody: jest.Mock };
    const savedBody =
      storageModule.updateUnsentCommentSendBody.mock.calls[0]?.[1];
    expect(savedBody).toContain(uploadedMarkdown);
    expect(savedBody).not.toContain('![uploading');
  });
});
