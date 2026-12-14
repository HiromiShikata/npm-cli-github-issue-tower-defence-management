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
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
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

  it('starts without a token source and writes one startup warning', async () => {
    const stderrWrite = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const { configFilePath, messagesFilePath } = writeFixtures([]);

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      { runCommand: jest.fn(), spawnInteractive: () => undefined },
    );

    expect(stderrWrite).toHaveBeenCalledTimes(1);
    expect(stderrWrite).toHaveBeenCalledWith(
      'inbound triage OAuth token source is not configured: provide --tokenConfigFilePath, claudeCodeOauthTokenListJsonPath in --configFilePath, or CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH; triage will fail until it is configured.\n',
    );
    stderrWrite.mockRestore();
  });

  it('uses the token path from --configFilePath when no token config file is given', async () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    const tokenListJsonPath = path.join(directory, 'config-tokens.json');
    fs.writeFileSync(
      tokenListJsonPath,
      JSON.stringify([{ name: 'config', token: 'token-config' }]),
    );
    const { configFilePath, messagesFilePath } = writeFixtures([
      {
        messageId: 'm1',
        channel: 'gmail',
        conversationId: 't1',
        senderAddress: 'sender@example.com',
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: 's',
        body: 'b',
        labelIds: [],
        isSentByMailbox: false,
      },
    ]);
    fs.writeFileSync(
      configFilePath,
      `claudeCodeOauthTokenListJsonPath: ${tokenListJsonPath}\n${fs.readFileSync(configFilePath, 'utf8')}`,
    );
    const warning = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const runCommand = jest.fn().mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify({
        result: '{"judgements":[{"messageId":"m1","category":"ignore"}]}',
        usage: {},
      }),
      stderr: '',
    });
    try {
      await ingestInboundMessages(
        { configFilePath, projectCode: 'example', messagesFilePath },
        { runCommand, spawnInteractive: () => undefined },
      );
      expect(warning).not.toHaveBeenCalled();
      expect(runCommand).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
  });

  it('prefers --tokenConfigFilePath over the token path in --configFilePath', async () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    const configTokenListJsonPath = path.join(directory, 'config-tokens.json');
    const optionTokenListJsonPath = path.join(directory, 'option-tokens.json');
    const tokenConfigFilePath = path.join(directory, 'token-config.yaml');
    fs.writeFileSync(
      configTokenListJsonPath,
      JSON.stringify([{ name: 'config', token: 'token-config' }]),
    );
    fs.writeFileSync(
      optionTokenListJsonPath,
      JSON.stringify([{ name: 'option', token: 'token-option' }]),
    );
    fs.writeFileSync(
      tokenConfigFilePath,
      `claudeCodeOauthTokenListJsonPath: ${optionTokenListJsonPath}\n`,
    );
    const { configFilePath, messagesFilePath } = writeFixtures([
      {
        messageId: 'm1',
        channel: 'gmail',
        conversationId: 't1',
        senderAddress: 'sender@example.com',
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: 's',
        body: 'b',
        labelIds: [],
        isSentByMailbox: false,
      },
    ]);
    fs.writeFileSync(
      configFilePath,
      `claudeCodeOauthTokenListJsonPath: ${configTokenListJsonPath}\n${fs.readFileSync(configFilePath, 'utf8')}`,
    );
    const runCommand = jest.fn().mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify({
        result: '{"judgements":[{"messageId":"m1","category":"ignore"}]}',
        usage: {},
      }),
      stderr: '',
    });
    await ingestInboundMessages(
      {
        configFilePath,
        projectCode: 'example',
        messagesFilePath,
        tokenConfigFilePath,
      },
      { runCommand, spawnInteractive: () => undefined },
    );
    expect(runCommand).toHaveBeenCalledTimes(1);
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
    const isProcessed = jest.fn(async () => false);
    const markProcessed = jest.fn(async () => undefined);
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed,
      markProcessed,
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
    expect(isProcessed).toHaveBeenCalledWith('gmail:m1');
    expect(markProcessed).toHaveBeenCalledWith(['gmail:m1']);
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
