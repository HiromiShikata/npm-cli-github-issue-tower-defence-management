export const UNSENT_COMMENT_SEND_STORAGE_KEY = 'console-unsent-comment-sends';

export type UnsentCommentSend = {
  id: string;
  itemKey: string;
  body: string;
  ownerId: string;
  aliveAt: number;
};

export const readUnsentCommentSendRecords = (): UnsentCommentSend[] => {
  const stored = localStorage.getItem(UNSENT_COMMENT_SEND_STORAGE_KEY);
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
