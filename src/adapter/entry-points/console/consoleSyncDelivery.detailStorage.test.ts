import fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  createConsoleSyncService,
  type ConsoleSyncResult,
} from './consoleSyncDelivery';

type DetailBody = {
  revision: number;
  mode: 'delta' | 'full' | 'reset';
  details: Array<{
    projectItemId: string;
    revision: number;
    detail: Record<string, unknown>;
  }>;
  removedDetails: string[];
  nextOffset: number | null;
};

const isDetailBody = (value: unknown): value is DetailBody =>
  typeof value === 'object' &&
  value !== null &&
  'revision' in value &&
  typeof value.revision === 'number' &&
  'details' in value &&
  Array.isArray(value.details) &&
  'removedDetails' in value &&
  Array.isArray(value.removedDetails);

const okBody = (result: ConsoleSyncResult): DetailBody => {
  if (result.kind !== 'ok') throw new Error(result.message);
  if (!isDetailBody(result.body)) {
    throw new Error('Unexpected detail response body');
  }
  return result.body;
};

const detailPath = (
  dataDirectory: string,
  pjcode: string,
  projectItemId: string,
): string =>
  path.join(dataDirectory, pjcode, 'prs', 'detail', `${projectItemId}.json`);

const writeDetail = (
  dataDirectory: string,
  pjcode: string,
  projectItemId: string,
  body: string,
): void => {
  const filePath = detailPath(dataDirectory, pjcode, projectItemId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ projectItemId, body }));
};

const readCountingDetailFiles = async <T>(
  run: () => Promise<T>,
): Promise<{ value: T; reads: number }> => {
  const spy = jest.spyOn(fs.promises, 'readFile');
  try {
    const value = await run();
    const reads = spy.mock.calls.filter(([file]) => {
      const target =
        typeof file === 'string'
          ? file
          : file instanceof URL
            ? file.pathname
            : '';
      return target.includes(`${path.sep}detail${path.sep}`);
    }).length;
    return { value, reads };
  } finally {
    spy.mockRestore();
  }
};

describe('console detail sync storage', () => {
  let dataDirectory: string;
  let stateDirectory: string;
  const pjcode = 'acme';
  const items = ['item-a', 'item-b', 'item-c'];

  beforeEach(() => {
    dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'detail-storage-'));
    stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'detail-state-'));
    for (const id of items)
      writeDetail(dataDirectory, pjcode, id, `body ${id}`);
  });

  afterEach(() => {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
    fs.rmSync(stateDirectory, { recursive: true, force: true });
  });

  it.each([
    [0, 0],
    [1, 1],
    [2, 2],
  ])(
    'reads only the changed detail files on a later request (%i changed, %i reads)',
    async (changedCount, expectedReads) => {
      const service = createConsoleSyncService(1, stateDirectory);
      const first = okBody(
        await service.readDetails(dataDirectory, pjcode, null, 0, 100),
      );
      items
        .slice(0, changedCount)
        .forEach((id) =>
          writeDetail(
            dataDirectory,
            pjcode,
            id,
            `changed ${id} with a longer body`,
          ),
        );

      const { value: second, reads } = await readCountingDetailFiles(async () =>
        okBody(
          await service.readDetails(
            dataDirectory,
            pjcode,
            first.revision,
            0,
            100,
          ),
        ),
      );

      expect(reads).toBe(expectedReads);
      expect(second.details.map((d) => d.projectItemId).sort()).toEqual(
        items.slice(0, changedCount).sort(),
      );
    },
  );

  it('does not read any detail file on an unchanged second request', async () => {
    const service = createConsoleSyncService(1, stateDirectory);
    const first = okBody(
      await service.readDetails(dataDirectory, pjcode, null, 0, 100),
    );

    const { reads } = await readCountingDetailFiles(async () =>
      okBody(
        await service.readDetails(
          dataDirectory,
          pjcode,
          first.revision,
          0,
          100,
        ),
      ),
    );

    expect(reads).toBe(0);
  });

  it('keeps no detail body in the persisted state', async () => {
    const marker = 'MARKER-BODY-DO-NOT-PERSIST';
    writeDetail(dataDirectory, pjcode, 'item-marked', marker);
    const service = createConsoleSyncService(1, stateDirectory);
    await service.readDetails(dataDirectory, pjcode, null, 0, 100);

    await service.flush();

    const persisted = fs.readFileSync(
      path.join(stateDirectory, 'state.json'),
      'utf8',
    );
    expect(persisted).not.toContain(marker);
  });

  it('continues revisions after a restart and does not resend or reread unchanged details', async () => {
    const service = createConsoleSyncService(1, stateDirectory);
    const first = okBody(
      await service.readDetails(dataDirectory, pjcode, null, 0, 100),
    );
    await service.flush();

    const restarted = createConsoleSyncService(1, stateDirectory);
    const { value: afterRestart, reads } = await readCountingDetailFiles(
      async () =>
        okBody(
          await restarted.readDetails(
            dataDirectory,
            pjcode,
            first.revision,
            0,
            100,
          ),
        ),
    );

    expect(reads).toBe(0);
    expect(afterRestart.details).toEqual([]);
    expect(afterRestart.revision).toBe(first.revision);

    writeDetail(
      dataDirectory,
      pjcode,
      'item-b',
      'changed after restart, longer',
    );
    const changed = okBody(
      await restarted.readDetails(
        dataDirectory,
        pjcode,
        first.revision,
        0,
        100,
      ),
    );
    expect(changed.revision).toBeGreaterThan(first.revision);
    expect(changed.details.map((d) => d.projectItemId)).toEqual(['item-b']);
  });

  it('reads a state written with bodies, keeps its revisions, and rewrites it without bodies', async () => {
    const body = (id: string) =>
      JSON.stringify({ projectItemId: id, body: `body ${id}` });
    const legacyKey = `${dataDirectory}\u0000${pjcode}`;
    fs.writeFileSync(
      path.join(stateDirectory, 'state.json'),
      JSON.stringify({
        revision: 5,
        projects: {
          [legacyKey]: {
            details: {
              revision: 5,
              baseRevision: 5,
              details: items.map((id) => [id, { revision: 5, json: body(id) }]),
              history: [],
            },
          },
        },
      }),
    );
    const service = createConsoleSyncService(1, stateDirectory);

    const first = okBody(
      await service.readDetails(dataDirectory, pjcode, null, 0, 100),
    );
    expect(first.revision).toBe(5);
    expect(first.details.map((d) => d.revision)).toEqual([5, 5, 5]);
    expect(first.details[0]?.detail).toEqual({
      projectItemId: 'item-a',
      body: 'body item-a',
    });

    writeDetail(
      dataDirectory,
      pjcode,
      'item-c',
      'changed after migration, longer',
    );
    const changed = okBody(
      await service.readDetails(dataDirectory, pjcode, 5, 0, 100),
    );
    expect(changed.revision).toBe(6);
    expect(changed.details.map((d) => d.projectItemId)).toEqual(['item-c']);

    await service.flush();
    const persisted = fs.readFileSync(
      path.join(stateDirectory, 'state.json'),
      'utf8',
    );
    expect(persisted).not.toContain('body item-a');
  });
});
