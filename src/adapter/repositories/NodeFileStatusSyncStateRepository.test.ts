import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeFileStatusSyncStateRepository } from './NodeFileStatusSyncStateRepository';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'status-sync-state-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('NodeFileStatusSyncStateRepository', () => {
  test('read returns no pending issues when the state file does not exist', async () => {
    const repository = new NodeFileStatusSyncStateRepository(
      path.join(directory, 'missing', 'sync-state.json'),
    );

    expect(await repository.read()).toEqual({ pendingIssueUrls: [] });
  });

  test('read returns the pending issue urls written by write', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    const repository = new NodeFileStatusSyncStateRepository(filePath);
    const state = {
      pendingIssueUrls: [
        'https://github.com/example-owner/example-repo/issues/1',
        'https://github.com/example-owner/example-repo/issues/2',
      ],
    };

    await repository.write(state);

    expect(await repository.read()).toEqual(state);
  });

  test('write stores the state as JSON in the file and creates missing parent directories', async () => {
    const filePath = path.join(directory, 'nested', 'sync-state.json');
    const repository = new NodeFileStatusSyncStateRepository(filePath);
    const state = {
      pendingIssueUrls: [
        'https://github.com/example-owner/example-repo/issues/3',
      ],
    };

    await repository.write(state);

    const content = await readFile(filePath, 'utf8');
    expect(JSON.parse(content)).toEqual(state);
  });

  test('a later write replaces the earlier pending list', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    const repository = new NodeFileStatusSyncStateRepository(filePath);

    await repository.write({
      pendingIssueUrls: [
        'https://github.com/example-owner/example-repo/issues/1',
      ],
    });
    await repository.write({ pendingIssueUrls: [] });

    expect(await repository.read()).toEqual({ pendingIssueUrls: [] });
  });

  test('read of a file that holds an empty pending list returns an empty list', async () => {
    const filePath = path.join(directory, 'sync-state.json');
    await writeFile(filePath, JSON.stringify({ pendingIssueUrls: [] }), 'utf8');

    expect(
      await new NodeFileStatusSyncStateRepository(filePath).read(),
    ).toEqual({ pendingIssueUrls: [] });
  });
});
