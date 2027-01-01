import {
  loadUnsettledConsoleActions,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { TRIAGE_OPERATION_PATH } from '../hooks/useConsoleOperations';
import { COMMENT_OPERATION_PATH } from '../lib/consoleApi';
import { loadCommentDrafts } from './commentDraftStorage';
import { recoverUnsentCommentSends } from './unsentCommentSendStorage';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const TEXT = 'Keep this text\n![held upload shot.png](held-attachment:held-1)';
const UNSENT_STORAGE_KEY = 'console-unsent-comment-sends';

const queuedComment = (
  id: string,
  projectItemId: string,
  body: string,
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `comment-${id}`,
  color: 'green',
  enqueuedAt: 1,
  itemUrl: ITEM_URL,
  projectItemId,
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: COMMENT_OPERATION_PATH,
  requestBody: { pjcode: 'pj', url: ITEM_URL, body, actionId: id },
});

const queuedCommentAndMove = (
  id: string,
  projectItemId: string,
  body: string,
  options: { withBody: boolean; withDraftBody: boolean },
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `comment-and-move-${id}`,
  color: 'green',
  enqueuedAt: 1,
  itemUrl: ITEM_URL,
  projectItemId,
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: TRIAGE_OPERATION_PATH,
  ...(options.withDraftBody ? { composerDraftBody: body } : {}),
  requestBody: {
    pjcode: 'pj',
    action: 'set_status',
    issueUrl: ITEM_URL,
    projectItemId,
    statusName: 'Awaiting Workspace',
    commentBody: body,
    ...(options.withBody ? { body } : {}),
    actionId: id,
  },
});

const writeUnsentRecord = (itemKey: string, body: string): void => {
  localStorage.setItem(
    UNSENT_STORAGE_KEY,
    JSON.stringify([
      {
        id: 'unsent-1',
        itemKey,
        body,
        ownerId: 'reloaded-page-owner',
        aliveAt: 1,
      },
    ]),
  );
};

describe('recovery of unsent comment sends against the queue', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    global.fetch = jest.fn(
      () => new Promise<Response>(() => {}),
    ) as unknown as typeof fetch;
    localStorage.clear();
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    for (const action of loadUnsettledConsoleActions()) {
      removePersistedConsoleAction(action.id);
    }
    localStorage.clear();
    await whenPersistedWritesSettled();
  });

  it('drops a record whose text is already queued for the same item', async () => {
    await persistConsoleActionAndWait(queuedComment('q1', 'item-1', TEXT));
    writeUnsentRecord('item-1', TEXT);

    await recoverUnsentCommentSends();

    expect(loadCommentDrafts().get('item-1')).toBeUndefined();
    expect(localStorage.getItem(UNSENT_STORAGE_KEY)).toBeNull();
  });

  it.each([
    {
      name: 'a different item holds the queued text',
      queuedItemKey: 'item-2',
      recordItemKey: 'item-1',
      queuedText: TEXT,
      recordText: TEXT,
    },
    {
      name: 'the queued text differs',
      queuedItemKey: 'item-1',
      recordItemKey: 'item-1',
      queuedText: `${TEXT} edited`,
      recordText: TEXT,
    },
    {
      name: 'nothing is queued',
      queuedItemKey: null,
      recordItemKey: 'item-1',
      queuedText: null,
      recordText: TEXT,
    },
  ])(
    'restores the record into the draft when $name',
    async ({ queuedItemKey, recordItemKey, queuedText, recordText }) => {
      if (queuedItemKey !== null && queuedText !== null) {
        await persistConsoleActionAndWait(
          queuedComment('q2', queuedItemKey, queuedText),
        );
      }
      writeUnsentRecord(recordItemKey, recordText);

      await recoverUnsentCommentSends();

      expect(loadCommentDrafts().get(recordItemKey)).toBe(TEXT);
    },
  );

  it.each([
    {
      name: 'the comment text is in commentBody and body, with composerDraftBody',
      withBody: true,
      withDraftBody: true,
    },
    {
      name: 'the comment text is in commentBody only, with composerDraftBody',
      withBody: false,
      withDraftBody: true,
    },
    {
      name: 'the comment text is in commentBody only, without composerDraftBody',
      withBody: false,
      withDraftBody: false,
    },
  ])(
    'drops a record whose text is queued as a comment-and-move action when $name',
    async ({ withBody, withDraftBody }) => {
      await persistConsoleActionAndWait(
        queuedCommentAndMove('q3', 'item-1', TEXT, { withBody, withDraftBody }),
      );
      writeUnsentRecord('item-1', TEXT);

      await recoverUnsentCommentSends();

      expect(loadCommentDrafts().get('item-1')).toBeUndefined();
      expect(localStorage.getItem(UNSENT_STORAGE_KEY)).toBeNull();
    },
  );
});
