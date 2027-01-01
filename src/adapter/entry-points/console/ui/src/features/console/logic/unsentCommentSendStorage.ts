import {
  loadUnsettledConsoleActions,
  pendingConsoleActionQueueHydration,
} from '../hooks/consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import {
  loadCommentDrafts,
  mergeRestoredCommentDraft,
  removeUploadPlaceholders,
  saveCommentDrafts,
} from './commentDraftStorage';
import {
  readUnsentCommentSendRecords,
  UNSENT_COMMENT_SEND_STORAGE_KEY,
  type UnsentCommentSend,
} from './unsentCommentSendRecords';

const read = readUnsentCommentSendRecords;

const write = (entries: UnsentCommentSend[]): void => {
  if (entries.length === 0) {
    localStorage.removeItem(UNSENT_COMMENT_SEND_STORAGE_KEY);
    return;
  }
  localStorage.setItem(
    UNSENT_COMMENT_SEND_STORAGE_KEY,
    JSON.stringify(entries),
  );
};

const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const ownerId = newId();
const ownerLockName = `console-unsent-owner-${ownerId}`;
let ownerLockRequested = false;
let heartbeat: ReturnType<typeof setInterval> | null = null;

const getLockManager = (): LockManager | null => navigator.locks ?? null;

const holdOwnerLock = (): void => {
  const lockManager = getLockManager();
  if (lockManager === null) return;
  if (ownerLockRequested) return;
  ownerLockRequested = true;
  void lockManager.request(ownerLockName, () => new Promise<never>(() => {}));
};

const stopHeartbeatIfNoOwnRecords = (): void => {
  if (read().some((entry) => entry.ownerId === ownerId)) return;
  if (heartbeat !== null) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
};

const refreshOwnRecords = (): void => {
  const entries = read();
  if (!entries.some((entry) => entry.ownerId === ownerId)) {
    stopHeartbeatIfNoOwnRecords();
    return;
  }
  const now = Date.now();
  const refreshed = entries.map((entry) =>
    entry.ownerId === ownerId ? { ...entry, aliveAt: now } : entry,
  );
  try {
    write(refreshed);
  } catch (error) {
    console.error('Failed to refresh unsent comment send liveness', error);
  }
};

const startHeartbeat = (): void => {
  if (heartbeat !== null) return;
  heartbeat = setInterval(refreshOwnRecords, 2_000);
};

export const recordUnsentCommentSend = (
  itemKey: string,
  body: string,
): string => {
  const id = newId();
  write([...read(), { id, itemKey, body, ownerId, aliveAt: Date.now() }]);
  startHeartbeat();
  holdOwnerLock();
  return id;
};

export const updateUnsentCommentSendBody = (id: string, body: string): void => {
  try {
    const entries = read();
    const entry = entries.find((candidate) => candidate.id === id);
    if (entry === undefined) return;
    write(
      entries.map((candidate) =>
        candidate.id === id ? { ...candidate, body } : candidate,
      ),
    );
  } catch (error) {
    console.error('Failed to update unsent comment send body', error);
  }
};

export const settleUnsentCommentSend = (id: string): void => {
  const entries = read();
  write(entries.filter((entry) => entry.id !== id));
  stopHeartbeatIfNoOwnRecords();
};

export const restoreUnsentCommentSend = (id: string): string | null => {
  const entries = read();
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return null;
  const drafts = loadCommentDrafts();
  drafts.set(
    entry.itemKey,
    mergeRestoredCommentDraft(drafts.get(entry.itemKey) ?? '', entry.body),
  );
  if (!saveCommentDrafts(drafts)) return entry.body;
  window.dispatchEvent(new Event('console-comment-drafts-updated'));
  write(entries.filter((candidate) => candidate.id !== id));
  stopHeartbeatIfNoOwnRecords();
  return entry.body;
};

const commentTextKey = (itemKey: string, body: string): string =>
  JSON.stringify([itemKey, body]);

const queuedCommentTexts = (action: ConsoleOfflineQueuedAction): string[] =>
  [
    action.composerDraftBody,
    action.requestBody.body,
    action.requestBody.commentBody,
  ].filter((text): text is string => typeof text === 'string');

const queuedCommentTextKeys = (): Set<string> =>
  new Set(
    loadUnsettledConsoleActions().flatMap((action) =>
      queuedCommentTexts(action).map((text) =>
        commentTextKey(action.projectItemId, text),
      ),
    ),
  );

const recoverEntries = (
  entries: UnsentCommentSend[],
  recoverableEntries: UnsentCommentSend[],
): void => {
  if (recoverableEntries.length === 0) return;
  const recoverableIds = new Set(recoverableEntries.map((entry) => entry.id));
  const queuedTextKeys = queuedCommentTextKeys();
  const restorableEntries = recoverableEntries.filter(
    (entry) =>
      !queuedTextKeys.has(commentTextKey(entry.itemKey, entry.body)) &&
      !queuedTextKeys.has(
        commentTextKey(entry.itemKey, removeUploadPlaceholders(entry.body)),
      ),
  );
  const drafts = loadCommentDrafts({ discardInterruptedUploads: true });
  for (const entry of restorableEntries) {
    const body = removeUploadPlaceholders(entry.body);
    if (body.length === 0) continue;
    drafts.set(
      entry.itemKey,
      mergeRestoredCommentDraft(drafts.get(entry.itemKey) ?? '', body),
    );
  }
  if (!saveCommentDrafts(drafts)) return;
  write(entries.filter((entry) => !recoverableIds.has(entry.id)));
  if (restorableEntries.length > 0)
    window.dispatchEvent(new Event('console-comment-drafts-updated'));
};

export const recoverUnsentCommentSends = async (): Promise<void> => {
  if (read().length === 0) return;
  const hydrating = pendingConsoleActionQueueHydration();
  if (hydrating !== null) {
    const hydrated = await hydrating.then(
      () => true,
      (cause: unknown) => {
        console.error(
          'Skipped unsent comment send recovery because the action queue did not hydrate',
          cause,
        );
        return false;
      },
    );
    if (!hydrated) return;
  }
  const lockManager = getLockManager();
  if (lockManager === null) {
    const entries = read();
    recoverEntries(
      entries,
      entries.filter(
        (entry) =>
          entry.ownerId !== ownerId && Date.now() - entry.aliveAt > 10_000,
      ),
    );
    return;
  }
  if (read().some((entry) => entry.ownerId === ownerId)) {
    holdOwnerLock();
  }
  const result = await lockManager.query();
  const aliveLocks = new Set(
    [...(result.held ?? []), ...(result.pending ?? [])]
      .map((lock) => lock.name)
      .filter(
        (name): name is string =>
          typeof name === 'string' && name.startsWith('console-unsent-owner-'),
      ),
  );
  const entries = read();
  recoverEntries(
    entries,
    entries.filter(
      (entry) =>
        entry.ownerId !== ownerId &&
        !aliveLocks.has(`console-unsent-owner-${entry.ownerId}`),
    ),
  );
};
