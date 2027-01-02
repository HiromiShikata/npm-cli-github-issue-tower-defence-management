import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  applyConsoleListsResponse,
  buildConsoleTabPayload,
  type ConsoleListsResponse,
} from './ui/src/features/console/lib/consoleListSync';
import { createConsoleSyncService } from './consoleSyncDelivery';
import { CONSOLE_LIST_TAB_NAMES } from './consoleTabNames';

const writeJson = (directory: string, relativePath: string, value: unknown) => {
  const filePath = path.join(directory, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
  const future = new Date(Date.now() + 2_000);
  fs.utimesSync(filePath, future, future);
};

const createProject = (directory: string, projectCode: string): void => {
  writeJson(directory, `${projectCode}/prs/list.json`, {
    items: [
      { projectItemId: 'row-1', title: 'one' },
      { projectItemId: 'row-2', title: 'two' },
      { projectItemId: 'row-3', title: 'three' },
    ],
    statusOptions: [{ name: 'Todo' }],
  });
  const stories = Object.fromEntries(
    Array.from({ length: 60 }, (_value, storyIndex) => [
      `story-${storyIndex}`,
      {
        title: `Story ${storyIndex}`,
        items: Array.from({ length: 20 }, (_item, itemIndex) => ({
          id: `story-${storyIndex}-item-${itemIndex}`,
          body: 'x'.repeat(300),
        })),
      },
    ]),
  );
  writeJson(directory, `${projectCode}/stories/list.json`, {
    items: [],
    stories,
    generatedAt: '2026-01-01T00:00:00.000Z',
  });
};

const isConsoleListsResponse = (body: unknown): body is ConsoleListsResponse =>
  typeof body === 'object' &&
  body !== null &&
  'revision' in body &&
  'mode' in body &&
  'tabs' in body &&
  'removedTabs' in body;

const responseFrom = (body: unknown): ConsoleListsResponse => {
  if (!isConsoleListsResponse(body)) {
    throw new Error('unexpected list response');
  }
  return body;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readJsonRecord = (filePath: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isRecord(value)) throw new Error('unexpected list source');
  return value;
};

const storiesOf = (document: unknown): Record<string, unknown> => {
  if (!isRecord(document) || !isRecord(document.stories)) {
    throw new Error('unexpected stories document');
  }
  return document.stories;
};

const readListsBody = (
  service: ReturnType<typeof createConsoleSyncService>,
  directory: string,
  projectCode: string,
  since: number | null,
): unknown => {
  const result = service.readLists(directory, projectCode, since);
  if (result.kind !== 'ok') throw new Error(result.message);
  return result.body;
};

describe('console sync delivery delta contract', () => {
  let directory: string;
  let services: Array<ReturnType<typeof createConsoleSyncService>> = [];

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-delta-'));
    createProject(directory, 'example-project');
  });

  afterEach(async () => {
    for (const service of services) await service.flush();
    fs.rmSync(directory, { recursive: true, force: true });
    services = [];
  });

  it('pins full, empty delta, changed-row delta, and detail sync behavior', async () => {
    writeJson(directory, 'example-project/prs/detail/row-1.json', {
      projectItemId: 'row-1',
      body: 'detail',
    });
    const service = createConsoleSyncService(100);
    services.push(service);
    const full = responseFrom(
      readListsBody(service, directory, 'example-project', null),
    );
    expect(full.mode).toBe('full');
    expect(full.tabs.prs.upserts).toHaveLength(3);
    const unchanged = responseFrom(
      readListsBody(service, directory, 'example-project', full.revision),
    );
    expect(unchanged).toEqual({
      revision: full.revision,
      mode: 'delta',
      tabs: {},
      removedTabs: [],
    });
    writeJson(directory, 'example-project/prs/list.json', {
      items: [
        { projectItemId: 'row-1', title: 'one changed' },
        { projectItemId: 'row-2', title: 'two' },
        { projectItemId: 'row-3', title: 'three' },
      ],
      statusOptions: [{ name: 'Todo' }],
    });
    const delta = responseFrom(
      readListsBody(service, directory, 'example-project', full.revision),
    );
    expect(delta.mode).toBe('delta');
    expect(delta.tabs.prs.upserts.map(({ id }) => id)).toEqual(['row-1']);
    const detail = await service.readDetails(
      directory,
      'example-project',
      null,
      0,
      10,
    );
    expect(detail.kind).toBe('ok');
    if (detail.kind === 'ok')
      expect(detail.body).toMatchObject({ mode: 'full' });
  });

  it('keeps a few changed rows below the delta size budget and applies the round trip', () => {
    const service = createConsoleSyncService(100);
    services.push(service);
    const full = responseFrom(
      readListsBody(service, directory, 'example-project', null),
    );
    writeJson(directory, 'example-project/stories/list.json', {
      items: [],
      stories: Object.fromEntries(
        Object.entries(storiesOf(full.tabs.stories.document)).map(
          ([key, value], index) =>
            index < 3 && isRecord(value)
              ? [key, { ...value, title: `Changed ${index}` }]
              : [key, value],
        ),
      ),
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    const delta = responseFrom(
      readListsBody(service, directory, 'example-project', full.revision),
    );
    expect(Buffer.byteLength(JSON.stringify(delta))).toBeLessThan(50_000);
    const applied = applyConsoleListsResponse('example-project', null, full);
    if (applied === 'resync') throw new Error('full response did not apply');
    const merged = applyConsoleListsResponse(
      'example-project',
      applied.stored,
      delta,
    );
    if (merged === 'resync') throw new Error('delta did not apply');
    const fullAfterMutation = responseFrom(
      readListsBody(service, directory, 'example-project', null),
    );
    const expected = applyConsoleListsResponse(
      'example-project',
      null,
      fullAfterMutation,
    );
    if (expected === 'resync')
      throw new Error('new full response did not apply');
    expect(buildConsoleTabPayload(merged.stored.tabs.stories)).toEqual(
      buildConsoleTabPayload(expected.stored.tabs.stories),
    );
  });

  it('does not repeat shared tab documents for a generatedAt-only change', () => {
    const service = createConsoleSyncService(100);
    services.push(service);
    const full = responseFrom(
      readListsBody(service, directory, 'example-project', null),
    );
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      writeJson(directory, `example-project/${tab}/list.json`, {
        items: [],
        generatedAt: '2026-01-01T00:00:00.000Z',
        shared: 'shared-value-'.repeat(1_000),
      });
    }
    const second = responseFrom(
      readListsBody(service, directory, 'example-project', full.revision),
    );
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      const filePath = path.join(directory, `example-project/${tab}/list.json`);
      const value = readJsonRecord(filePath);
      value.generatedAt = '2026-01-01T00:01:00.000Z';
      writeJson(directory, `example-project/${tab}/list.json`, value);
    }
    const delta = responseFrom(
      readListsBody(service, directory, 'example-project', second.revision),
    );
    expect(Buffer.byteLength(JSON.stringify(delta))).toBeLessThan(50_000);
  });

  it('continues a previous revision after a restart with persistent state', () => {
    const stateDirectory = path.join(directory, 'state');
    const createWithState = createConsoleSyncService;
    const firstService = createWithState(100, stateDirectory);
    services.push(firstService);
    const first = responseFrom(
      readListsBody(firstService, directory, 'example-project', null),
    );
    writeJson(directory, 'example-project/prs/list.json', {
      items: [
        { projectItemId: 'row-1', title: 'changed while stopped' },
        { projectItemId: 'row-2', title: 'two' },
        { projectItemId: 'row-3', title: 'three' },
      ],
      statusOptions: [{ name: 'Todo' }],
    });
    const restarted = createWithState(1, stateDirectory);
    services.push(restarted);
    const afterRestart = responseFrom(
      readListsBody(restarted, directory, 'example-project', first.revision),
    );
    expect(afterRestart.mode).toBe('delta');
    expect(afterRestart.revision).toBeGreaterThan(first.revision);
    expect(afterRestart.tabs.prs.upserts).toEqual([
      {
        id: 'row-1',
        row: { projectItemId: 'row-1', title: 'changed while stopped' },
      },
    ]);
  });

  it('returns a full body when persistent state is missing or corrupted', () => {
    const createWithState = createConsoleSyncService;
    const stateDirectory = path.join(directory, 'broken-state');
    fs.mkdirSync(stateDirectory, { recursive: true });
    fs.writeFileSync(path.join(stateDirectory, 'state.json'), '{broken');
    const service = createWithState(100, stateDirectory);
    services.push(service);
    const result = responseFrom(
      readListsBody(service, directory, 'example-project', 99),
    );
    expect(result.mode).toBe('full');
  });

  it('includes a changed project timer only in that project tabs and applies it', () => {
    createProject(directory, 'other-project');
    const service = createConsoleSyncService(100);
    services.push(service);
    const firstA = responseFrom(
      readListsBody(service, directory, 'example-project', null),
    );
    const firstB = responseFrom(
      readListsBody(service, directory, 'other-project', null),
    );
    writeJson(directory, 'example-project/timer.json', {
      startedAt: '2026-01-01T01:00:00.000Z',
      durationSeconds: 1800,
    });
    const deltaA = responseFrom(
      readListsBody(service, directory, 'example-project', firstA.revision),
    );
    const deltaB = responseFrom(
      readListsBody(service, directory, 'other-project', firstB.revision),
    );
    for (const tab of Object.values(deltaA.tabs)) {
      expect(tab.document).toMatchObject({
        timerEndsAt: '2026-01-01T01:30:00.000Z',
        timerTotalSeconds: 1800,
      });
    }
    expect(deltaB.tabs).toEqual({});
    const applied = applyConsoleListsResponse('example-project', null, firstA);
    if (applied === 'resync') throw new Error('full response did not apply');
    const merged = applyConsoleListsResponse(
      'example-project',
      applied.stored,
      deltaA,
    );
    if (merged === 'resync') throw new Error('timer delta did not apply');
    const fullAfter = responseFrom(
      readListsBody(service, directory, 'example-project', null),
    );
    const expected = applyConsoleListsResponse(
      'example-project',
      null,
      fullAfter,
    );
    if (expected === 'resync') throw new Error('full response did not apply');
    expect(merged.stored).toEqual(expected.stored);
  });
});
