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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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

const waitForPersistedState = async (
  statePath: string,
  expectedRevision?: number,
): Promise<void> => {
  for (let iteration = 0; iteration < 500; iteration += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    if (fs.existsSync(statePath)) {
      if (expectedRevision === undefined) return;
      try {
        if (readRevision(statePath) === expectedRevision) return;
      } catch {
        continue;
      }
    }
  }
  if (expectedRevision === undefined) {
    throw new Error('persisted state did not become available');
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

const flushService = async (
  service: ReturnType<typeof createConsoleSyncService>,
): Promise<void> => {
  const flush = (
    service as ReturnType<typeof createConsoleSyncService> & {
      flush?: () => Promise<void>;
    }
  ).flush;
  if (flush !== undefined) await flush.call(service);
};

describe('console sync delivery asynchronous persistence', () => {
  const projectCode = 'example-project';
  const createTestDirectories = (): {
    dataDirectory: string;
    stateDirectory: string;
  } => {
    const dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-sync-async-'),
    );
    return {
      dataDirectory,
      stateDirectory: path.join(dataDirectory, 'state'),
    };
  };

  it.each([
    ['readDetails', 'details'],
    ['readLists', 'lists'],
  ])('does not synchronously write during %s', async (_name, sourceKind) => {
    const { dataDirectory, stateDirectory } = createTestDirectories();
    const createSources =
      sourceKind === 'details'
        ? () => createDetails(dataDirectory, projectCode)
        : () => createLists(dataDirectory, projectCode);
    createSources();
    const service = createConsoleSyncService(100, stateDirectory);
    const writeFileSyncSpy = jest.spyOn(fs, 'writeFileSync');
    writeFileSyncSpy.mockClear();

    if (_name === 'readDetails') {
      service.readDetails(dataDirectory, projectCode, null, 0, 100);
    } else {
      service.readLists(dataDirectory, projectCode, null);
    }

    await waitForPersistedState(path.join(stateDirectory, 'state.json'));

    expect(writeFileSyncSpy).not.toHaveBeenCalled();
    await flushService(service);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it('eventually persists the revision returned by a changed read', async () => {
    const { dataDirectory, stateDirectory } = createTestDirectories();
    createDetails(dataDirectory, projectCode);
    const service = createConsoleSyncService(100, stateDirectory);

    const response = readResponse(
      service.readDetails(dataDirectory, projectCode, null, 0, 100),
    );

    await waitForPersistedState(
      path.join(stateDirectory, 'state.json'),
      response.revision,
    );
    expect(readRevision(path.join(stateDirectory, 'state.json'))).toBe(
      response.revision,
    );
    await flushService(service);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it.each([
    ['readLists', 'lists'],
    ['readDetails', 'details'],
  ])(
    'flush resolves after %s persists the latest revision',
    async (_name, sourceKind) => {
      const { dataDirectory, stateDirectory } = createTestDirectories();
      if (sourceKind === 'lists') {
        createLists(dataDirectory, projectCode);
      } else {
        createDetails(dataDirectory, projectCode);
      }
      const service = createConsoleSyncService(100, stateDirectory);

      if (sourceKind === 'lists') {
        service.readLists(dataDirectory, projectCode, null);
        writeJson(dataDirectory, `${projectCode}/prs/list.json`, {
          items: [{ projectItemId: 'row-1', title: 'after' }],
          statusOptions: [{ name: 'Todo' }],
        });
        service.readLists(dataDirectory, projectCode, 101);
      } else {
        service.readDetails(dataDirectory, projectCode, null, 0, 100);
        writeJson(dataDirectory, `${projectCode}/prs/detail/item.json`, {
          projectItemId: 'item',
          body: 'after',
        });
        service.readDetails(dataDirectory, projectCode, 101, 0, 100);
      }

      await (
        service as ReturnType<typeof createConsoleSyncService> & {
          flush: () => Promise<void>;
        }
      ).flush();
      expect(fs.existsSync(path.join(stateDirectory, 'state.json'))).toBe(true);
      expect(readRevision(path.join(stateDirectory, 'state.json'))).toBe(102);
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    },
  );

  it('persists the last revision from a burst of five changed reads', async () => {
    const { dataDirectory, stateDirectory } = createTestDirectories();
    createLists(dataDirectory, projectCode);
    const service = createConsoleSyncService(100, stateDirectory);
    service.readLists(dataDirectory, projectCode, null);
    await waitForPersistedState(path.join(stateDirectory, 'state.json'), 101);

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
    await waitForPersistedState(
      path.join(stateDirectory, 'state.json'),
      lastRevision,
    );

    expect(writeFileSpy).toHaveBeenCalled();
    expect(writeFileSpy.mock.calls.length).toBeLessThanOrEqual(5);
    expect(readRevision(path.join(stateDirectory, 'state.json'))).toBe(
      lastRevision,
    );
    await flushService(service);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it('does not schedule a write for an unchanged read', async () => {
    const { dataDirectory, stateDirectory } = createTestDirectories();
    createDetails(dataDirectory, projectCode);
    const service = createConsoleSyncService(100, stateDirectory);
    const response = readResponse(
      service.readDetails(dataDirectory, projectCode, null, 0, 100),
    );
    await waitForPersistedState(
      path.join(stateDirectory, 'state.json'),
      response.revision,
    );

    const writeFileSpy = jest.spyOn(fs.promises, 'writeFile');
    writeFileSpy.mockClear();
    service.readDetails(dataDirectory, projectCode, 101, 0, 100);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(writeFileSpy).not.toHaveBeenCalled();
    await flushService(service);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it('does not re-serialize an unchanged project during a later project change', async () => {
    const { dataDirectory, stateDirectory } = createTestDirectories();
    createDetails(dataDirectory, 'project-a');
    createDetails(dataDirectory, 'project-b');
    const service = createConsoleSyncService(100, stateDirectory);
    service.readDetails(dataDirectory, 'project-a', null, 0, 100);
    service.readDetails(dataDirectory, 'project-b', null, 0, 100);
    await waitForPersistedState(path.join(stateDirectory, 'state.json'));

    const stringifySpy = jest.spyOn(JSON, 'stringify');
    writeJson(dataDirectory, 'project-a/prs/detail/item.json', {
      projectItemId: 'item',
      body: 'after',
    });
    service.readDetails(dataDirectory, 'project-a', null, 0, 100);

    expect(
      stringifySpy.mock.calls.some(([value]) => {
        if (!isRecord(value) || !isRecord(value.projects)) {
          return false;
        }
        return 'project-b' in value.projects;
      }),
    ).toBe(false);
    stringifySpy.mockRestore();
    await flushService(service);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });
});
