import {
  COMMENT_FOLD_SETTINGS_KEY,
  DEFAULT_COMMENT_FOLD_LATEST_COUNT,
  DEFAULT_COMMENT_FOLD_OLDEST_COUNT,
  parseCommentFoldSettings,
  readCommentFoldSettings,
  writeCommentFoldSettings,
} from './commentFoldSettings';

describe('parseCommentFoldSettings', () => {
  it.each([
    {
      name: 'no stored value',
      raw: null,
      expected: { oldestCount: 2, latestCount: 2 },
    },
    {
      name: 'malformed JSON',
      raw: '{',
      expected: { oldestCount: 2, latestCount: 2 },
    },
    {
      name: 'JSON array',
      raw: '[1,2]',
      expected: { oldestCount: 2, latestCount: 2 },
    },
    {
      name: 'JSON null',
      raw: 'null',
      expected: { oldestCount: 2, latestCount: 2 },
    },
    {
      name: 'valid values',
      raw: '{"oldestCount":5,"latestCount":0}',
      expected: { oldestCount: 5, latestCount: 0 },
    },
    {
      name: 'negative oldest falls back',
      raw: '{"oldestCount":-1,"latestCount":3}',
      expected: { oldestCount: 2, latestCount: 3 },
    },
    {
      name: 'fractional latest falls back',
      raw: '{"oldestCount":4,"latestCount":1.5}',
      expected: { oldestCount: 4, latestCount: 2 },
    },
    {
      name: 'string values fall back',
      raw: '{"oldestCount":"3","latestCount":"3"}',
      expected: { oldestCount: 2, latestCount: 2 },
    },
    {
      name: 'missing fields fall back',
      raw: '{}',
      expected: { oldestCount: 2, latestCount: 2 },
    },
  ])('$name', ({ raw, expected }) => {
    expect(parseCommentFoldSettings(raw)).toEqual(expected);
  });

  it('exposes the default counts as 2 and 2', () => {
    expect(DEFAULT_COMMENT_FOLD_OLDEST_COUNT).toBe(2);
    expect(DEFAULT_COMMENT_FOLD_LATEST_COUNT).toBe(2);
  });
});

describe('readCommentFoldSettings and writeCommentFoldSettings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns defaults when nothing is stored', () => {
    expect(readCommentFoldSettings()).toEqual({
      oldestCount: 2,
      latestCount: 2,
    });
  });

  it('round-trips the saved counts through localStorage under the fixed key', () => {
    writeCommentFoldSettings({ oldestCount: 1, latestCount: 6 });
    expect(localStorage.getItem(COMMENT_FOLD_SETTINGS_KEY)).toBe(
      '{"oldestCount":1,"latestCount":6}',
    );
    expect(readCommentFoldSettings()).toEqual({
      oldestCount: 1,
      latestCount: 6,
    });
  });
});
