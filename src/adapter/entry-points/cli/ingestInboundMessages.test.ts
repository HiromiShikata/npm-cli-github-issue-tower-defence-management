import fs from 'fs';
import os from 'os';
import path from 'path';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import { ingestInboundMessages } from './ingestInboundMessages';

describe('ingestInboundMessages', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-inbound-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const writeFixtures = (messages: unknown) => {
    const criteriaFilePath = path.join(directory, 'criteria.md');
    fs.writeFileSync(criteriaFilePath, 'CRITERIA');
    const configFilePath = path.join(directory, 'config.yaml');
    fs.writeFileSync(
      configFilePath,
      [
        'inboundMessageIngest:',
        `  stateFilePath: ${path.join(directory, 'state.json')}`,
        '  triage:',
        '    model: claude-haiku-5-5',
        '  projects:',
        '    - projectCode: example',
        '      taskRepository: example-owner/example-tasks',
        `      criteriaFilePath: ${criteriaFilePath}`,
        '      skipLabelIds: [Label_2]',
        '      newTaskLabelNames: [inbound-message]',
      ].join('\n'),
    );
    const messagesFilePath = path.join(directory, 'messages.json');
    fs.writeFileSync(messagesFilePath, JSON.stringify(messages));
    return { configFilePath, messagesFilePath };
  };

  it('runs skip-only messages end to end without calling any command', async () => {
    const runCommand = jest.fn();
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    const { configFilePath, messagesFilePath } = writeFixtures([
      {
        messageId: 'm1',
        channel: 'gmail',
        conversationId: 't1',
        senderAddress: 'sender@example.com',
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: 's',
        body: 'b',
        labelIds: ['Label_2'],
        isSentByMailbox: false,
      },
    ]);
    const result = await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      runner,
    );
    expect(runCommand).not.toHaveBeenCalled();
    expect(result).toEqual({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'skipped' }],
      triageUsages: [],
      failedCount: 0,
    });
  });

  it('uses the supplied processed-state repository without writing the configured state file', async () => {
    const runCommand = jest.fn();
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    const { configFilePath, messagesFilePath } = writeFixtures([
      {
        messageId: 'm1',
        channel: 'gmail',
        conversationId: 't1',
        senderAddress: 'sender@example.com',
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: 's',
        body: 'b',
        labelIds: ['Label_2'],
        isSentByMailbox: false,
      },
    ]);
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: jest.fn(async () => false),
      markProcessed: jest.fn(async () => undefined),
    };

    await expect(
      ingestInboundMessages(
        { configFilePath, projectCode: 'example', messagesFilePath },
        runner,
        processedStateRepository,
      ),
    ).resolves.toEqual({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'skipped' }],
      triageUsages: [],
      failedCount: 0,
    });
    expect(processedStateRepository.isProcessed).toHaveBeenCalledWith(
      'gmail:m1',
    );
    expect(processedStateRepository.markProcessed).toHaveBeenCalledWith([
      'gmail:m1',
    ]);
    expect(fs.existsSync(path.join(directory, 'state.json'))).toBe(false);
  });

  it('rejects a criteria file too long to pass as one argument', async () => {
    const { configFilePath, messagesFilePath } = writeFixtures([]);
    fs.writeFileSync(path.join(directory, 'criteria.md'), 'x'.repeat(40001));
    await expect(
      ingestInboundMessages(
        { configFilePath, projectCode: 'example', messagesFilePath },
        { runCommand: jest.fn(), spawnInteractive: () => undefined },
      ),
    ).rejects.toThrow('criteria file is longer than 40000 bytes in UTF-8');
  });

  it('measures the criteria limit in UTF-8 bytes, not characters', async () => {
    const { configFilePath, messagesFilePath } = writeFixtures([]);
    // 20001 characters of 2 bytes each: 40002 bytes, under 40000 characters.
    fs.writeFileSync(path.join(directory, 'criteria.md'), 'é'.repeat(20001));
    await expect(
      ingestInboundMessages(
        { configFilePath, projectCode: 'example', messagesFilePath },
        { runCommand: jest.fn(), spawnInteractive: () => undefined },
      ),
    ).rejects.toThrow('bytes in UTF-8');
  });

  it('accepts a criteria file of exactly 40000 ASCII bytes', async () => {
    const { configFilePath, messagesFilePath } = writeFixtures([]);
    fs.writeFileSync(path.join(directory, 'criteria.md'), 'x'.repeat(40000));
    await expect(
      ingestInboundMessages(
        { configFilePath, projectCode: 'example', messagesFilePath },
        { runCommand: jest.fn(), spawnInteractive: () => undefined },
      ),
    ).resolves.toEqual({ outcomes: [], triageUsages: [], failedCount: 0 });
  });

  it('rejects an unknown project code before reading any message', async () => {
    const { configFilePath, messagesFilePath } = writeFixtures([]);
    await expect(
      ingestInboundMessages(
        { configFilePath, projectCode: 'missing', messagesFilePath },
        { runCommand: jest.fn(), spawnInteractive: () => undefined },
      ),
    ).rejects.toThrow(
      'projectCode missing is not in inboundMessageIngest.projects',
    );
  });
});
