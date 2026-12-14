import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundPendingIngestRecordRepository } from './NodeFileInboundPendingIngestRecordRepository';

describe('NodeFileInboundPendingIngestRecordRepository', () => {
  it('round trips records through the JSON file', async () => {
    const directory = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'inbound-ingest-retry-'),
    );
    const file = path.join(directory, 'ingest-record-retry.json');
    const records = [
      {
        outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
        messages: [],
        nowIso: '2026-12-13T00:00:00Z',
      },
    ];
    try {
      const repository = new NodeFileInboundPendingIngestRecordRepository(file);
      expect(await repository.load()).toEqual([]);
      await repository.save(records);
      expect(await repository.load()).toEqual(records);
    } finally {
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  it('loads an empty queue when the file is missing', async () => {
    const directory = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'inbound-ingest-retry-'),
    );
    try {
      const repository = new NodeFileInboundPendingIngestRecordRepository(
        path.join(directory, 'ingest-record-retry.json'),
      );
      await expect(repository.load()).resolves.toEqual([]);
    } finally {
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });
});
