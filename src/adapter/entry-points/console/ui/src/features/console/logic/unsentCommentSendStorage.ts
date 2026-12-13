import {
  loadCommentDrafts,
  mergeRestoredCommentDraft,
  saveCommentDrafts,
} from './commentDraftStorage';

const STORAGE_KEY = 'console-unsent-comment-sends';

type UnsentCommentSend = { id: string; itemKey: string; body: string };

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
      typeof entry.body === 'string',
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

const removeUploadPlaceholders = (body: string): string =>
  body
    .replace(/\n{0,3}!\[uploading [^\n]+?\]\(\)\n?/g, '\n\n')
    .trim();

export const recordUnsentCommentSend = (itemKey: string, body: string): string => {
  const id = newId();
  write([...read(), { id, itemKey, body }]);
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
  saveCommentDrafts(drafts);
  write(entries.filter((candidate) => candidate.id !== id));
  return entry.body;
};

export const recoverUnsentCommentSends = (): void => {
  const entries = read();
  if (entries.length === 0) return;
  const drafts = loadCommentDrafts({ discardInterruptedUploads: true });
  for (const entry of entries) {
    const body = removeUploadPlaceholders(entry.body);
    if (body.length === 0) continue;
    drafts.set(
      entry.itemKey,
      mergeRestoredCommentDraft(drafts.get(entry.itemKey) ?? '', body),
    );
  }
  saveCommentDrafts(drafts);
  write([]);
};
