export type CommentFoldSettings = {
  oldestCount: number;
  latestCount: number;
};

export const COMMENT_FOLD_SETTINGS_KEY = 'tdpm-comment-fold-settings';

export const DEFAULT_COMMENT_FOLD_OLDEST_COUNT = 2;
export const DEFAULT_COMMENT_FOLD_LATEST_COUNT = 2;

export const defaultCommentFoldSettings = (): CommentFoldSettings => ({
  oldestCount: DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
  latestCount: DEFAULT_COMMENT_FOLD_LATEST_COUNT,
});

const isValidCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

export const parseCommentFoldSettings = (
  raw: string | null,
): CommentFoldSettings => {
  if (raw === null) {
    return defaultCommentFoldSettings();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultCommentFoldSettings();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return defaultCommentFoldSettings();
  }
  const record = parsed as Record<string, unknown>;
  return {
    oldestCount: isValidCount(record.oldestCount)
      ? record.oldestCount
      : DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
    latestCount: isValidCount(record.latestCount)
      ? record.latestCount
      : DEFAULT_COMMENT_FOLD_LATEST_COUNT,
  };
};

export const readCommentFoldSettings = (): CommentFoldSettings => {
  if (typeof localStorage === 'undefined') {
    return defaultCommentFoldSettings();
  }
  return parseCommentFoldSettings(
    localStorage.getItem(COMMENT_FOLD_SETTINGS_KEY),
  );
};

export const writeCommentFoldSettings = (
  settings: CommentFoldSettings,
): void => {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(COMMENT_FOLD_SETTINGS_KEY, JSON.stringify(settings));
  }
};
