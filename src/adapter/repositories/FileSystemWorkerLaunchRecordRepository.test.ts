import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { WorkerLaunchRecord } from '../../domain/entities/WorkerLaunchRecord';
import { FileSystemWorkerLaunchRecordRepository } from './FileSystemWorkerLaunchRecordRepository';

const record = (
  overrides: Partial<WorkerLaunchRecord> = {},
): WorkerLaunchRecord => ({
  launchId: 'launch-1',
  issueUrl: 'https://github.com/user/repo/issues/10',
  hostName: 'worker-a',
  hostBootId: null,
  launchedAt: '2027-01-15T07:00:00.000Z',
  oauthTokenName: 'token-a',
  settlement: null,
  ...overrides,
});

describe('FileSystemWorkerLaunchRecordRepository', () => {
  it('records the host and boot ID after aw identifies the launch host', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'tdpm-launch-records-'));
    try {
      const repository = new FileSystemWorkerLaunchRecordRepository(
        path.join(root, 'worker-launches'),
      );
      await repository.createRecord(record({ hostName: null as never }));

      const recordLaunchHost = (
        repository as unknown as {
          recordLaunchHost: (
            launchId: string,
            hostName: string,
            hostBootId: string,
          ) => Promise<void>;
        }
      ).recordLaunchHost;
      await recordLaunchHost.call(
        repository,
        'launch-1',
        'worker-b',
        'boot-current',
      );

      expect(await repository.listRecords()).toEqual([
        record({ hostName: 'worker-b', hostBootId: 'boot-current' }),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('creates, lists, and settles launch records, and lists nothing before the directory exists', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'tdpm-launch-records-'));
    try {
      const repository = new FileSystemWorkerLaunchRecordRepository(
        path.join(root, 'worker-launches'),
      );
      expect(await repository.listRecords()).toEqual([]);

      await repository.createRecord(record());
      await repository.createRecord(
        record({
          launchId: 'launch-2',
          launchedAt: '2027-01-15T07:30:00.000Z',
        }),
      );
      await repository.settleRecord('launch-1', 'failedCounted');

      const records = await repository.listRecords();
      expect(
        records.sort((a, b) => a.launchId.localeCompare(b.launchId)),
      ).toEqual([
        record({ settlement: 'failedCounted' }),
        record({
          launchId: 'launch-2',
          launchedAt: '2027-01-15T07:30:00.000Z',
        }),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
