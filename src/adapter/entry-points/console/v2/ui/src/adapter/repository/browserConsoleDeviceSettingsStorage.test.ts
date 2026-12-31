import { describe, expect, it, vi } from 'vitest';
import {
  CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
  DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
  DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
  serializeConsoleAwaitingOwnerListVisibilitySettings,
  serializeConsoleCommentFoldSettings,
} from '../../domain/ConsoleDeviceSettings';
import {
  awaitingOwnerListSettingsStorageKey,
  readShowExecutiveSummaryAndActionButton,
} from '../../pages/project-tab/items/adapter/repository/awaitingOwnerListSettings';
import {
  readConsoleDeviceSettings,
  writeConsoleDeviceSettings,
} from './browserConsoleDeviceSettingsStorage';

describe('readConsoleDeviceSettings', () => {
  it('reads both settings from the domain storage keys', () => {
    const storedValues = new Map<string, string>([
      [
        CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
        serializeConsoleCommentFoldSettings({ oldestCount: 4, latestCount: 7 }),
      ],
      [
        awaitingOwnerListSettingsStorageKey,
        serializeConsoleAwaitingOwnerListVisibilitySettings({
          showExecutiveSummaryAndActionButton: false,
        }),
      ],
    ]);
    const storage: Pick<Storage, 'getItem'> = {
      getItem: (key) => storedValues.get(key) ?? null,
    };

    expect(readConsoleDeviceSettings(storage)).toEqual({
      commentFold: { oldestCount: 4, latestCount: 7 },
      awaitingOwnerListVisibility: {
        showExecutiveSummaryAndActionButton: false,
      },
    });
  });

  it('warns and uses defaults for unreadable stored values', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage: Pick<Storage, 'getItem'> = {
      getItem: (key) =>
        key === CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY ? '{broken' : '{}',
    };

    expect(readConsoleDeviceSettings(storage)).toEqual({
      commentFold: DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
      awaitingOwnerListVisibility:
        DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('writeConsoleDeviceSettings', () => {
  it('writes both settings using their domain serialization', () => {
    const writtenValues = new Map<string, string>();
    const storage: Pick<Storage, 'setItem'> = {
      setItem: (key, value) => {
        writtenValues.set(key, value);
      },
    };
    const settings = {
      commentFold: { oldestCount: 3, latestCount: 9 },
      awaitingOwnerListVisibility: {
        showExecutiveSummaryAndActionButton: true,
      },
    };

    writeConsoleDeviceSettings(storage, settings);

    expect(writtenValues).toEqual(
      new Map([
        [
          CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
          serializeConsoleCommentFoldSettings(settings.commentFold),
        ],
        [
          awaitingOwnerListSettingsStorageKey,
          serializeConsoleAwaitingOwnerListVisibilitySettings(
            settings.awaitingOwnerListVisibility,
          ),
        ],
      ]),
    );
  });
});

describe('Awaiting Owner list visibility written by the settings screen', () => {
  it('is read by the Awaiting Owner list from the same storage key', () => {
    const values = new Map<string, string>();
    const storage: Storage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
    } as Storage;

    writeConsoleDeviceSettings(storage, {
      commentFold: { oldestCount: 2, latestCount: 2 },
      awaitingOwnerListVisibility: {
        showExecutiveSummaryAndActionButton: false,
      },
    });

    expect(values.has(awaitingOwnerListSettingsStorageKey)).toBe(true);
    expect(readShowExecutiveSummaryAndActionButton(storage)).toBe(false);
  });
});
