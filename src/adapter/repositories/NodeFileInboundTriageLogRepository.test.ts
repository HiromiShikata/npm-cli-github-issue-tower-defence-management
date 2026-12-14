import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundTriageRecord } from '../../domain/entities/inboundMessage/InboundTriageRecord';
import { NodeFileInboundTriageLogRepository } from './NodeFileInboundTriageLogRepository';
describe('NodeFileInboundTriageLogRepository', () => {
  it('reads missing as empty, appends records, and rejects malformed shape', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbound-log-'));
    const file = path.join(directory, 'log.json');
    try {
      const repository = new NodeFileInboundTriageLogRepository(file);
      expect(await repository.readAll()).toEqual([]);
      const record: InboundTriageRecord = {
        recordedAtIso: '2026-12-13T00:00:00.000Z',
        category: 'ignore',
        issueUrl: null,
        message: {
          messageId: 'm1',
          channel: 'slack',
          conversationId: 'C1',
          senderAddress: 'slack:U1',
          sentAtIso: '2026-12-13T00:00:00.000Z',
          subject: 's',
          body: 'b',
          labelIds: [],
          isSentByMailbox: false,
          senderDisplayName: null,
        },
      };
      await repository.append([record]);
      expect(await repository.readAll()).toEqual([record]);
      fs.writeFileSync(file, '{"records":1}');
      await expect(repository.readAll()).rejects.toThrow();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('waits for the cross-process lock before reading and appending', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbound-log-'));
    const file = path.join(directory, 'log.json');
    const lock = `${file}.lock`;
    const readFile = jest.spyOn(fs.promises, 'readFile');
    try {
      await fs.promises.mkdir(lock);
      const repository = new NodeFileInboundTriageLogRepository(file);
      const append = repository.append([]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(readFile).not.toHaveBeenCalled();
      await fs.promises.rm(lock, { recursive: true });
      await append;
      expect(await repository.readAll()).toEqual([]);
    } finally {
      readFile.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('preserves records when two repository instances append concurrently', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbound-log-'));
    const file = path.join(directory, 'log.json');
    const record = (messageId: string): InboundTriageRecord => ({
      recordedAtIso: '2026-12-13T00:00:00.000Z',
      category: 'ignore',
      issueUrl: null,
      message: {
        messageId,
        channel: 'slack',
        conversationId: messageId,
        senderAddress: 'slack:U1',
        sentAtIso: '2026-12-13T00:00:00.000Z',
        subject: messageId,
        body: messageId,
        labelIds: [],
        isSentByMailbox: false,
        senderDisplayName: null,
      },
    });
    try {
      const first = new NodeFileInboundTriageLogRepository(file);
      const second = new NodeFileInboundTriageLogRepository(file);
      await Promise.all([
        first.append([record('m1')]),
        second.append([record('m2')]),
      ]);
      expect(
        (await first.readAll()).map(({ message }) => message.messageId).sort(),
      ).toEqual(['m1', 'm2']);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
