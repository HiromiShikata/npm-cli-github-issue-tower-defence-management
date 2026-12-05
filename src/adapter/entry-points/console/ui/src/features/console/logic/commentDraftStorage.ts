const STORAGE_KEY = 'console-comment-drafts';

const removeUploadPlaceholders = (draft: string): string =>
  draft.replace(
    /(\n{0,3})(!\[uploading .*?\]\(\))(\n?)/g,
    (
      match: string,
      _leading: string,
      _placeholder: string,
      _trailing: string,
      offset: number,
      source: string,
    ) => {
      const hasTextBefore = source.slice(0, offset).trim().length > 0;
      const hasTextAfter =
        source.slice(offset + match.length).trim().length > 0;
      return hasTextBefore && hasTextAfter ? '\n\n' : '';
    },
  );

export const loadCommentDrafts = (options?: {
  discardInterruptedUploads?: boolean;
}): Map<string, string> => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === null) return new Map();
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return new Map();
    const drafts = new Map(
      parsed
        .filter(
          (entry): entry is [string, string] =>
            Array.isArray(entry) &&
            entry.length === 2 &&
            typeof entry[0] === 'string' &&
            typeof entry[1] === 'string',
        )
        .map(([itemKey, draft]) => [
          itemKey,
          options?.discardInterruptedUploads
            ? removeUploadPlaceholders(draft)
            : draft,
        ]),
    );
    if (options?.discardInterruptedUploads) saveCommentDrafts(drafts);
    return drafts;
  } catch (e) {
    console.error('Failed to load comment drafts from storage:', e);
    return new Map();
  }
};

export const saveCommentDrafts = (drafts: Map<string, string>): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...drafts]));
  } catch (e) {
    console.error('Failed to save comment drafts to storage:', e);
  }
};

export const mergeRestoredCommentDraft = (
  current: string,
  restored: string,
): string => {
  if (current.trim().length === 0) {
    return restored;
  }
  if (current.includes(restored)) {
    return current;
  }
  return `${restored}\n\n${current}`;
};

export const restoreCommentDraftInStorage = (
  itemKey: string,
  body: string,
): Map<string, string> => {
  const drafts = loadCommentDrafts();
  drafts.set(
    itemKey,
    mergeRestoredCommentDraft(drafts.get(itemKey) ?? '', body),
  );
  saveCommentDrafts(drafts);
  return drafts;
};
