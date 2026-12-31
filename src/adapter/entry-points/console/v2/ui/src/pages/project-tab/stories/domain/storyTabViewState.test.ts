import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STORY_TAB_ROW_FIELDS,
  readStoryTabViewState,
  type StoryTabViewState,
  writeStoryTabViewState,
} from './storyTabViewState';

describe('story tab URL view state', () => {
  it('reads defaults and ignores unknown field names', () => {
    expect(readStoryTabViewState('')).toEqual({
      searchQuery: '',
      selectedStatuses: null,
      shownRowFields: DEFAULT_STORY_TAB_ROW_FIELDS,
    });
    expect(
      readStoryTabViewState(
        '?q=Road%20Map&status=Todo&status=In%20Progress&shownStoryField=status&shownStoryField=agent&unknown=x',
      ),
    ).toEqual({
      searchQuery: 'Road Map',
      selectedStatuses: ['Todo', 'In Progress'],
      shownRowFields: ['status', 'agent'],
    });
  });

  it('distinguishes an empty status selection from an absent status selection', () => {
    expect(readStoryTabViewState('?status=')).toMatchObject({
      selectedStatuses: [],
    });
    expect(readStoryTabViewState('?q=x')).toMatchObject({
      selectedStatuses: null,
    });
  });

  it('writes repeated values, omits default fields, and preserves unrelated params', () => {
    const cases: { state: StoryTabViewState; expected: string }[] = [
      {
        state: {
          searchQuery: '',
          selectedStatuses: null,
          shownRowFields: [...DEFAULT_STORY_TAB_ROW_FIELDS],
        },
        expected: '?tab=stories',
      },
      {
        state: { searchQuery: 'A B', selectedStatuses: [], shownRowFields: [] },
        expected: '?tab=stories&q=A+B&status=&shownStoryField=',
      },
      {
        state: {
          searchQuery: 'x',
          selectedStatuses: ['Todo', 'Done'],
          shownRowFields: ['status', 'agent'],
        },
        expected:
          '?tab=stories&q=x&status=Todo&status=Done&shownStoryField=status&shownStoryField=agent',
      },
    ];

    for (const testCase of cases) {
      expect(
        writeStoryTabViewState('?tab=stories&old=removed', testCase.state),
        JSON.stringify(testCase.state),
      ).toBe(testCase.expected);
    }
  });
});
