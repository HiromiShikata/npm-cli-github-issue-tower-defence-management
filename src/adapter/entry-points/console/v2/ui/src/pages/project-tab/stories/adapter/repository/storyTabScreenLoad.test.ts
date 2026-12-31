import { describe, expect, it } from 'vitest';
import type { Project } from '../../../../../domain/Project';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { Story } from '../../../../../domain/Story';
import { createInMemoryClock } from '../../../../../usecase/inMemoryClock';
import { createInMemoryLocalStore } from '../../../../../usecase/inMemoryLocalStore';
import type { ScreenData } from '../../../../../usecase/screenData';
import { screenSnapshotReload } from '../../../../../usecase/screenSnapshotReload';
import { storyTabScreenLoad } from './storyTabScreenLoad';

const PJCODE = 'pj-test';
const SCREEN_URL = '/v2/pj-test/stories';

const project: Project = {
  pjcode: PJCODE,
  name: 'Project for stories tab',
  githubProjectUrl: 'https://github.com/orgs/example/projects/1',
};

const story = (storyOptionId: string, order: number): Story => ({
  storyOptionId,
  name: `Name of ${storyOptionId}`,
  color: 'BLUE',
  description: '',
  order,
});

const item = (
  projectItemId: string,
  storyOptionId: string | null,
): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 1,
  title: `Title of ${projectItemId}`,
  status: 'In Progress',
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

const seededStories = [story('story-a', 1), story('story-b', 2)];
const seededItems = [
  item('item-1', 'story-a'),
  item('item-2', 'story-b'),
  item('item-3', null),
];

describe('storyTabScreenLoad', () => {
  it('returns the pinned project, stories and items when the screen is already pinned', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    const pinned: ScreenData = {
      snapshot: {
        screenUrl: SCREEN_URL,
        revision: 3,
        pinnedAt: new Date('2026-12-23T00:00:00Z'),
      },
      project,
      stories: seededStories,
      items: seededItems,
      rejectedOperationCount: 0,
    };
    await localStore.screenSnapshotRepository.save(pinned);

    const result = await storyTabScreenLoad({
      localStore,
      clock,
      pjcode: PJCODE,
      screenUrl: SCREEN_URL,
    });

    expect(result).toEqual({
      kind: 'loaded',
      project,
      stories: seededStories,
      items: seededItems,
    });
    expect(await localStore.screenSnapshotRepository.load(SCREEN_URL)).toEqual(
      pinned,
    );
  });

  it('keeps returning the pinned stories and items after the store changes without a reload', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.storyRepository.replaceAll(PJCODE, seededStories);
    await localStore.projectItemRepository.replaceAll(PJCODE, seededItems);

    const reloaded = await screenSnapshotReload({ localStore, clock })({
      pjcode: PJCODE,
      screenUrl: SCREEN_URL,
    });
    expect(reloaded.kind).toBe('reloaded');
    if (reloaded.kind !== 'reloaded') return;

    await localStore.storyRepository.replaceAll(PJCODE, [
      ...seededStories,
      story('story-added', 3),
    ]);
    await localStore.projectItemRepository.replaceAll(PJCODE, [
      ...seededItems,
      item('item-added', 'story-added'),
    ]);

    const result = await storyTabScreenLoad({
      localStore,
      clock,
      pjcode: PJCODE,
      screenUrl: SCREEN_URL,
    });

    expect(result).toEqual({
      kind: 'loaded',
      project,
      stories: reloaded.screen.stories,
      items: reloaded.screen.items,
    });
  });

  it('returns failed with a non-empty message when the screen is not pinned and the project is not cached', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();

    const result = await storyTabScreenLoad({
      localStore,
      clock,
      pjcode: PJCODE,
      screenUrl: SCREEN_URL,
    });

    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.message.length).toBeGreaterThan(0);
  });

  it('returns the cached project, stories and items when the screen is not pinned and the project is cached', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.storyRepository.replaceAll(PJCODE, seededStories);
    await localStore.projectItemRepository.replaceAll(PJCODE, seededItems);

    const result = await storyTabScreenLoad({
      localStore,
      clock,
      pjcode: PJCODE,
      screenUrl: SCREEN_URL,
    });

    expect(result.kind).toBe('loaded');
    if (result.kind !== 'loaded') return;
    expect(result.project).toEqual(project);
    expect(result.stories).toEqual(seededStories);
    expect(result.items.map((value) => value.projectItemId)).toEqual(
      seededItems.map((value) => value.projectItemId),
    );
  });
});
