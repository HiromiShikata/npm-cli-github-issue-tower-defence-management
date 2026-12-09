import { computeConsoleStoryCounts } from './consoleStoryCounts';
import { buildConsoleStoryRenderEntries } from './consoleStoryHideFilters';
import type { ConsoleListItem, ConsoleStoryEntry } from './types';

const makeItem = (
  number: number,
  overrides: Partial<ConsoleListItem> = {},
): ConsoleListItem => ({
  number,
  title: `Task ${number}`,
  url: `https://github.com/demo/repo/issues/${number}`,
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: `item-${number}`,
  itemId: `item-${number}`,
  isPr: false,
  story: 'Story',
  status: 'Preparation',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
  ...overrides,
});

const makeStory = (
  id: string,
  color: ConsoleStoryEntry['color'],
  items: ConsoleListItem[],
): ConsoleStoryEntry => ({
  storyName: id,
  storyOptionId: id,
  color,
  description: '',
  openItemCount: items.filter((item) => item.status !== 'Done').length,
  storyViewUrl: null,
  items,
});

const stories: ConsoleStoryEntry[] = [
  makeStory('plain', 'BLUE', [
    makeItem(1),
    makeItem(2, { nextActionDate: '2026-12-10' }),
    makeItem(3, { status: 'Done' }),
  ]),
  makeStory('triggered-only', 'PURPLE', [
    makeItem(4, {
      dependedIssueUrls: ['https://github.com/demo/repo/issues/9'],
    }),
    makeItem(5, { nextActionHour: 9 }),
  ]),
  makeStory('empty', 'GREEN', []),
  makeStory('archived', 'GRAY', [makeItem(6), makeItem(7)]),
];

const displayed = (
  overrides: Partial<Parameters<typeof buildConsoleStoryRenderEntries>[0]> = {},
  source: ConsoleStoryEntry[] = stories,
) =>
  buildConsoleStoryRenderEntries({
    stories: source,
    effectiveStatusSelection: [],
    showDone: false,
    hideTriggered: false,
    hideEmptyStories: false,
    ...overrides,
  });

describe('computeConsoleStoryCounts', () => {
  it('reports filtered equal to total when no filter is applied', () => {
    expect(
      computeConsoleStoryCounts({
        allStories: stories,
        showDone: false,
        displayedStories: displayed(),
      }),
    ).toEqual({
      tasks: { filtered: 6, total: 6 },
      stories: { filtered: 4, total: 4 },
    });
  });

  it('keeps total unchanged and lowers filtered when archived stories are hidden', () => {
    const nonArchived = stories.filter((entry) => entry.color !== 'GRAY');
    expect(
      computeConsoleStoryCounts({
        allStories: stories,
        showDone: false,
        displayedStories: displayed({}, nonArchived),
      }),
    ).toEqual({
      tasks: { filtered: 4, total: 6 },
      stories: { filtered: 3, total: 4 },
    });
  });

  it('keeps total unchanged and lowers filtered when triggered tasks are hidden', () => {
    expect(
      computeConsoleStoryCounts({
        allStories: stories,
        showDone: false,
        displayedStories: displayed({ hideTriggered: true }),
      }),
    ).toEqual({
      tasks: { filtered: 3, total: 6 },
      stories: { filtered: 4, total: 4 },
    });
  });

  it('keeps total unchanged and lowers the story filtered count when empty stories are hidden', () => {
    expect(
      computeConsoleStoryCounts({
        allStories: stories,
        showDone: false,
        displayedStories: displayed({ hideEmptyStories: true }),
      }),
    ).toEqual({
      tasks: { filtered: 6, total: 6 },
      stories: { filtered: 3, total: 4 },
    });
  });

  it('combines hide triggered and hide empty', () => {
    expect(
      computeConsoleStoryCounts({
        allStories: stories,
        showDone: false,
        displayedStories: displayed({
          hideTriggered: true,
          hideEmptyStories: true,
        }),
      }),
    ).toEqual({
      tasks: { filtered: 3, total: 6 },
      stories: { filtered: 2, total: 4 },
    });
  });

  it('keeps total unchanged under a status selection and sums the displayed badges', () => {
    const shown = displayed({ effectiveStatusSelection: ['Done'] });
    const result = computeConsoleStoryCounts({
      allStories: stories,
      showDone: false,
      displayedStories: shown,
    });
    expect(result.tasks.total).toBe(6);
    expect(result.stories.total).toBe(4);
    expect(result.tasks.filtered).toBe(
      shown.reduce((sum, entry) => sum + entry.badgeCount, 0),
    );
    expect(result.stories.filtered).toBe(shown.length);
    expect(result.stories.filtered).toBeLessThan(4);
  });

  it('computes counts at the scale of the live console', () => {
    const large = Array.from({ length: 40 }, (_, storyIndex) =>
      makeStory(
        `story-${storyIndex}`,
        storyIndex % 4 === 0 ? 'GRAY' : 'BLUE',
        Array.from({ length: storyIndex === 0 ? 0 : 10 }, (_, itemIndex) =>
          makeItem(storyIndex * 100 + itemIndex, {
            nextActionHour: itemIndex % 5 === 0 ? 9 : null,
          }),
        ),
      ),
    );
    const nonArchived = large.filter((entry) => entry.color !== 'GRAY');
    const result = computeConsoleStoryCounts({
      allStories: large,
      showDone: false,
      displayedStories: displayed({ hideTriggered: true }, nonArchived),
    });
    expect(result).toEqual({
      tasks: { filtered: 240, total: 390 },
      stories: { filtered: 30, total: 40 },
    });
  });
});
