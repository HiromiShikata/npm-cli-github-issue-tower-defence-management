export type ConsoleCommentFoldSettings = {
  oldestCount: number;
  latestCount: number;
};

export type ConsoleAwaitingOwnerListVisibilitySettings = {
  showExecutiveSummaryAndActionButton: boolean;
};

export type ConsoleDeviceSettings = {
  commentFold: ConsoleCommentFoldSettings;
  awaitingOwnerListVisibility: ConsoleAwaitingOwnerListVisibilitySettings;
};

export type ParsedConsoleDeviceSettings<Settings> = {
  settings: Settings;
  isStoredValueUnreadable: boolean;
};

export const DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS: ConsoleCommentFoldSettings =
  {
    oldestCount: 2,
    latestCount: 2,
  };

export const DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS: ConsoleAwaitingOwnerListVisibilitySettings =
  {
    showExecutiveSummaryAndActionButton: true,
  };

export const CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY =
  'tdpm-console-v2-comment-fold-settings';

export const CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS_STORAGE_KEY =
  'tdpm-console-v2-awaiting-owner-list-visibility-settings';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

const parseStoredRecord = (
  storedValue: string | null,
): {
  record: Record<string, unknown> | null;
  isStoredValueUnreadable: boolean;
} => {
  if (storedValue === null) {
    return { record: null, isStoredValueUnreadable: false };
  }

  try {
    const parsedValue: unknown = JSON.parse(storedValue);
    if (!isRecord(parsedValue)) {
      return { record: null, isStoredValueUnreadable: true };
    }
    return { record: parsedValue, isStoredValueUnreadable: false };
  } catch {
    return { record: null, isStoredValueUnreadable: true };
  }
};

export const parseConsoleCommentFoldSettings = (
  storedValue: string | null,
): ParsedConsoleDeviceSettings<ConsoleCommentFoldSettings> => {
  const parsed = parseStoredRecord(storedValue);
  const oldestCount = isNonNegativeInteger(parsed.record?.oldestCount)
    ? parsed.record.oldestCount
    : DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS.oldestCount;
  const latestCount = isNonNegativeInteger(parsed.record?.latestCount)
    ? parsed.record.latestCount
    : DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS.latestCount;
  const hasReadableOldestCount = isNonNegativeInteger(
    parsed.record?.oldestCount,
  );
  const hasReadableLatestCount = isNonNegativeInteger(
    parsed.record?.latestCount,
  );

  return {
    settings: { oldestCount, latestCount },
    isStoredValueUnreadable:
      parsed.isStoredValueUnreadable ||
      (storedValue !== null &&
        (!hasReadableOldestCount || !hasReadableLatestCount)),
  };
};

export const serializeConsoleCommentFoldSettings = (
  settings: ConsoleCommentFoldSettings,
): string => JSON.stringify(settings);

export const parseConsoleAwaitingOwnerListVisibilitySettings = (
  storedValue: string | null,
): ParsedConsoleDeviceSettings<ConsoleAwaitingOwnerListVisibilitySettings> => {
  const parsed = parseStoredRecord(storedValue);
  const showExecutiveSummaryAndActionButton =
    typeof parsed.record?.showExecutiveSummaryAndActionButton === 'boolean'
      ? parsed.record.showExecutiveSummaryAndActionButton
      : DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS.showExecutiveSummaryAndActionButton;
  const hasReadableVisibility =
    typeof parsed.record?.showExecutiveSummaryAndActionButton === 'boolean';

  return {
    settings: { showExecutiveSummaryAndActionButton },
    isStoredValueUnreadable:
      parsed.isStoredValueUnreadable ||
      (storedValue !== null && !hasReadableVisibility),
  };
};

export const serializeConsoleAwaitingOwnerListVisibilitySettings = (
  settings: ConsoleAwaitingOwnerListVisibilitySettings,
): string => JSON.stringify(settings);

export const parseConsoleCommentFoldCountInput = (inputText: string): number =>
  Math.max(0, parseInt(inputText, 10) || 0);
