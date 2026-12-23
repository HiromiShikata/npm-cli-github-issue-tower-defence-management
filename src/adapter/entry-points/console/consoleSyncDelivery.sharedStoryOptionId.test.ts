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

type SharedStoryItem = {
  projectItemId: string;
  storyOptionId: string;
  title: string;
  executiveSummary: string;
};

type SharedStory = {
  storyOptionId: string;
  title: string;
  openItemCount: number;
  items: SharedStoryItem[];
};

type StoriesDocument = {
  items: unknown[];
  stories: Record<string, SharedStory>;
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
): SharedStory => ({
  storyOptionId,
  title: `Story ${storyOptionId}`,
  openItemCount: itemCount,
  items: Array.from({ length: itemCount }, (_value, itemIndex) => ({
    projectItemId: `${storyOptionId}-item-${itemIndex}`,
    storyOptionId,
    title: `Item ${itemIndex}`,
    executiveSummary: 'x'.repeat(2_000),
  })),
});

const createStoriesDocument = (): StoriesDocument => ({
  items: [],
  stories: {
    'story-a': createStory('story-a', 120),
    'story-b': createStory('story-b', 1),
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

const readResponse = (body: unknown): ConsoleListsResponse => {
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
  return readResponse(result.body);
};

const expectDeltaRoundTrip = (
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
  expect(Buffer.byteLength(JSON.stringify(delta))).toBeLessThan(12_000);
  const storedPrevious = applyConsoleListsResponse(projectCode, null, previous);
  if (storedPrevious === 'resync')
    throw new Error('full response did not apply');
  const applied = applyConsoleListsResponse(
    projectCode,
    storedPrevious.stored,
    delta,
  );
  if (applied === 'resync') throw new Error('delta did not apply');
  const current = readListsBody(service, directory, projectCode, null);
  const expected = applyConsoleListsResponse(projectCode, null, current);
  if (expected === 'resync') throw new Error('current response did not apply');
  expect(buildConsoleTabPayload(applied.stored.tabs.stories)).toEqual(
    buildConsoleTabPayload(expected.stored.tabs.stories),
  );
};

describe('console sync delivery with shared story option ids', () => {
  let directory: string;
  let services: Array<ReturnType<typeof createConsoleSyncService>> = [];

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-shared-'));
    createProject(directory, 'example-project');
  });

  afterEach(async () => {
    for (const service of services) await service.flush();
    fs.rmSync(directory, { recursive: true, force: true });
    services = [];
  });

  it.each([
    {
      name: 'changes one nested item title',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-a'].items[60].title = 'Changed title';
      },
    },
    {
      name: 'adds one nested item',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-a'].items.push({
          projectItemId: 'story-a-item-added',
          storyOptionId: 'story-a',
          title: 'Added item',
          executiveSummary: 'x'.repeat(2_000),
        });
        document.stories['story-a'].openItemCount += 1;
      },
    },
    {
      name: 'removes one nested item',
      mutate: (document: StoriesDocument): void => {
        document.stories['story-a'].items.splice(60, 1);
        document.stories['story-a'].openItemCount -= 1;
      },
    },
    {
      name: 'reorders nested items',
      mutate: (document: StoriesDocument): void => {
        const [movedItem] = document.stories['story-a'].items.splice(60, 1);
        document.stories['story-a'].items.splice(90, 0, movedItem);
      },
    },
  ])('$name stays small and preserves nested order', ({ mutate }) => {
    const document = createStoriesDocument();
    const service = createConsoleSyncService(100);
    services.push(service);
    const previous = readListsBody(service, directory, 'example-project', null);
    mutate(document);
    writeJson(directory, 'example-project/stories/list.json', document);
    expectDeltaRoundTrip(service, directory, 'example-project', previous);
  });

  it('keeps story rows keyed by their unique story option id', () => {
    const document = createStoriesDocument();
    const service = createConsoleSyncService(100);
    services.push(service);
    const previous = readListsBody(service, directory, 'example-project', null);
    document.stories['story-a'].title = 'Changed story title';
    writeJson(directory, 'example-project/stories/list.json', document);
    expectDeltaRoundTrip(service, directory, 'example-project', previous);
  });
});
