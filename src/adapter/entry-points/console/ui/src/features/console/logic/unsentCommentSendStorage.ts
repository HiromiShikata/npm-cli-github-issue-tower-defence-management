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
  aliveAt: number;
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
      typeof entry.ownerId === 'string' &&
      typeof entry.aliveAt === 'number',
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
  if (read().length === 0) return;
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
