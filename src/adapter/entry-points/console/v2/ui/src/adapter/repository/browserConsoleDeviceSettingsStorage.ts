import {
  CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
  type ConsoleAwaitingOwnerListVisibilitySettings,
  type ConsoleCommentFoldSettings,
  parseConsoleAwaitingOwnerListVisibilitySettings,
  parseConsoleCommentFoldSettings,
  serializeConsoleAwaitingOwnerListVisibilitySettings,
  serializeConsoleCommentFoldSettings,
} from '../../domain/ConsoleDeviceSettings';
import { awaitingOwnerListSettingsStorageKey } from '../../pages/project-tab/items/adapter/repository/awaitingOwnerListSettings';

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
      storage.getItem(awaitingOwnerListSettingsStorageKey),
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
    awaitingOwnerListSettingsStorageKey,
    serializeConsoleAwaitingOwnerListVisibilitySettings(
      settings.awaitingOwnerListVisibility,
    ),
  );
};
