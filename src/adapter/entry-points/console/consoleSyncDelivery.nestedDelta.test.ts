import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  applyConsoleListsResponse,
  buildConsoleTabPayload,
  isConsoleListsResponse,
  type ConsoleListsResponse,
} from './ui/src/features/console/lib/consoleListSync';
import { createConsoleSyncService } from './consoleSyncDelivery';

type NestedStoryItem = {
  projectItemId: string;
  title: string;
  body: string;
};

type NestedStory = {
  storyOptionId: string;
  title: string;
  openItemCount: number;
  items: NestedStoryItem[];
};

type StoriesDocument = {
  items: [];
  stories: Record<string, NestedStory>;
  generatedAt: string;
};

const writeJson = (directory: string, relativePath: string, value: unknown) => {
  const filePath = path.join(directory, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
  const future = new Date(Date.now() + 2_000);
  fs.utimesSync(filePath, future, future);
};

const createStory = (
  storyOptionId: string,
  itemCount: number,
): NestedStory => ({
  storyOptionId,
  title: `Story ${storyOptionId}`,
  openItemCount: itemCount,
  items: Array.from({ length: itemCount }, (_value, itemIndex) => ({
    projectItemId: `${storyOptionId}-item-${itemIndex}`,
    title: `Item ${itemIndex}`,
    body: 'x'.repeat(800),
  })),
});

const createStoriesDocument = (): StoriesDocument => ({
  items: [],
  stories: {
    'story-a': createStory('story-a', 300),
    'story-b': createStory('story-b', 300),
  },
  generatedAt: '2026-01-01T00:00:00.000Z',
});

const createProject = (directory: string, projectCode: string): void => {
  writeJson(directory, `${projectCode}/prs/list.json`, {
    items: [{ projectItemId: 'row-1', title: 'one' }],
    statusOptions: [{ name: 'Todo' }],
  });
  writeJson(
    directory,
    `${projectCode}/stories/list.json`,
    createStoriesDocument(),
  );
};

const responseFrom = (body: unknown): ConsoleListsResponse => {
  if (!isConsoleListsResponse(body))
    throw new Error('unexpected list response');
  return body;
};

const readListsBody = (
  service: ReturnType<typeof createConsoleSyncService>,
  directory: string,
  projectCode: string,
  since: number | null,
): ConsoleListsResponse => {
  const result = service.readLists(directory, projectCode, since);
  if (result.kind !== 'ok') throw new Error(result.message);
  return responseFrom(result.body);
};

const readExpectedStories = (
  service: ReturnType<typeof createConsoleSyncService>,
  directory: string,
  projectCode: string,
): Record<string, unknown> => {
  const full = readListsBody(service, directory, projectCode, null);
  const applied = applyConsoleListsResponse(projectCode, null, full);
  if (applied === 'resync') throw new Error('full response did not apply');
  return buildConsoleTabPayload(applied.stored.tabs.stories);
};

const expectNestedDeltaRoundTrip = (
  service: ReturnType<typeof createConsoleSyncService>,
  directory: string,
  projectCode: string,
  previous: ConsoleListsResponse,
): void => {
  const delta = readListsBody(
    service,
    directory,
    projectCode,
    previous.revision,
  );
  expect(delta.mode).toBe('delta');
  expect(Buffer.byteLength(JSON.stringify(delta))).toBeLessThan(20_000);
  const applied = applyConsoleListsResponse(projectCode, null, previous);
  if (applied === 'resync') throw new Error('full response did not apply');
  const merged = applyConsoleListsResponse(projectCode, applied.stored, delta);
  if (merged === 'resync') throw new Error('delta did not apply');
  expect(buildConsoleTabPayload(merged.stored.tabs.stories)).toEqual(
    readExpectedStories(service, directory, projectCode),
  );
};

describe('console sync delivery nested story deltas', () => {
  let directory: string;
  let services: Array<ReturnType<typeof createConsoleSyncService>> = [];

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-nested-'));
    createProject(directory, 'example-project');
  });

  afterEach(async () => {
    for (const service of services) await service.flush();
    fs.rmSync(directory, { recursive: true, force: true });
    services = [];
  });

  it.each([
    {
      name: 'changes one nested item field',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-a'].items[100].title = 'Changed title';
      },
    },
    {
      name: 'adds one nested item',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-a'].items.push({
          projectItemId: 'story-a-item-added',
          title: 'Added item',
          body: 'x'.repeat(800),
        });
        document.stories['story-a'].openItemCount += 1;
      },
    },
    {
      name: 'removes one nested item',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-a'].items.splice(100, 1);
        document.stories['story-a'].openItemCount -= 1;
      },
    },
    {
      name: 'reorders nested items',
      mutate: (document: StoriesDocument): void => {
        const [movedItem] = document.stories['story-a'].items.splice(100, 1);
        document.stories['story-a'].items.splice(200, 0, movedItem);
      },
    },
    {
      name: 'adds one story',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-c'] = createStory('story-c', 1);
      },
    },
    {
      name: 'removes one story',
      mutate: (document: StoriesDocument): void => {
        delete document.stories['story-b'];
      },
    },
    {
      name: 'changes a story field',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-a'].openItemCount = 12;
      },
    },
    {
      name: 'moves an item between stories',
      mutate: (document: StoriesDocument): void => {
        const [movedItem] = document.stories['story-a'].items.splice(100, 1);
        document.stories['story-b'].items.splice(150, 0, movedItem);
        document.stories['story-a'].openItemCount -= 1;
        document.stories['story-b'].openItemCount += 1;
      },
    },
  ])('$name stays small and preserves the nested story state', ({ mutate }) => {
    const document = createStoriesDocument();
    const service = createConsoleSyncService(100);
    services.push(service);
    const full = readListsBody(service, directory, 'example-project', null);
    mutate(document);
    writeJson(directory, 'example-project/stories/list.json', document);
    expectNestedDeltaRoundTrip(service, directory, 'example-project', full);
  });

  it('merges two successive nested changes when polling from the first revision', () => {
    const document = createStoriesDocument();
    const service = createConsoleSyncService(100);
    services.push(service);
    const first = readListsBody(service, directory, 'example-project', null);
    document.stories['story-a'].items[10].title = 'First change';
    writeJson(directory, 'example-project/stories/list.json', document);
    const firstDelta = readListsBody(
      service,
      directory,
      'example-project',
      first.revision,
    );
    document.stories['story-b'].items[20].title = 'Second change';
    writeJson(directory, 'example-project/stories/list.json', document);
    const mergedDelta = readListsBody(
      service,
      directory,
      'example-project',
      first.revision,
    );
    expect(firstDelta.mode).toBe('delta');
    expect(mergedDelta.mode).toBe('delta');
    expect(Buffer.byteLength(JSON.stringify(mergedDelta))).toBeLessThan(20_000);
    const applied = applyConsoleListsResponse('example-project', null, first);
    if (applied === 'resync') throw new Error('full response did not apply');
    const merged = applyConsoleListsResponse(
      'example-project',
      applied.stored,
      mergedDelta,
    );
    if (merged === 'resync') throw new Error('merged delta did not apply');
    expect(buildConsoleTabPayload(merged.stored.tabs.stories)).toEqual(
      readExpectedStories(service, directory, 'example-project'),
    );
  });
});
