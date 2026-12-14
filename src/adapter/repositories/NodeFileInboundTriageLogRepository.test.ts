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
});
