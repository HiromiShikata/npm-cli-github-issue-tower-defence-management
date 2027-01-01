import { buildConsoleListRows } from './grouping';
import type { ConsoleListItem } from './types';

const cachedConsoleIssue = (
  number: number,
  story: string,
  storyOptionId?: string,
): ConsoleListItem => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/example/repository/issues/${number}`,
  repo: 'repository',
  nameWithOwner: 'example/repository',
  projectItemId: `project-item-${number}`,
  itemId: `item-${number}`,
  isPr: false,
  story,
  storyOptionId,
  status: 'Todo',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
});

describe('console Story grouping for cached option IDs', () => {
  it('puts cache-updated and already identified issues under one Story heading', () => {
    const items = [
      cachedConsoleIssue(1, 'Story B'),
      cachedConsoleIssue(2, 'Story B', 'story-b-id'),
    ];

    const rows = buildConsoleListRows(items, {}, ['Story B']);
    const headings = rows.filter((row) => row.kind === 'group-header');

    expect(headings).toHaveLength(1);
    expect(headings[0]).toMatchObject({
      story: 'Story B',
      storyOptionId: 'story-b-id',
      count: 2,
    });
  });
});
