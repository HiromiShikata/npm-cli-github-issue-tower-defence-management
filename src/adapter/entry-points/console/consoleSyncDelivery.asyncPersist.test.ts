import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { createConsoleSyncService } from './consoleSyncDelivery';

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs');
  return {
    ...actual,
    writeFileSync: jest.fn(actual.writeFileSync),
    promises: {
      ...actual.promises,
      writeFile: jest.fn(actual.promises.writeFile),
    },
  };
});

type SyncResponse = { revision: number };

const writeJson = (
  dataDirectory: string,
  relativePath: string,
  value: unknown,
): void => {
  const filePath = path.join(dataDirectory, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
  const future = new Date(Date.now() + 2_000);
  fs.utimesSync(filePath, future, future);
};

const createLists = (dataDirectory: string, projectCode: string): void => {
  writeJson(dataDirectory, `${projectCode}/prs/list.json`, {
    items: [{ projectItemId: 'row-1', title: 'before' }],
    statusOptions: [{ name: 'Todo' }],
  });
  writeJson(dataDirectory, `${projectCode}/stories/list.json`, {
    items: [],
    generatedAt: '2026-01-01T00:00:00.000Z',
  });
};

const createDetails = (dataDirectory: string, projectCode: string): void => {
  writeJson(dataDirectory, `${projectCode}/prs/detail/item.json`, {
    projectItemId: 'item',
    body: 'before',
  });
};

const readRevision = (statePath: string): number => {
  const state: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  if (
    typeof state !== 'object' ||
    state === null ||
    !('revision' in state) ||
    typeof state.revision !== 'number'
  ) {
    throw new Error('unexpected persisted state');
  }
  return state.revision;
};

const waitForRevision = async (
  statePath: string,
  expectedRevision: number,
): Promise<void> => {
  for (let iteration = 0; iteration < 200; iteration += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (
      fs.existsSync(statePath) &&
      readRevision(statePath) === expectedRevision
    ) {
      return;
    }
  }
  throw new Error(`persisted revision did not become ${expectedRevision}`);
};

const readResponse = (
  result: ReturnType<
    ReturnType<typeof createConsoleSyncService>['readDetails']
  >,
): SyncResponse => {
  if (
    result.kind !== 'ok' ||
    typeof result.body !== 'object' ||
    result.body === null
  ) {
    throw new Error('unexpected sync response');
  }
  if (
    !('revision' in result.body) ||
    typeof result.body.revision !== 'number'
  ) {
    throw new Error('unexpected sync response');
  }
  return { revision: result.body.revision };
};

describe('console sync delivery asynchronous persistence', () => {
  const projectCode = 'example-project';
  let dataDirectory: string;
  let stateDirectory: string;

  beforeEach(() => {
    dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-sync-async-'),
    );
    stateDirectory = path.join(dataDirectory, 'state');
  });

  afterEach(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

  it.each([
    ['readDetails', () => createDetails(dataDirectory, projectCode)],
    ['readLists', () => createLists(dataDirectory, projectCode)],
  ])('does not synchronously write during %s', (_name, createSources) => {
    createSources();
    const service = createConsoleSyncService(100, stateDirectory);
    const writeFileSyncSpy = jest.spyOn(fs, 'writeFileSync');
    writeFileSyncSpy.mockClear();

    if (_name === 'readDetails') {
      service.readDetails(dataDirectory, projectCode, null, 0, 100);
    } else {
      service.readLists(dataDirectory, projectCode, null);
    }

    expect(writeFileSyncSpy).not.toHaveBeenCalled();
    writeFileSyncSpy.mockRestore();
  });

  it('eventually persists the revision returned by a changed read', async () => {
    createDetails(dataDirectory, projectCode);
    const service = createConsoleSyncService(100, stateDirectory);

    const response = readResponse(
      service.readDetails(dataDirectory, projectCode, null, 0, 100),
    );

    await waitForRevision(
      path.join(stateDirectory, 'state.json'),
      response.revision,
    );
    expect(readRevision(path.join(stateDirectory, 'state.json'))).toBe(
      response.revision,
    );
  });

  it('persists the last revision from a burst of five changed reads', async () => {
    createLists(dataDirectory, projectCode);
    const service = createConsoleSyncService(100, stateDirectory);
    service.readLists(dataDirectory, projectCode, null);
    await waitForRevision(path.join(stateDirectory, 'state.json'), 101);

    const writeFileSpy = jest.spyOn(fs.promises, 'writeFile');
    writeFileSpy.mockClear();
    const revisions: number[] = [];
    for (let changeIndex = 0; changeIndex < 5; changeIndex += 1) {
      writeJson(dataDirectory, `${projectCode}/prs/list.json`, {
        items: [{ projectItemId: 'row-1', title: `change-${changeIndex}` }],
        statusOptions: [{ name: 'Todo' }],
      });
      const response = service.readLists(dataDirectory, projectCode, null);
      if (
        response.kind !== 'ok' ||
        typeof response.body !== 'object' ||
        response.body === null
      ) {
        throw new Error('unexpected list sync response');
      }
      if (
        !('revision' in response.body) ||
        typeof response.body.revision !== 'number'
      ) {
        throw new Error('unexpected list sync response');
      }
      revisions.push(response.body.revision);
    }

    const lastRevision = revisions[revisions.length - 1];
    if (lastRevision === undefined) throw new Error('missing last revision');
    await waitForRevision(
      path.join(stateDirectory, 'state.json'),
      lastRevision,
    );

    expect(writeFileSpy).toHaveBeenCalled();
    expect(writeFileSpy.mock.calls.length).toBeLessThanOrEqual(5);
    expect(readRevision(path.join(stateDirectory, 'state.json'))).toBe(
      lastRevision,
    );
    writeFileSpy.mockRestore();
  });

  it('does not schedule a write for an unchanged read', async () => {
    createDetails(dataDirectory, projectCode);
    const service = createConsoleSyncService(100, stateDirectory);
    service.readDetails(dataDirectory, projectCode, null, 0, 100);
    await waitForRevision(path.join(stateDirectory, 'state.json'), 101);

    const writeFileSpy = jest.spyOn(fs.promises, 'writeFile');
    writeFileSpy.mockClear();
    service.readDetails(dataDirectory, projectCode, 101, 0, 100);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(writeFileSpy).not.toHaveBeenCalled();
    writeFileSpy.mockRestore();
  });
});
