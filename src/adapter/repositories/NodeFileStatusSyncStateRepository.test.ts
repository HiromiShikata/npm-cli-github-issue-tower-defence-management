import * as fsPromises from 'node:fs/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StatusTransitionSyncState } from '../../domain/usecases/adapter-interfaces/StatusTransitionSyncStateRepository';
import { NodeFileStatusSyncStateRepository } from './NodeFileStatusSyncStateRepository';

const urlOne = 'https://github.com/example-owner/example-repo/issues/1';
const urlTwo = 'https://github.com/example-owner/example-repo/issues/2';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'status-sync-state-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const roundTripCases: { name: string; state: StatusTransitionSyncState }[] = [
  {
    name: 'an empty state',
    state: {
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    },
  },
  {
    name: 'pending urls without any stored status',
    state: {
      pendingIssueUrls: [urlOne, urlTwo],
      statusByIssueUrl: {},
    },
  },
  {
    name: 'stored statuses without any pending url',
    state: {
      pendingIssueUrls: [],
      statusByIssueUrl: {
        [urlOne]: { status: 'Preparation', statusEnteredAt: null },
      },
    },
  },
  {
    name: 'pending urls and stored statuses with and without statusEnteredAt',
    state: {
      pendingIssueUrls: [urlTwo],
      statusByIssueUrl: {
        [urlOne]: {
          status: 'Awaiting Owner',
          statusEnteredAt: '2026-01-05T01:00:00.000Z',
        },
        [urlTwo]: { status: 'Done', statusEnteredAt: null },
      },
    },
  },
];

describe('NodeFileStatusSyncStateRepository', () => {
  test('read returns no pending issues and no stored statuses when the state file does not exist', async () => {
    const repository = new NodeFileStatusSyncStateRepository(
      path.join(directory, 'missing', 'sync-state.json'),
    );

    expect(await repository.read()).toEqual({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    });
  });

  test('read returns the state written by write for every case', async () => {
    const results: { name: string; read: StatusTransitionSyncState }[] = [];
    for (const testCase of roundTripCases) {
      const repository = new NodeFileStatusSyncStateRepository(
        path.join(directory, 'sync-state.json'),
      );
      await repository.write(testCase.state);
      results.push({
        name: testCase.name,
        read: await repository.read(),
      });
    }

    expect(results).toEqual(
      roundTripCases.map((testCase) => ({
        name: testCase.name,
        read: testCase.state,
      })),
    );
  });

  test('write stores pendingIssueUrls and statusByIssueUrl as JSON and creates missing parent directories', async () => {
    const filePath = path.join(directory, 'nested', 'sync-state.json');
    const repository = new NodeFileStatusSyncStateRepository(filePath);
    const state: StatusTransitionSyncState = {
      pendingIssueUrls: [urlTwo],
      statusByIssueUrl: {
        [urlOne]: { status: 'Preparation', statusEnteredAt: null },
      },
    };

    await repository.write(state);

    const content = await readFile(filePath, 'utf8');
    expect(JSON.parse(content)).toEqual(state);
  });

  test('a later write replaces both the pending list and the stored statuses', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    const repository = new NodeFileStatusSyncStateRepository(filePath);

    await repository.write({
      pendingIssueUrls: [urlOne],
      statusByIssueUrl: {
        [urlOne]: { status: 'Preparation', statusEnteredAt: null },
      },
    });
    await repository.write({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    });

    expect(await repository.read()).toEqual({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    });
  });

  test('keeps the previous state readable when a write fails after truncating the file', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    const previousState: StatusTransitionSyncState = {
      pendingIssueUrls: [urlOne],
      statusByIssueUrl: {
        [urlOne]: { status: 'Preparation', statusEnteredAt: null },
      },
    };
    const repository = new NodeFileStatusSyncStateRepository(filePath);
    await repository.write(previousState);
    const actualWriteFile = fsPromises.writeFile;
    const writeFileSpy = jest
      .spyOn(fsPromises, 'writeFile')
      .mockImplementation(async (file, data, options) => {
        await actualWriteFile(
          file,
          (typeof data === 'string'
            ? data
            : Buffer.from(data as Uint8Array)
          ).slice(0, 5),
          options,
        );
        throw new Error('write interrupted');
      });

    try {
      await expect(
        repository.write({ pendingIssueUrls: [urlTwo], statusByIssueUrl: {} }),
      ).rejects.toThrow('write interrupted');
      expect(await repository.read()).toEqual(previousState);
      expect(await readFile(filePath, 'utf8')).toBe(
        `${JSON.stringify(previousState, null, 2)}\n`,
      );
    } finally {
      writeFileSpy.mockRestore();
    }
  });

  test('read of a file that holds an empty pending list and no statuses returns both empty', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    await writeFile(
      filePath,
      JSON.stringify({ pendingIssueUrls: [], statusByIssueUrl: {} }),
      'utf8',
    );

    expect(
      await new NodeFileStatusSyncStateRepository(filePath).read(),
    ).toEqual({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
    });
  });

  test('read of a file written before the remaining count existed keeps its pending urls and statuses', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    await writeFile(
      filePath,
      JSON.stringify({
        pendingIssueUrls: [urlTwo],
        statusByIssueUrl: {
          [urlOne]: {
            status: 'Awaiting Owner',
            statusEnteredAt: '2026-01-05T01:00:00.000Z',
          },
        },
      }),
      'utf8',
    );

    expect(
      await new NodeFileStatusSyncStateRepository(filePath).read(),
    ).toEqual({
      pendingIssueUrls: [urlTwo],
      statusByIssueUrl: {
        [urlOne]: {
          status: 'Awaiting Owner',
          statusEnteredAt: '2026-01-05T01:00:00.000Z',
        },
      },
    });
  });

  test('read ignores the legacy remaining count key', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    await writeFile(
      filePath,
      JSON.stringify({
        pendingIssueUrls: [urlTwo],
        statusByIssueUrl: {},
        lastGraphqlRemainingCount: 499,
      }),
      'utf8',
    );

    expect(
      await new NodeFileStatusSyncStateRepository(filePath).read(),
    ).toEqual({
      pendingIssueUrls: [urlTwo],
      statusByIssueUrl: {},
    });
  });
});
