import { describe, expect, it } from 'vitest';
import type { ProjectItem } from './ProjectItem';
import type { Story } from './Story';
import { groupProjectItemsByStory, projectItemsArrangeByStory } from './Story';

const item = (
  projectItemId: string,
  storyOptionId: string | null,
): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 1,
  title: projectItemId,
  status: null,
  storyOptionId,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
});

const story = (storyOptionId: string, order: number): Story => ({
  storyOptionId,
  name: storyOptionId,
  color: 'BLUE',
  description: '',
  order,
});

const itemWithBoardPosition = (
  projectItemId: string,
  storyOptionId: string | null,
  boardPosition?: number,
): ProjectItem => ({
  ...item(projectItemId, storyOptionId),
  ...(boardPosition === undefined ? {} : { boardPosition }),
});

describe('Story', () => {
  it('creates one group per story in ascending order and keeps item order', () => {
    const stories: Story[] = [
      {
        storyOptionId: 'story-b',
        name: 'Beta',
        color: 'BLUE',
        description: '',
        order: 2,
      },
      {
        storyOptionId: 'story-a',
        name: 'Alpha',
        color: 'RED',
        description: '',
        order: 1,
      },
    ];
    const items = [
      item('item-b1', 'story-b'),
      item('item-a1', 'story-a'),
      item('item-b2', 'story-b'),
      item('unassigned', null),
    ];
    expect(groupProjectItemsByStory(stories, items)).toEqual([
      { story: stories[1], items: [items[1]] },
      { story: stories[0], items: [items[0], items[2]] },
    ]);
  });

  it('arranges project items by story while preserving input order', () => {
    const stories = [
      story('story-b', 2),
      story('story-a', 1),
      story('story-empty', 3),
    ];
    const items = [
      itemWithBoardPosition('item-b-without-position', 'story-b'),
      itemWithBoardPosition('item-unmatched', 'story-missing', 0),
      itemWithBoardPosition('item-a-late', 'story-a', 5),
      itemWithBoardPosition('item-b-first', 'story-b', 1),
      itemWithBoardPosition('item-a-first', 'story-a', 0),
      itemWithBoardPosition('item-unassigned', null, 2),
      itemWithBoardPosition('item-b-without-position-later', 'story-b'),
    ];

    expect(projectItemsArrangeByStory(stories, items)).toEqual([
      {
        story: stories[1],
        items: [items[4], items[2]],
      },
      {
        story: stories[0],
        items: [items[0], items[3], items[6]],
      },
      {
        story: null,
        items: [items[1], items[5]],
      },
    ]);
  });

  it('omits empty stories and returns no entries for no items', () => {
    const stories = [story('story-a', 1), story('story-empty', 2)];
    const items = [itemWithBoardPosition('item-a', 'story-a')];

    expect(projectItemsArrangeByStory(stories, [])).toEqual([]);
    expect(projectItemsArrangeByStory(stories, items)).toEqual([
      { story: stories[0], items },
    ]);
  });

  it('does not mutate the input arrays or their item order', () => {
    const stories = [story('story-b', 2), story('story-a', 1)];
    const items = [
      itemWithBoardPosition('item-b', 'story-b', 1),
      itemWithBoardPosition('item-a', 'story-a', 0),
    ];
    const storiesBefore = [...stories];
    const itemsBefore = [...items];

    projectItemsArrangeByStory(stories, items);

    expect(stories).toEqual(storiesBefore);
    expect(items).toEqual(itemsBefore);
  });
});
