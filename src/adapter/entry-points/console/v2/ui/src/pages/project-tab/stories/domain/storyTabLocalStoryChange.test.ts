import { describe, expect, it } from 'vitest';
import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { Story } from '../../../../domain/Story';
import {
  itemsAfterStoryDeletion,
  storiesAfterDeletion,
} from './storyTabLocalStoryChange';

const story = (storyOptionId: string): Story => ({
  storyOptionId,
  name: storyOptionId,
  color: 'BLUE',
  description: '',
  order: 0,
});
const item = (
  projectItemId: string,
  storyOptionId: string | null,
): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 1,
  title: projectItemId,
  status: 'Todo',
  storyOptionId,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00.000Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
});

describe('storyTabLocalStoryChange', () => {
  it.each([
    {
      name: 'removes only the deleted story',
      stories: ['story-a', 'story-b'],
      deleted: 'story-a',
      expected: ['story-b'],
    },
    {
      name: 'keeps every story when the id is unknown',
      stories: ['story-a'],
      deleted: 'story-z',
      expected: ['story-a'],
    },
  ])('storiesAfterDeletion: $name', ({ stories, deleted, expected }) => {
    expect(
      storiesAfterDeletion(stories.map(story), deleted).map(
        (value) => value.storyOptionId,
      ),
    ).toEqual(expected);
  });

  it.each([
    {
      name: 'moves the items of the deleted story to no story',
      items: [item('item-1', 'story-a'), item('item-2', 'story-b')],
      expected: [null, 'story-b'],
    },
    {
      name: 'leaves items with no story unchanged',
      items: [item('item-3', null)],
      expected: [null],
    },
  ])('itemsAfterStoryDeletion: $name', ({ items, expected }) => {
    expect(
      itemsAfterStoryDeletion(items, 'story-a').map(
        (value) => value.storyOptionId,
      ),
    ).toEqual(expected);
  });
});
