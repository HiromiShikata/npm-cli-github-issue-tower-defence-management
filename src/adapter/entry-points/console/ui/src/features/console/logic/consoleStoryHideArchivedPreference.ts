export const CONSOLE_STORY_HIDE_ARCHIVED_STORAGE_KEY =
  'console-story-hide-archived';

export const CONSOLE_STORY_LEGACY_SHOW_ARCHIVED_STORAGE_KEY =
  'console-story-show-archived';

export const readConsoleStoryHideArchivedPreference = (
  storage: Pick<Storage, 'getItem'>,
): boolean => {
  const stored = storage.getItem(CONSOLE_STORY_HIDE_ARCHIVED_STORAGE_KEY);
  if (stored !== null) {
    return stored === 'true';
  }
  return (
    storage.getItem(CONSOLE_STORY_LEGACY_SHOW_ARCHIVED_STORAGE_KEY) !== 'true'
  );
};
