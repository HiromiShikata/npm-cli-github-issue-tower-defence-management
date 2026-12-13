import {
  loadCommentDrafts,
  mergeRestoredCommentDraft,
  removeUploadPlaceholders,
  saveCommentDrafts,
} from './commentDraftStorage';

const STORAGE_KEY = 'console-unsent-comment-sends';

type UnsentCommentSend = {
  id: string;
  itemKey: string;
  body: string;
  ownerId: string;
};

const read = (): UnsentCommentSend[] => {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === null) return [];
  const parsed: unknown = JSON.parse(stored);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry): entry is UnsentCommentSend =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof entry.id === 'string' &&
      typeof entry.itemKey === 'string' &&
      typeof entry.body === 'string' &&
      (typeof entry.ownerId === 'string' || entry.ownerId === undefined),
  );
};

const write = (entries: UnsentCommentSend[]): void => {
  if (entries.length === 0) {
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
};

const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const ownerId = newId();
const ownerLockName = `console-unsent-owner-${ownerId}`;
let ownerLockRequested = false;

const getLockManager = (): LockManager | null => navigator.locks ?? null;

const holdOwnerLock = (): void => {
  const lockManager = getLockManager();
  if (lockManager === null) return;
  if (ownerLockRequested) return;
  ownerLockRequested = true;
  void lockManager.request(ownerLockName, () => new Promise<never>(() => {}));
};

export const recordUnsentCommentSend = (
  itemKey: string,
  body: string,
): string => {
  const id = newId();
  write([...read(), { id, itemKey, body, ownerId }]);
  holdOwnerLock();
  return id;
};

export const settleUnsentCommentSend = (id: string): void => {
  const entries = read();
  write(entries.filter((entry) => entry.id !== id));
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
  return entry.body;
};

const recoverEntries = (
  entries: UnsentCommentSend[],
  recoverableEntries: UnsentCommentSend[],
): void => {
  if (recoverableEntries.length === 0) return;
  const recoverableIds = new Set(recoverableEntries.map((entry) => entry.id));
  const drafts = loadCommentDrafts({ discardInterruptedUploads: true });
  for (const entry of recoverableEntries) {
    const body = removeUploadPlaceholders(entry.body);
    if (body.length === 0) continue;
    drafts.set(
      entry.itemKey,
      mergeRestoredCommentDraft(drafts.get(entry.itemKey) ?? '', body),
    );
  }
  if (!saveCommentDrafts(drafts)) return;
  write(entries.filter((entry) => !recoverableIds.has(entry.id)));
  window.dispatchEvent(new Event('console-comment-drafts-updated'));
};

export const recoverUnsentCommentSends = async (): Promise<void> => {
  const entries = read();
  if (entries.length === 0) return;
  const lockManager = getLockManager();
  if (lockManager === null) {
    recoverEntries(
      entries,
      entries.filter((entry) => entry.ownerId !== ownerId),
    );
    return;
  }
  if (entries.some((entry) => entry.ownerId === ownerId)) {
    holdOwnerLock();
  }
  const result = await lockManager.query();
  const heldLocks = new Set(
    (result.held ?? [])
      .map((lock) => lock.name)
      .filter(
        (name): name is string =>
          typeof name === 'string' && name.startsWith('console-unsent-owner-'),
      ),
  );
  recoverEntries(
    entries,
    entries.filter(
      (entry) =>
        entry.ownerId !== ownerId &&
        !heldLocks.has(`console-unsent-owner-${entry.ownerId}`),
    ),
  );
};
