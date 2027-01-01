import fs from 'fs';
import os from 'os';
import path from 'path';
import { persistInboundRecords } from './inboundOperations';
import { NodeFileInboundWakeStateRepository } from '../../repositories/NodeFileInboundWakeStateRepository';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';

const issueUrl = 'https://github.com/example-org/example-tasks/issues/39722';

const message: InboundMessage = {
  messageId: 'msg-1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-31T21:16:52.000Z',
  subject: 'example subject',
  body: 'example body',
  labelIds: [],
  isSentByMailbox: false,
};

const woken: InboundMessageOutcome = {
  messageKey: 'gmail:msg-1',
  outcome: 'threadMatchedWoken',
  issueUrl,
  createdTask: false,
};

describe('persistInboundRecords and an immediate move of the same message', () => {
  let stateDirectoryPath: string;

  beforeEach(() => {
    stateDirectoryPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-immediate-wake-'),
    );
  });

  afterEach(() => {
    fs.rmSync(stateDirectoryPath, { recursive: true, force: true });
  });

  it('does not write a wake reservation for a message the issue was already moved for', async () => {
    // The immediate move at 21:17:30 UTC is already recorded; the reservation is written at 21:19:43 UTC.
    await persistInboundRecords({
      stateDirectoryPath,
      messages: [message],
      outcomes: [woken],
      nowIso: '2026-12-31T21:19:43.430Z',
      isWokenForMessage: async (url, messageId) =>
        url === issueUrl && messageId === 'msg-1',
    });

    const pending = await new NodeFileInboundWakeStateRepository(
      path.join(stateDirectoryPath, 'wake-pending.json'),
    ).readPending();
    expect(pending).toEqual([]);
  });

  it('writes the wake reservation when the message was not moved immediately', async () => {
    await persistInboundRecords({
      stateDirectoryPath,
      messages: [message],
      outcomes: [woken],
      nowIso: '2026-12-31T21:19:43.430Z',
      isWokenForMessage: async () => false,
    });

    const pending = await new NodeFileInboundWakeStateRepository(
      path.join(stateDirectoryPath, 'wake-pending.json'),
    ).readPending();
    expect(pending).toEqual([
      {
        issueUrl,
        recordedAtIso: '2026-12-31T21:19:43.430Z',
        reason: 'threadMatchedWoken',
        messageSource: {
          channel: 'gmail',
          messageId: 'msg-1',
          sentAtIso: '2026-12-31T21:16:52.000Z',
        },
      },
    ]);
  });
});
