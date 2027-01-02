import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  createConsoleSyncService,
  type ConsoleSyncResult,
} from './consoleSyncDelivery';

type ListResponse = {
  revision: number;
  mode: 'full' | 'delta';
  tabs: Record<string, { upserts: Array<{ id: string; row: unknown }> }>;
  removedTabs: string[];
};

type DetailResponse = {
  revision: number;
  mode: 'full' | 'delta' | 'reset';
  details: Array<{
    projectItemId: string;
    revision: number;
    detail: Record<string, unknown>;
  }>;
  removedDetails: string[];
  nextOffset: number | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isListResponse = (value: unknown): value is ListResponse => {
  if (
    !isRecord(value) ||
    typeof value.revision !== 'number' ||
    (value.mode !== 'full' && value.mode !== 'delta') ||
    !isRecord(value.tabs) ||
    !Array.isArray(value.removedTabs)
  )
    return false;
  return true;
};

const parseListResponse = (value: unknown): ListResponse => {
  if (!isListResponse(value)) throw new Error('unexpected list response');
  return value;
};

const isDetailResponse = (value: unknown): value is DetailResponse => {
  if (
    !isRecord(value) ||
    typeof value.revision !== 'number' ||
    (value.mode !== 'full' &&
      value.mode !== 'delta' &&
      value.mode !== 'reset') ||
    !Array.isArray(value.details) ||
    !Array.isArray(value.removedDetails) ||
    (value.nextOffset !== null && typeof value.nextOffset !== 'number')
  )
    return false;
  return true;
};

const parseDetailResponse = (value: unknown): DetailResponse => {
  if (!isDetailResponse(value)) throw new Error('unexpected detail response');
  return value;
};

const responseBody = (result: ConsoleSyncResult): unknown => {
  if (result.kind !== 'ok') throw new Error(result.message);
  return result.body;
};

const writeJson = (filePath: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
};

const createProject = (directory: string): string => {
  const listPath = path.join(directory, 'example-project/prs/list.json');
  writeJson(listPath, {
    items: [{ projectItemId: 'row-1', title: 'v000' }],
    statusOptions: [{ name: 'Todo' }],
  });
  const timestamp = new Date();
  fs.utimesSync(listPath, timestamp, timestamp);
  return listPath;
};

const rewriteWithTimestamp = (
  filePath: string,
  value: unknown,
  mtime: Date,
  expectedMtimeMs: number,
  expectedSize: number,
): void => {
  const json = JSON.stringify(value);
  expect(Buffer.byteLength(json)).toBe(expectedSize);
  fs.writeFileSync(filePath, json);
  fs.utimesSync(filePath, mtime, mtime);
  const stat = fs.statSync(filePath);
  expect(stat.size).toBe(expectedSize);
  expect(stat.mtimeMs).toBe(expectedMtimeMs);
};

describe('console sync delivery racy source rewrites', () => {
  let directory: string;
  let services: Array<ReturnType<typeof createConsoleSyncService>> = [];

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-racy-'));
  });

  afterEach(async () => {
    for (const service of services) await service.flush();
    fs.rmSync(directory, { recursive: true, force: true });
    services = [];
  });

  it('delivers a same-size same-timestamp list rewrite as a changed row', () => {
    const listPath = createProject(directory);
    const originalStat = fs.statSync(listPath);
    const service = createConsoleSyncService(100);
    services.push(service);
    const first = parseListResponse(
      responseBody(service.readLists(directory, 'example-project', null)),
    );

    rewriteWithTimestamp(
      listPath,
      {
        items: [{ projectItemId: 'row-1', title: 'v001' }],
        statusOptions: [{ name: 'Todo' }],
      },
      originalStat.mtime,
      originalStat.mtimeMs,
      originalStat.size,
    );

    const delta = parseListResponse(
      responseBody(
        service.readLists(directory, 'example-project', first.revision),
      ),
    );
    expect(delta.mode).toBe('delta');
    expect(delta.revision).toBeGreaterThan(first.revision);
    expect(delta.tabs.prs.upserts).toEqual([
      { id: 'row-1', row: { projectItemId: 'row-1', title: 'v001' } },
    ]);
  });

  it('increments the revision for 250 same-size same-timestamp list rewrites', () => {
    const listPath = createProject(directory);
    const originalStat = fs.statSync(listPath);
    const service = createConsoleSyncService(100);
    services.push(service);
    let previous = parseListResponse(
      responseBody(service.readLists(directory, 'example-project', null)),
    );

    for (let index = 1; index <= 250; index += 1) {
      const title = `v${String(index).padStart(3, '0')}`;
      rewriteWithTimestamp(
        listPath,
        {
          items: [{ projectItemId: 'row-1', title }],
          statusOptions: [{ name: 'Todo' }],
        },
        originalStat.mtime,
        originalStat.mtimeMs,
        originalStat.size,
      );
      const delta = parseListResponse(
        responseBody(
          service.readLists(directory, 'example-project', previous.revision),
        ),
      );
      expect(delta.mode).toBe('delta');
      expect(delta.revision).toBeGreaterThan(previous.revision);
      expect(delta.tabs.prs.upserts).toEqual([
        { id: 'row-1', row: { projectItemId: 'row-1', title } },
      ]);
      previous = delta;
    }
  });

  it('does not issue a revision for an unchanged list file', () => {
    createProject(directory);
    const service = createConsoleSyncService(100);
    services.push(service);
    const first = parseListResponse(
      responseBody(service.readLists(directory, 'example-project', null)),
    );
    const unchanged = parseListResponse(
      responseBody(
        service.readLists(directory, 'example-project', first.revision),
      ),
    );
    expect(unchanged).toEqual({
      revision: first.revision,
      mode: 'delta',
      tabs: {},
      removedTabs: [],
    });
  });

  it('delivers a same-size same-timestamp detail rewrite as changed detail', async () => {
    createProject(directory);
    const detailPath = path.join(
      directory,
      'example-project/prs/detail/row-1.json',
    );
    writeJson(detailPath, {
      projectItemId: 'row-1',
      body: 'v000',
    });
    const timestamp = new Date();
    fs.utimesSync(detailPath, timestamp, timestamp);
    const originalStat = fs.statSync(detailPath);
    const service = createConsoleSyncService(100);
    services.push(service);
    service.readLists(directory, 'example-project', null);
    const first = parseDetailResponse(
      responseBody(
        await service.readDetails(directory, 'example-project', null, 0, 10),
      ),
    );

    rewriteWithTimestamp(
      detailPath,
      { projectItemId: 'row-1', body: 'v001' },
      originalStat.mtime,
      originalStat.mtimeMs,
      originalStat.size,
    );

    const delta = parseDetailResponse(
      responseBody(
        await service.readDetails(
          directory,
          'example-project',
          first.revision,
          0,
          10,
        ),
      ),
    );
    expect(delta.mode).toBe('delta');
    expect(delta.revision).toBeGreaterThan(first.revision);
    expect(delta.details).toEqual([
      {
        projectItemId: 'row-1',
        revision: delta.revision,
        detail: { projectItemId: 'row-1', body: 'v001' },
      },
    ]);
  });
});
