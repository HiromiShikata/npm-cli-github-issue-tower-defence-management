import 'fake-indexeddb/auto';

import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import {
  loadCommentDrafts,
  saveCommentDrafts,
} from '../logic/commentDraftStorage';
import {
  recordUnsentCommentSend,
  recoverUnsentCommentSends,
} from '../logic/unsentCommentSendStorage';
import {
  flushPersistedConsoleActions,
  hydrateConsoleActionQueue,
  loadPersistedConsoleActions,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

describe('awaiting-upload queue recovery', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('removes an awaiting-upload action before replay and restores its draft once', async () => {
    const action: ConsoleOfflineQueuedAction & { awaitsUpload: true } = {
      id: 'awaiting-upload-action',
      actionId: 'awaiting-upload-action',
      message: 'Comment and Awaiting Workspace',
      color: 'green',
      enqueuedAt: 1,
      itemUrl: 'https://github.com/owner/repo/issues/1',
      projectItemId: 'item-1',
      itemNumber: 1,
      itemTitle: 'Issue',
      repo: 'repo',
      nameWithOwner: 'owner/repo',
      isPr: false,
      apiPath: '/api/triage',
      requestBody: {
        pjcode: 'pj',
        url: 'https://github.com/owner/repo/issues/1',
        commentBody: 'Keep this text',
        statusName: 'Awaiting Workspace',
      },
      composerDraftBody: 'Keep this text',
      awaitsUpload: true,
    };
    recordUnsentCommentSend(
      action.projectItemId,
      'Keep this text\n\n![uploading screenshot.png]()',
    );
    await durableSubmitQueueStore.putAction(action);

    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await hydrateConsoleActionQueue();
    await whenPersistedWritesSettled();

    expect(loadPersistedConsoleActions()).toEqual([]);
    expect(await flushPersistedConsoleActions()).toBe('drained');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(loadCommentDrafts().get(action.projectItemId)).toBe(
      'Keep this text',
    );

    recoverUnsentCommentSends();
    expect(loadCommentDrafts().get(action.projectItemId)).toBe(
      'Keep this text',
    );
    expect(loadPersistedConsoleActions()).toEqual([]);
    saveCommentDrafts(new Map());
  });
});
