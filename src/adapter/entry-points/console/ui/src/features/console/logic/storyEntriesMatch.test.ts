import { describe, expect, it } from '@jest/globals';
import { storyEntriesMatchWrittenFields } from './storyEntriesMatch';
import type { ConsoleStoryEntry } from './types';

const story = (
  overrides: Partial<ConsoleStoryEntry> &
    Pick<ConsoleStoryEntry, 'storyOptionId'>,
): ConsoleStoryEntry =>
  ({
    storyName: 'Alpha',
    color: 'BLUE',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
    ...overrides,
  }) as ConsoleStoryEntry;

describe('storyEntriesMatchWrittenFields', () => {
  it.each([
    {
      name: 'same written fields with different item data',
      left: [story({ storyOptionId: 'a' })],
      right: [
        { ...story({ storyOptionId: 'a', openItemCount: 3 }), items: [] },
      ],
      expected: true,
    },
    {
      name: 'a renamed story',
      left: [story({ storyOptionId: 'a', storyName: 'Beta' })],
      right: [story({ storyOptionId: 'a', storyName: 'Alpha' })],
      expected: false,
    },
    {
      name: 'a different order',
      left: [story({ storyOptionId: 'a' }), story({ storyOptionId: 'b' })],
      right: [story({ storyOptionId: 'b' }), story({ storyOptionId: 'a' })],
      expected: false,
    },
    {
      name: 'a story the server list no longer has',
      left: [story({ storyOptionId: 'a' }), story({ storyOptionId: 'b' })],
      right: [story({ storyOptionId: 'a' })],
      expected: false,
    },
  ])('returns $expected for $name', ({ left, right, expected }) => {
    expect(storyEntriesMatchWrittenFields(left, right)).toBe(expected);
  });
});
