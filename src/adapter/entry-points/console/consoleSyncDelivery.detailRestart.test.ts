import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { createConsoleSyncService } from './consoleSyncDelivery';

type DetailResponse = {
  revision: number;
  mode: 'delta' | 'full' | 'reset';
  details: Array<{ projectItemId: string }>;
  removedDetails: string[];
  nextOffset: number | null;
};

const writeDetail = (
  dataDirectory: string,
  projectCode: string,
  projectItemId: string,
  body: string,
): void => {
  const filePath = path.join(
    dataDirectory,
    projectCode,
    'prs',
    'detail',
    `${projectItemId}.json`,
  );
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ projectItemId, body }));
  const future = new Date(Date.now() + 2_000);
  fs.utimesSync(filePath, future, future);
};

const createDetails = (dataDirectory: string, projectCode: string): void => {
  writeDetail(dataDirectory, projectCode, 'unchanged-item', 'unchanged');
  writeDetail(dataDirectory, projectCode, 'changed-item', 'before');
  writeDetail(dataDirectory, projectCode, 'removed-item', 'to be removed');
};

const isDetailResponse = (value: unknown): value is DetailResponse =>
  typeof value === 'object' &&
  value !== null &&
  'revision' in value &&
  typeof value.revision === 'number' &&
  'mode' in value &&
  (value.mode === 'delta' || value.mode === 'full' || value.mode === 'reset') &&
  'details' in value &&
  Array.isArray(value.details) &&
  'removedDetails' in value &&
  Array.isArray(value.removedDetails) &&
  'nextOffset' in value &&
  (value.nextOffset === null || typeof value.nextOffset === 'number');

const readDetailsBody = (
  service: ReturnType<typeof createConsoleSyncService>,
  dataDirectory: string,
  projectCode: string,
  since: number | null,
): DetailResponse => {
  const result = service.readDetails(dataDirectory, projectCode, since, 0, 100);
  if (result.kind !== 'ok') throw new Error(result.message);
  if (!isDetailResponse(result.body))
    throw new Error('unexpected detail response');
  return result.body;
};

describe('console detail sync delivery across restart', () => {
  let dataDirectory: string;
  const projectCode = 'example-project';

  beforeEach(() => {
    dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-sync-detail-'),
    );
    createDetails(dataDirectory, projectCode);
  });

  afterEach(async () => {
    const stateDirectory = path.join(dataDirectory, 'state');
    for (let attempt = 0; attempt < 500; attempt += 1) {
      let hasTemporaryFile = false;
      let stateIsReadable = true;
      try {
        hasTemporaryFile = fs
          .readdirSync(stateDirectory)
          .some((entry) => entry.endsWith('.tmp'));
        const statePath = path.join(stateDirectory, 'state.json');
        if (fs.existsSync(statePath))
          JSON.parse(fs.readFileSync(statePath, 'utf8'));
      } catch {
        stateIsReadable = false;
      }
      if (!hasTemporaryFile && stateIsReadable) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    fs.rmSync(dataDirectory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });

  it('returns only a changed detail after a restart', () => {
    const stateDirectory = path.join(dataDirectory, 'state');
    const firstService = createConsoleSyncService(100, stateDirectory);
    const first = readDetailsBody(
      firstService,
      dataDirectory,
      projectCode,
      null,
    );

    writeDetail(dataDirectory, projectCode, 'changed-item', 'after');

    const restartedService = createConsoleSyncService(1, stateDirectory);
    const delta = readDetailsBody(
      restartedService,
      dataDirectory,
      projectCode,
      first.revision,
    );

    expect(delta.mode).toBe('delta');
    expect(delta.details.map(({ projectItemId }) => projectItemId)).toEqual([
      'changed-item',
    ]);
    expect(
      delta.details.map(({ projectItemId }) => projectItemId),
    ).not.toContain('unchanged-item');
  });

  it('returns an empty delta after a restart without a source change', () => {
    const stateDirectory = path.join(dataDirectory, 'state');
    const firstService = createConsoleSyncService(100, stateDirectory);
    const first = readDetailsBody(
      firstService,
      dataDirectory,
      projectCode,
      null,
    );

    const restartedService = createConsoleSyncService(1, stateDirectory);
    const delta = readDetailsBody(
      restartedService,
      dataDirectory,
      projectCode,
      first.revision,
    );

    expect(delta.mode).toBe('delta');
    expect(delta.details).toEqual([]);
    expect(delta.revision).toBe(first.revision);
  });

  it('reports a removed detail after a restart', () => {
    const stateDirectory = path.join(dataDirectory, 'state');
    const firstService = createConsoleSyncService(100, stateDirectory);
    const first = readDetailsBody(
      firstService,
      dataDirectory,
      projectCode,
      null,
    );

    fs.rmSync(
      path.join(
        dataDirectory,
        projectCode,
        'prs',
        'detail',
        'removed-item.json',
      ),
    );

    const restartedService = createConsoleSyncService(1, stateDirectory);
    const delta = readDetailsBody(
      restartedService,
      dataDirectory,
      projectCode,
      first.revision,
    );

    expect(delta.mode).toBe('delta');
    expect(delta.removedDetails).toEqual(['removed-item']);
  });

  it.each([
    ['invalid JSON', '{broken'],
    [
      'valid JSON with the wrong shape',
      JSON.stringify({ revision: 100, projects: [] }),
    ],
  ])(
    'resets after a restart when persisted state contains %s',
    (_description, corruptedState) => {
      const stateDirectory = path.join(dataDirectory, 'state');
      const firstService = createConsoleSyncService(100, stateDirectory);
      const first = readDetailsBody(
        firstService,
        dataDirectory,
        projectCode,
        null,
      );
      fs.mkdirSync(stateDirectory, { recursive: true });
      fs.writeFileSync(path.join(stateDirectory, 'state.json'), corruptedState);

      const restartedService = createConsoleSyncService(100, stateDirectory);
      const reset = readDetailsBody(
        restartedService,
        dataDirectory,
        projectCode,
        first.revision,
      );

      expect(reset.mode).toBe('reset');
      expect(reset.details).toEqual([]);

      const full = readDetailsBody(
        restartedService,
        dataDirectory,
        projectCode,
        null,
      );
      expect(full.mode).toBe('full');
      expect(full.details.map(({ projectItemId }) => projectItemId)).toEqual([
        'changed-item',
        'removed-item',
        'unchanged-item',
      ]);
    },
  );

  it('returns all details when the state directory does not exist', () => {
    const stateDirectory = path.join(dataDirectory, 'not-created-yet');
    const service = createConsoleSyncService(100, stateDirectory);

    const full = readDetailsBody(service, dataDirectory, projectCode, null);

    expect(full.mode).toBe('full');
    expect(full.details.map(({ projectItemId }) => projectItemId)).toEqual([
      'changed-item',
      'removed-item',
      'unchanged-item',
    ]);
  });
});
