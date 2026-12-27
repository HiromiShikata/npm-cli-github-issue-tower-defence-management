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
      lastGraphqlRemainingCount: null,
    },
  },
  {
    name: 'pending urls without any stored status',
    state: {
      pendingIssueUrls: [urlOne, urlTwo],
      statusByIssueUrl: {},
      lastGraphqlRemainingCount: null,
    },
  },
  {
    name: 'stored statuses without any pending url',
    state: {
      pendingIssueUrls: [],
      statusByIssueUrl: {
        [urlOne]: { status: 'Preparation', statusEnteredAt: null },
      },
      lastGraphqlRemainingCount: null,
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
      lastGraphqlRemainingCount: null,
    },
  },
  {
    name: 'a stored remaining count',
    state: {
      pendingIssueUrls: [urlTwo],
      statusByIssueUrl: {},
      lastGraphqlRemainingCount: 1234,
    },
  },
];

describe('NodeFileStatusSyncStateRepository', () => {
  test('read returns no pending issues, no stored statuses and a null remaining count when the state file does not exist', async () => {
    const repository = new NodeFileStatusSyncStateRepository(
      path.join(directory, 'missing', 'sync-state.json'),
    );

    expect(await repository.read()).toEqual({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
      lastGraphqlRemainingCount: null,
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

  test('write stores pendingIssueUrls, statusByIssueUrl and lastGraphqlRemainingCount as JSON and creates missing parent directories', async () => {
    const filePath = path.join(directory, 'nested', 'sync-state.json');
    const repository = new NodeFileStatusSyncStateRepository(filePath);
    const state: StatusTransitionSyncState = {
      pendingIssueUrls: [urlTwo],
      statusByIssueUrl: {
        [urlOne]: { status: 'Preparation', statusEnteredAt: null },
      },
      lastGraphqlRemainingCount: 499,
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
      lastGraphqlRemainingCount: 800,
    });
    await repository.write({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
      lastGraphqlRemainingCount: null,
    });

    expect(await repository.read()).toEqual({
      pendingIssueUrls: [],
      statusByIssueUrl: {},
      lastGraphqlRemainingCount: null,
    });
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
      lastGraphqlRemainingCount: null,
    });
  });

  test('read of a file written before the remaining count existed keeps its pending urls and statuses and returns a null remaining count', async () => {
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
      lastGraphqlRemainingCount: null,
    });
  });
});
