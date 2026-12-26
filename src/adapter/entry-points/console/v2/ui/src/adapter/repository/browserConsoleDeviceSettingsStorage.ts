import {
  CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS_STORAGE_KEY,
  CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
  type ConsoleAwaitingOwnerListVisibilitySettings,
  type ConsoleCommentFoldSettings,
  parseConsoleAwaitingOwnerListVisibilitySettings,
  parseConsoleCommentFoldSettings,
  serializeConsoleAwaitingOwnerListVisibilitySettings,
  serializeConsoleCommentFoldSettings,
} from '../../domain/ConsoleDeviceSettings';

export type ConsoleDeviceSettings = {
  commentFold: ConsoleCommentFoldSettings;
  awaitingOwnerListVisibility: ConsoleAwaitingOwnerListVisibilitySettings;
};

export const readConsoleDeviceSettings = (
  storage: Pick<Storage, 'getItem'>,
): ConsoleDeviceSettings => {
  const commentFold = parseConsoleCommentFoldSettings(
    storage.getItem(CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY),
  );
  const awaitingOwnerListVisibility =
    parseConsoleAwaitingOwnerListVisibilitySettings(
      storage.getItem(
        CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS_STORAGE_KEY,
      ),
    );

  if (commentFold.isStoredValueUnreadable) {
    console.warn('Unreadable console comment fold settings');
  }
  if (awaitingOwnerListVisibility.isStoredValueUnreadable) {
    console.warn('Unreadable console Awaiting Owner list visibility settings');
  }

  return {
    commentFold: commentFold.settings,
    awaitingOwnerListVisibility: awaitingOwnerListVisibility.settings,
  };
};

export const writeConsoleDeviceSettings = (
  storage: Pick<Storage, 'setItem'>,
  settings: ConsoleDeviceSettings,
): void => {
  storage.setItem(
    CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
    serializeConsoleCommentFoldSettings(settings.commentFold),
  );
  storage.setItem(
    CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS_STORAGE_KEY,
    serializeConsoleAwaitingOwnerListVisibilitySettings(
      settings.awaitingOwnerListVisibility,
    ),
  );
};
