import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { InboundMessage } from '../../domain/entities/inboundMessage/InboundMessage';
import { InboundStatusWakePendingRecord } from '../../domain/usecases/adapter-interfaces/InboundStatusWakePendingRepository';
import { FileSystemInboundStatusWakePendingRepository } from './FileSystemInboundStatusWakePendingRepository';

const MESSAGE: InboundMessage = {
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'counterparty@client-domain.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-30T01:00:00.000Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
};

const RECORD: InboundStatusWakePendingRecord = {
  issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
  message: MESSAGE,
  personToUs: true,
  commentedAtIso: '2026-12-30T01:05:00.000Z',
  askCount: 0,
  notBeforeIso: null,
};

describe('FileSystemInboundStatusWakePendingRepository', () => {
  let directory: string;
  let filePath: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'status-wake-pending-'));
    filePath = path.join(directory, 'status-wake-pending.json');
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('returns no records when the file does not exist', async () => {
    expect(
      await new FileSystemInboundStatusWakePendingRepository(filePath).load(),
    ).toEqual([]);
  });

  it('keeps saved records for a later instance to load', async () => {
    await new FileSystemInboundStatusWakePendingRepository(filePath).update(
      () => [RECORD],
    );
    expect(
      await new FileSystemInboundStatusWakePendingRepository(filePath).load(),
    ).toEqual([RECORD]);
  });

  it('throws on a file with an unexpected shape and keeps the file', async () => {
    fs.writeFileSync(filePath, JSON.stringify({ wakes: {} }));
    await expect(
      new FileSystemInboundStatusWakePendingRepository(filePath).load(),
    ).rejects.toThrow('unexpected shape');
    expect(fs.existsSync(filePath)).toBe(true);
  });
});
