import { describe, expect, it } from 'vitest';
import type { ProjectItem } from './ProjectItem';
import type { Story } from './Story';
import { groupProjectItemsByStory } from './Story';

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
});
