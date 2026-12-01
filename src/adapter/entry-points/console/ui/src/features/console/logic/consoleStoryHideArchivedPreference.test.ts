import {
  CONSOLE_STORY_HIDE_ARCHIVED_STORAGE_KEY,
  CONSOLE_STORY_LEGACY_SHOW_ARCHIVED_STORAGE_KEY,
  readConsoleStoryHideArchivedPreference,
} from './consoleStoryHideArchivedPreference';

const createStorage = (values: Record<string, string>) => ({
  getItem: (key: string): string | null =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null,
});

describe('readConsoleStoryHideArchivedPreference', () => {
  it('uses the hide-archived key name and the legacy show-archived key name', () => {
    expect(CONSOLE_STORY_HIDE_ARCHIVED_STORAGE_KEY).toBe(
      'console-story-hide-archived',
    );
    expect(CONSOLE_STORY_LEGACY_SHOW_ARCHIVED_STORAGE_KEY).toBe(
      'console-story-show-archived',
    );
  });

  it.each([
    {
      name: 'hides archived stories by default when nothing is stored',
      stored: {},
      expected: true,
    },
    {
      name: 'keeps a user who had turned the legacy Archived switch on showing archived stories',
      stored: { 'console-story-show-archived': 'true' },
      expected: false,
    },
    {
      name: 'keeps a user whose legacy Archived switch was off hiding archived stories',
      stored: { 'console-story-show-archived': 'false' },
      expected: true,
    },
    {
      name: 'hides archived stories when the legacy value is neither true nor false',
      stored: { 'console-story-show-archived': 'junk' },
      expected: true,
    },
    {
      name: 'reads a stored hide-archived true as hiding archived stories',
      stored: { 'console-story-hide-archived': 'true' },
      expected: true,
    },
    {
      name: 'reads a stored hide-archived false as showing archived stories',
      stored: { 'console-story-hide-archived': 'false' },
      expected: false,
    },
    {
      name: 'prefers the stored hide-archived value over the legacy value',
      stored: {
        'console-story-hide-archived': 'true',
        'console-story-show-archived': 'true',
      },
      expected: true,
    },
    {
      name: 'prefers a stored hide-archived false over a legacy false',
      stored: {
        'console-story-hide-archived': 'false',
        'console-story-show-archived': 'false',
      },
      expected: false,
    },
  ])('$name', ({ stored, expected }) => {
    expect(readConsoleStoryHideArchivedPreference(createStorage(stored))).toBe(
      expected,
    );
  });
});
