import { describe, expect, it } from 'vitest';
import {
  CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS_STORAGE_KEY,
  CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
  DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
  DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
  parseConsoleAwaitingOwnerListVisibilitySettings,
  parseConsoleCommentFoldCountInput,
  parseConsoleCommentFoldSettings,
  serializeConsoleAwaitingOwnerListVisibilitySettings,
  serializeConsoleCommentFoldSettings,
} from './ConsoleDeviceSettings';

describe('parseConsoleCommentFoldSettings', () => {
  it('parses stored settings and independently defaults unreadable fields', () => {
    const cases = [
      {
        raw: null,
        expected: {
          settings: DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
          isStoredValueUnreadable: false,
        },
      },
      {
        raw: '{"oldestCount":4,"latestCount":7}',
        expected: {
          settings: { oldestCount: 4, latestCount: 7 },
          isStoredValueUnreadable: false,
        },
      },
      {
        raw: '{"oldestCount":4}',
        expected: {
          settings: { oldestCount: 4, latestCount: 2 },
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '{"latestCount":7}',
        expected: {
          settings: { oldestCount: 2, latestCount: 7 },
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '{"oldestCount":-1,"latestCount":1.5}',
        expected: {
          settings: { oldestCount: 2, latestCount: 2 },
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '{"oldestCount":"4","latestCount":null}',
        expected: {
          settings: { oldestCount: 2, latestCount: 2 },
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '[]',
        expected: {
          settings: DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '4',
        expected: {
          settings: DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '{not-json',
        expected: {
          settings: DEFAULT_CONSOLE_COMMENT_FOLD_SETTINGS,
          isStoredValueUnreadable: true,
        },
      },
    ];

    for (const testCase of cases) {
      expect(parseConsoleCommentFoldSettings(testCase.raw)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('parseConsoleAwaitingOwnerListVisibilitySettings', () => {
  it('parses stored visibility and defaults unreadable stored values', () => {
    const cases = [
      {
        raw: null,
        expected: {
          settings: DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
          isStoredValueUnreadable: false,
        },
      },
      {
        raw: '{"showExecutiveSummaryAndActionButton":false}',
        expected: {
          settings: { showExecutiveSummaryAndActionButton: false },
          isStoredValueUnreadable: false,
        },
      },
      {
        raw: '{}',
        expected: {
          settings: DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '{"showExecutiveSummaryAndActionButton":"false"}',
        expected: {
          settings: DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: 'true',
        expected: {
          settings: DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
          isStoredValueUnreadable: true,
        },
      },
      {
        raw: '{not-json',
        expected: {
          settings: DEFAULT_CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS,
          isStoredValueUnreadable: true,
        },
      },
    ];

    for (const testCase of cases) {
      expect(
        parseConsoleAwaitingOwnerListVisibilitySettings(testCase.raw),
      ).toEqual(testCase.expected);
    }
  });
});

describe('parseConsoleCommentFoldCountInput', () => {
  it('converts text to a non-negative integer count', () => {
    const cases = [
      { inputText: '12 comments', expected: 12 },
      { inputText: ' 7 ', expected: 7 },
      { inputText: '0', expected: 0 },
      { inputText: '-3', expected: 0 },
      { inputText: 'not a number', expected: 0 },
      { inputText: '', expected: 0 },
    ];

    for (const testCase of cases) {
      expect(parseConsoleCommentFoldCountInput(testCase.inputText)).toBe(
        testCase.expected,
      );
    }
  });
});

describe('ConsoleDeviceSettings serialization', () => {
  it('serializes settings that parse back to the same settings', () => {
    const commentFoldSettings = { oldestCount: 3, latestCount: 9 };
    const visibilitySettings = {
      showExecutiveSummaryAndActionButton: false,
    };

    expect(
      parseConsoleCommentFoldSettings(
        serializeConsoleCommentFoldSettings(commentFoldSettings),
      ),
    ).toEqual({
      settings: commentFoldSettings,
      isStoredValueUnreadable: false,
    });
    expect(
      parseConsoleAwaitingOwnerListVisibilitySettings(
        serializeConsoleAwaitingOwnerListVisibilitySettings(visibilitySettings),
      ),
    ).toEqual({
      settings: visibilitySettings,
      isStoredValueUnreadable: false,
    });
  });

  it('uses storage keys distinct from V1 settings keys', () => {
    expect(CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY).not.toBe(
      'tdpm-comment-fold-settings',
    );
    expect(
      CONSOLE_AWAITING_OWNER_LIST_VISIBILITY_SETTINGS_STORAGE_KEY,
    ).not.toBe('tdpm-awaiting-owner-list-visibility-settings');
  });
});
