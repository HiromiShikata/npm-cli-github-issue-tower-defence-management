import fs from 'fs';
import os from 'os';
import path from 'path';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import type {
  InboundServeState,
  InboundServeStateRepository,
} from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import { ingestInboundMessages } from './ingestInboundMessages';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';
import * as processInboundModule from '../../../domain/usecases/ProcessInboundMessagesUseCase';

const isBoardRecentItemsCall = (args: string[]): boolean =>
  args.some(
    (arg) =>
      arg.startsWith('query=') && arg.includes('InboundBoardRecentItems'),
  );

const boardEmptyResult = {
  stdout: JSON.stringify({
    data: {
      user: {
        projectV2: {
          items: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        },
      },
      organization: {
        projectV2: {
          items: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        },
      },
    },
  }),
  stderr: '',
  exitCode: 0,
};

const ghResultOf = (args: string[]) =>
  isBoardRecentItemsCall(args)
    ? boardEmptyResult
    : {
        exitCode: 0,
        stdout: args.includes('search/issues')
          ? JSON.stringify({ total_count: 0, items: [] })
          : '[]',
        stderr: '',
      };

const isWorkNeedGateCall = (args: string[]) =>
  args.includes('--system-prompt') &&
  (args[args.indexOf('-p') + 1] ?? '').includes('次の連絡を読み');

const claudeCallsOf = (runCommand: { mock: { calls: unknown[][] } }) =>
  runCommand.mock.calls.filter((call) => call[0] === 'claude');

describe('ingestInboundMessages', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-inbound-'));
  });

  afterEach(() => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const writeFixtures = (
    messages: unknown,
    maxNewTasksPer10Minutes?: number,
    counterpartyRules = false,
  ) => {
    const criteriaFilePath = path.join(directory, 'criteria.md');
    fs.writeFileSync(criteriaFilePath, 'CRITERIA');
    const configFilePath = path.join(directory, 'config.yaml');
    fs.writeFileSync(
      configFilePath,
      [
        'manager: HiromiShikata',
        'inboundMessageIngest:',
        `  stateFilePath: ${path.join(directory, 'state.json')}`,
        '  triage:',
        '    model: claude-haiku-5-5',
        ...(counterpartyRules
          ? [
              '  counterpartyKeyRules:',
              '    serviceDomains: [service-a.example]',
              '    portalRelayDomains: [portal-relay.example]',
              '    dealNumberSubjectPatterns:',
              "      - '^Deal No\\. (\\d+)$'",
            ]
          : []),
        '  projects:',
        '    - projectCode: example',
        '      taskRepository: example-owner/example-tasks',
        '      projectUrl: https://github.com/users/example-org/projects/7',
        `      criteriaFilePath: ${criteriaFilePath}`,
        '      skipLabelIds: [Label_2]',
        '      newTaskLabelNames: [inbound-message]',
        ...(maxNewTasksPer10Minutes === undefined
          ? []
          : [`      maxNewTasksPer10Minutes: ${maxNewTasksPer10Minutes}`]),
      ].join('\n'),
    );
    const messagesFilePath = path.join(directory, 'messages.json');
    fs.writeFileSync(messagesFilePath, JSON.stringify(messages));
    return { configFilePath, messagesFilePath };
  };

  const writeTokenFixtures = (
    messages: unknown,
    maxNewTasksPer10Minutes?: number,
  ) => {
    const tokenListJsonPath = path.join(directory, 'config-tokens.json');
    fs.writeFileSync(
      tokenListJsonPath,
      JSON.stringify([{ name: 'config', token: 'token-config' }]),
    );
    const fixtures = writeFixtures(messages, maxNewTasksPer10Minutes);
    fs.writeFileSync(
      fixtures.configFilePath,
      `claudeCodeOauthTokenListJsonPath: ${tokenListJsonPath}\n${fs.readFileSync(fixtures.configFilePath, 'utf8')}`,
    );
    return fixtures;
  };

  const addServeSection = (
    configFilePath: string,
    stateFilePath: string,
    forwardingAddresses: string[] = [],
  ): void => {
    fs.appendFileSync(
      configFilePath,
      [
        '\n',
        '  serve:',
        `    stateFilePath: ${stateFilePath}`,
        '    sweepIntervalMinutes: 15',
        '    stallThresholdMinutes: 15',
        '    renewalMarginMinutes: 60',
        '    gmail:',
        '      mailboxAddress: mailbox-placeholder@example.com',
        ...(forwardingAddresses.length === 0
          ? []
          : [`      forwardingAddresses: [${forwardingAddresses.join(', ')}]`]),
        '      topicName: projects/example/topics/gmail',
        '      subscriptionName: projects/example/subscriptions/gmail',
        '      serviceAccountKeyFilePath: /tmp/key',
        '      userOAuthCredentialsFilePath: /tmp/oauth',
        '      receivedLabelNames:',
        '        recorded: recorded',
        '        newTask: new-task',
        '        noAction: no-action',
        '    chat:',
        '      mailboxUserName: users/1',
        '      subscriptionName: subscriptions/chat',
        '      targetResource: //chat.googleapis.com/spaces/-',
        '      eventType: google.workspace.chat.message.v1.created',
        '      notificationTopicName: projects/example/topics/chat',
        '      subscriptionPullName: projects/example/subscriptions/chat',
        '      serviceAccountKeyFilePath: /tmp/key',
        '      userOAuthCredentialsFilePath: /tmp/oauth',
      ].join('\n') + '\n',
    );
  };

  test.each([
    {
      name: 'includes the configured forwarding address',
      forwardingAddresses: ['forwarding-placeholder@gmail.com'],
      expected: [
        'mailbox-placeholder@example.com',
        'forwarding-placeholder@gmail.com',
      ],
    },
    {
      name: 'uses only the mailbox address when forwarding is unset',
      forwardingAddresses: [],
      expected: ['mailbox-placeholder@example.com'],
    },
  ])(
    'passes the trusted sender list to the use case: $name',
    async ({ forwardingAddresses, expected }) => {
      let ownMailboxAddresses: readonly string[] | undefined;
      const processSpy = jest
        .spyOn(processInboundModule, 'ProcessInboundMessagesUseCase')
        .mockImplementation((dependencies) => {
          ownMailboxAddresses = dependencies.ownMailboxAddresses;
          throw new Error('captured use case dependencies');
        });
      const fixtures = writeFixtures([]);
      addServeSection(
        fixtures.configFilePath,
        path.join(directory, 'serve-state.json'),
        forwardingAddresses,
      );

      await expect(
        ingestInboundMessages(
          {
            configFilePath: fixtures.configFilePath,
            projectCode: 'example',
            messagesFilePath: fixtures.messagesFilePath,
          },
          { runCommand: jest.fn(), spawnInteractive: () => undefined },
        ),
      ).rejects.toThrow('captured use case dependencies');

      expect(ownMailboxAddresses).toEqual(expected);
      processSpy.mockRestore();
    },
  );

  it('rejects a configuration without a manager login', async () => {
    const configFilePath = path.join(directory, 'config.yaml');
    fs.writeFileSync(configFilePath, 'inboundMessageIngest: {}\n');

    await expect(
      ingestInboundMessages(
        {
          configFilePath,
          projectCode: 'example',
          messagesFilePath: path.join(directory, 'messages.json'),
        },
        { runCommand: jest.fn(), spawnInteractive: () => undefined },
      ),
    ).rejects.toThrow(
      new Error("config key 'manager' must be a non-blank GitHub login"),
    );
  });

  it('hands the status wake to the process use case and retries pending moves once', async () => {
    const OriginalProcessUseCase =
      processInboundModule.ProcessInboundMessagesUseCase;
    const processSpy = jest
      .spyOn(processInboundModule, 'ProcessInboundMessagesUseCase')
      .mockImplementation((deps) => new OriginalProcessUseCase(deps));
    const fixtures = writeTokenFixtures([newTaskMessage('m1')]);
    const existingIssueUrl =
      'https://github.com/example-owner/example-tasks/issues/1';
    const runCommand = jest.fn(async (command: string, args: string[]) => {
      if (isBoardRecentItemsCall(args))
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            data: {
              user: {
                projectV2: {
                  items: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        content: {
                          __typename: 'Issue',
                          url: existingIssueUrl,
                          title: 'Existing task',
                          body: '',
                          state: 'OPEN',
                          createdAt: new Date().toISOString(),
                          updatedAt: new Date().toISOString(),
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
          stderr: '',
        };
      if (
        command === 'gh' &&
        args.some((arg) =>
          arg.startsWith('repos/example-owner/example-tasks/issues?'),
        )
      ) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              html_url: existingIssueUrl,
              number: 1,
              title: 'Existing task',
              body: '',
              state: 'open',
              created_at: '2026-12-13T00:00:00Z',
              updated_at: '2026-12-13T00:00:00Z',
              labels: [],
              comments: 0,
            },
          ]),
          stderr: '',
        };
      }
      if (command === 'gh' && args.includes('search/issues')) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            total_count: 1,
            items: [
              {
                html_url: existingIssueUrl,
                number: 1,
                title: 'Existing task',
                body: '',
                state: 'open',
                created_at: '2026-12-13T00:00:00Z',
                updated_at: '2026-12-13T00:00:00Z',
                labels: [],
                comments: 0,
              },
            ],
          }),
          stderr: '',
        };
      }
      if (command === 'gh') return ghResultOf(args);
      if (command !== 'claude')
        throw new Error(`unexpected command: ${command}`);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          result: JSON.stringify({
            judgements: [
              {
                messageId: 'm1',
                category: 'action',
                candidateIssueUrl: existingIssueUrl,
              },
            ],
          }),
          usage: {},
        }),
        stderr: '',
      };
    });
    const wake = {
      retryPending: jest.fn(async () => undefined),
      run: jest.fn(async () => ({ kind: 'woken' as const })),
    };
    await ingestInboundMessages(
      { ...fixtures, projectCode: 'example' },
      { runCommand, spawnInteractive: () => undefined },
      undefined,
      undefined,
      wake,
    );
    expect(wake.retryPending).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith(
      expect.objectContaining({ inboundStatusWake: wake }),
    );
    processSpy.mockRestore();
  });

  it('does not wake anything for a skip-only message', async () => {
    const wake = {
      retryPending: jest.fn(async () => undefined),
      run: jest.fn(async () => ({ kind: 'woken' as const })),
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
    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      { runCommand: jest.fn(), spawnInteractive: () => undefined },
      undefined,
      undefined,
      wake,
    );
    expect(wake.run).not.toHaveBeenCalled();
    expect(wake.retryPending).toHaveBeenCalledTimes(1);
  });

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
      outcomes: [
        { messageKey: 'gmail:m1', outcome: 'skipped', reason: 'skipLabel' },
      ],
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

  it('uses parsed counterparty rules when searching for an inbound deal number', async () => {
    const { configFilePath, messagesFilePath } = writeFixtures(
      [
        {
          messageId: 'm-deal',
          channel: 'gmail',
          conversationId: 'thread-deal',
          senderAddress: 'sender@service-a.example',
          sentAtIso: '2026-12-13T00:00:00Z',
          subject: 'Deal No. 42',
          body: 'fixture body',
          labelIds: [],
          isSentByMailbox: false,
        },
      ],
      undefined,
      true,
    );
    const commandRunner = commandRunnerForNewTasks(['m-deal']);

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunner,
    );

    const searchCalls = commandRunner.runCommand.mock.calls.filter(
      ([command, args]) => command === 'gh' && args.includes('search/issues'),
    );
    expect(
      searchCalls.some(([, args]) =>
        args.some((argument) => argument.includes('42')),
      ),
    ).toBe(true);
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
    const runCommand = jest.fn(async (command: string, args: string[]) =>
      command === 'gh'
        ? ghResultOf(args)
        : {
            exitCode: 0,
            stdout: JSON.stringify({
              result: '{"judgements":[{"messageId":"m1","category":"ignore"}]}',
              usage: {},
            }),
            stderr: '',
          },
    );
    try {
      await ingestInboundMessages(
        { configFilePath, projectCode: 'example', messagesFilePath },
        { runCommand, spawnInteractive: () => undefined },
      );
      expect(warning).not.toHaveBeenCalled();
      expect(claudeCallsOf(runCommand)).toHaveLength(1);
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
    const runCommand = jest.fn(async (command: string, args: string[]) =>
      command === 'gh'
        ? ghResultOf(args)
        : {
            exitCode: 0,
            stdout: JSON.stringify({
              result: '{"judgements":[{"messageId":"m1","category":"ignore"}]}',
              usage: {},
            }),
            stderr: '',
          },
    );
    await ingestInboundMessages(
      {
        configFilePath,
        projectCode: 'example',
        messagesFilePath,
        tokenConfigFilePath,
      },
      { runCommand, spawnInteractive: () => undefined },
    );
    expect(claudeCallsOf(runCommand)).toHaveLength(1);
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
      outcomes: [
        { messageKey: 'gmail:m1', outcome: 'skipped', reason: 'skipLabel' },
      ],
      triageUsages: [],
      failedCount: 0,
    });
    expect(isProcessed).toHaveBeenCalledWith('gmail:m1');
    expect(markProcessed).toHaveBeenCalledWith(['gmail:m1']);
    expect(fs.existsSync(path.join(directory, 'state.json'))).toBe(false);
  });

  it('runs the configured work-need gate once per message using its skill directory', async () => {
    const skillsDirectoryPath = path.join(directory, 'skills');
    fs.mkdirSync(skillsDirectoryPath);
    fs.mkdirSync(path.join(skillsDirectoryPath, 'fixture-skill'));
    fs.writeFileSync(
      path.join(skillsDirectoryPath, 'fixture-skill', 'SKILL.md'),
      'description: duties from skill',
    );
    const { configFilePath, messagesFilePath } = writeTokenFixtures([
      newTaskMessage('m1'),
      newTaskMessage('m2'),
    ]);
    fs.appendFileSync(
      configFilePath,
      [
        '\n  workNeedGate:',
        '    model: claude-haiku-5-5',
        `    skillsDirectoryPath: ${skillsDirectoryPath}`,
        '',
      ].join('\n'),
    );
    const runCommand = jest.fn(async (command: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (
        command === 'gh' &&
        args[0] === 'api' &&
        args[3] === 'repos/example-owner/example-tasks/issues'
      ) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            html_url: 'https://github.com/example-owner/example-tasks/issues/1',
          }),
          stderr: '',
        };
      }
      if (command === 'gh') return ghResultOf(args);
      if (command !== 'claude')
        throw new Error(`unexpected command: ${command}`);
      if (isWorkNeedGateCall(args)) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: JSON.stringify({
              workNeeded: true,
              duty: 'Duty from gate',
              reason: 'Reason from gate',
            }),
            usage: { input_tokens: 1, output_tokens: 2 },
          }),
          stderr: '',
        };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          result: JSON.stringify({
            judgements: [
              {
                messageId: 'm1',
                category: 'action',
                candidateIssueUrl: 'new',
              },
              {
                messageId: 'm2',
                category: 'action',
                candidateIssueUrl: 'new',
              },
            ],
          }),
          usage: {},
        }),
        stderr: '',
      };
    });

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      { runCommand, spawnInteractive: () => undefined },
    );

    const gateCalls = runCommand.mock.calls.filter(([, args]) =>
      isWorkNeedGateCall(args),
    );
    expect(gateCalls).toHaveLength(2);
    expect(gateCalls[0]?.[1]).toEqual(
      expect.arrayContaining([
        '--system-prompt',
        expect.stringContaining('fixture-skill: duties from skill'),
      ]),
    );
    expect(gateCalls[0]?.[1]).toEqual(
      expect.arrayContaining(['-p', expect.stringContaining('本文: body m1')]),
    );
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

  const newTaskMessage = (messageId: string) => ({
    messageId,
    channel: 'gmail',
    conversationId: `thread-${messageId}`,
    senderAddress: `${messageId}@example.com`,
    sentAtIso: '2026-12-13T00:00:00Z',
    subject: `subject ${messageId}`,
    body: `body ${messageId}`,
    labelIds: [],
    isSentByMailbox: false,
  });

  const emptyServeState = (
    recentNewTaskCreatedAtIso: string[] = [],
  ): InboundServeState => ({
    serviceStartedAtIso: '2026-12-13T00:00:00Z',
    gmailHistoryId: null,
    gmailLastSuccessAtIso: null,
    gmailMessagesListedAtIso: null,
    chatLastSuccessAtIso: null,
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso,
  });

  const inMemoryServeStateRepository = (
    initial: InboundServeState,
  ): InboundServeStateRepository & { state: InboundServeState } => {
    const repository: InboundServeStateRepository & {
      state: InboundServeState;
    } = {
      state: initial,
      load: jest.fn(() => repository.state),
      update: jest.fn(
        (
          change: (current: InboundServeState) => Partial<InboundServeState>,
        ) => {
          repository.state = {
            ...repository.state,
            ...change(repository.state),
          };
          return repository.state;
        },
      ),
    };
    return repository;
  };

  const commandRunnerForNewTasks = (
    messageIds: string[],
    category: 'action' | 'ignore' = 'action',
  ) => ({
    runCommand: jest.fn(async (command: string, args: string[]) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (
        command === 'gh' &&
        args[0] === 'api' &&
        args[3] === 'repos/example-owner/example-tasks/issues'
      )
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            html_url: 'https://github.com/example-owner/example-tasks/issues/1',
          }),
          stderr: '',
        };
      if (
        command === 'gh' &&
        args[0] === 'api' &&
        args[1]?.startsWith('repos/') &&
        args[1].includes('/issues?state=open')
      )
        return {
          exitCode: 0,
          stdout: '[]',
          stderr: '',
        };
      if (command === 'gh')
        return {
          exitCode: 0,
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
        };
      if (command === 'claude')
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: JSON.stringify({
              judgements: messageIds.map((messageId) => ({
                messageId,
                category,
                candidateIssueUrl: 'new',
              })),
            }),
            usage: {},
          }),
          stderr: '',
        };
      throw new Error(`unexpected command: ${command}`);
    }),
    spawnInteractive: () => undefined,
  });

  it('rate-limits the second new task and leaves its message unprocessed', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures(
      [newTaskMessage('m1'), newTaskMessage('m2')],
      1,
    );
    const processed = new Set<string>();
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const reservationRepository =
      inMemoryServeStateRepository(emptyServeState());

    const result = await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunnerForNewTasks(['m1', 'm2']),
      processedStateRepository,
      reservationRepository,
    );

    expect(
      result.outcomes.map(({ messageKey, outcome }) => ({
        messageKey,
        outcome,
      })),
    ).toEqual([
      { messageKey: 'gmail:m1', outcome: 'taskCreated' },
      { messageKey: 'gmail:m2', outcome: 'rateLimited' },
    ]);
    expect(processed).toEqual(new Set(['gmail:m1']));
    expect(
      result.outcomes.filter(({ outcome }) => outcome === 'rateLimited'),
    ).toHaveLength(1);
  });

  it('saves a finished message key to disk before the next message creates its task', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures([
      newTaskMessage('m1'),
      newTaskMessage('m2'),
    ]);
    const stateFilePath = path.join(directory, 'state.json');
    const processedStateRepository =
      new NodeFileInboundProcessedStateRepository(stateFilePath);
    const base = commandRunnerForNewTasks(['m1', 'm2']);
    let taskCreateCount = 0;
    let firstMessageKeySavedWhenSecondTaskCreated: boolean | null = null;
    const runner: LocalCommandRunner = {
      runCommand: async (command: string, args: string[]) => {
        if (
          command === 'gh' &&
          args[0] === 'api' &&
          args[3] === 'repos/example-owner/example-tasks/issues'
        ) {
          taskCreateCount += 1;
          if (taskCreateCount === 2)
            firstMessageKeySavedWhenSecondTaskCreated =
              await new NodeFileInboundProcessedStateRepository(
                stateFilePath,
              ).isProcessed('gmail:m1');
        }
        return base.runCommand(command, args);
      },
      spawnInteractive: () => undefined,
    };

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      runner,
      processedStateRepository,
    );

    expect(taskCreateCount).toBe(2);
    expect(firstMessageKeySavedWhenSecondTaskCreated).toBe(true);
  });

  it('records each message outcome before its processed key is marked', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures([
      newTaskMessage('m1'),
      newTaskMessage('m2'),
    ]);
    const stateFilePath = path.join(directory, 'state.json');
    const stateRepository = new NodeFileInboundProcessedStateRepository(
      stateFilePath,
    );
    const events: string[] = [];
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: (messageKey) => stateRepository.isProcessed(messageKey),
      markProcessed: async (messageKeys) => {
        events.push(`mark:${messageKeys.join(',')}`);
        await stateRepository.markProcessed(messageKeys);
      },
    };
    const recordBeforeMark = jest.fn(
      async (messageOutcomes: readonly { messageKey: string }[]) => {
        events.push(
          `record:${messageOutcomes.map(({ messageKey }) => messageKey).join(',')}`,
        );
      },
    );

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunnerForNewTasks(['m1', 'm2']),
      processedStateRepository,
      undefined,
      undefined,
      recordBeforeMark,
    );

    expect(events).toEqual([
      'record:gmail:m1',
      'mark:gmail:m1',
      'record:gmail:m2',
      'mark:gmail:m2',
    ]);
  });

  it('records the outcome label owed for a Gmail message whose processed key it commits', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures([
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
    const serveStateFilePath = path.join(directory, 'serve-state.json');
    addServeSection(configFilePath, serveStateFilePath);
    fs.writeFileSync(serveStateFilePath, JSON.stringify(emptyServeState()));
    const processed = new Set<string>();
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };

    const result = await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunnerForNewTasks(['m1'], 'ignore'),
      processedStateRepository,
    );

    expect(
      result.outcomes.map(({ messageKey, outcome }) => ({
        messageKey,
        outcome,
      })),
    ).toEqual([{ messageKey: 'gmail:m1', outcome: 'ignored' }]);
    expect(processed).toEqual(new Set(['gmail:m1']));
    const serveState: unknown = JSON.parse(
      fs.readFileSync(serveStateFilePath, 'utf8'),
    );
    expect(serveState).toEqual(
      expect.objectContaining({
        gmailPendingLabels: [
          expect.objectContaining({ messageId: 'm1', labelName: 'no-action' }),
        ],
      }),
    );
  });

  it('records the owed label before committing the processed key on the work-not-needed path', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures([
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
    const serveStateFilePath = path.join(directory, 'serve-state.json');
    addServeSection(configFilePath, serveStateFilePath);
    fs.writeFileSync(serveStateFilePath, JSON.stringify(emptyServeState()));
    const skillsDirectoryPath = path.join(directory, 'skills');
    fs.mkdirSync(skillsDirectoryPath);
    fs.mkdirSync(path.join(skillsDirectoryPath, 'fixture-skill'));
    fs.writeFileSync(
      path.join(skillsDirectoryPath, 'fixture-skill', 'SKILL.md'),
      'description: duties from skill',
    );
    fs.appendFileSync(
      configFilePath,
      [
        '\n  workNeedGate:',
        '    model: claude-haiku-5-5',
        `    skillsDirectoryPath: ${skillsDirectoryPath}`,
        '',
      ].join('\n'),
    );
    const triageRunner = commandRunnerForNewTasks(['m1'], 'ignore');
    const runCommand = jest.fn(async (command: string, args: string[]) => {
      if (command === 'claude' && isWorkNeedGateCall(args))
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: JSON.stringify({
              workNeeded: false,
              duty: 'none',
              reason: 'Reason from gate',
              category: 'ignore',
            }),
            usage: { input_tokens: 1, output_tokens: 2 },
          }),
          stderr: '',
        };
      return triageRunner.runCommand(command, args);
    });
    let serveStateAtProcessedCommit: unknown = null;
    const processed = new Set<string>();
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => {
        if (keys.includes('gmail:m1'))
          serveStateAtProcessedCommit = JSON.parse(
            fs.readFileSync(serveStateFilePath, 'utf8'),
          );
        keys.forEach((key) => processed.add(key));
      },
    };

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      { runCommand, spawnInteractive: () => undefined },
      processedStateRepository,
    );

    expect(processed).toEqual(new Set(['gmail:m1']));
    expect(serveStateAtProcessedCommit).toEqual(
      expect.objectContaining({
        gmailPendingLabels: [
          expect.objectContaining({ messageId: 'm1', labelName: 'no-action' }),
        ],
      }),
    );
  });

  it('does not create a missing serve state file for a rate-limit-free message', async () => {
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
    const serveStateFilePath = path.join(directory, 'missing-serve.json');
    addServeSection(configFilePath, serveStateFilePath);

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      { runCommand: jest.fn(), spawnInteractive: () => undefined },
    );

    expect(fs.existsSync(serveStateFilePath)).toBe(false);
  });

  it('enforces the in-memory cap without creating a missing serve state file', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures(
      [newTaskMessage('m1'), newTaskMessage('m2')],
      1,
    );
    const serveStateFilePath = path.join(directory, 'missing-serve.json');
    addServeSection(configFilePath, serveStateFilePath);

    const result = await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunnerForNewTasks(['m1', 'm2']),
    );

    expect(
      result.outcomes.map(({ messageKey, outcome }) => ({
        messageKey,
        outcome,
      })),
    ).toEqual([
      { messageKey: 'gmail:m1', outcome: 'taskCreated' },
      { messageKey: 'gmail:m2', outcome: 'rateLimited' },
    ]);
    expect(
      result.outcomes.filter(({ outcome }) => outcome === 'rateLimited'),
    ).toHaveLength(1);
    expect(fs.existsSync(serveStateFilePath)).toBe(false);
  });

  it('persists a new-task reservation to the supplied repository', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures(
      [newTaskMessage('m1')],
      1,
    );
    const reservationRepository =
      inMemoryServeStateRepository(emptyServeState());

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunnerForNewTasks(['m1']),
      undefined,
      reservationRepository,
    );

    expect(reservationRepository.state.recentNewTaskCreatedAtIso).toHaveLength(
      1,
    );
    expect(
      Date.parse(reservationRepository.state.recentNewTaskCreatedAtIso[0]),
    ).toBeGreaterThan(0);
  });

  it('keeps reservations written by another writer during the run', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures(
      [newTaskMessage('m1'), newTaskMessage('m2')],
      5,
    );
    const reservationRepository =
      inMemoryServeStateRepository(emptyServeState());
    const externallyAddedReservation = new Date().toISOString();
    const commandRunner = commandRunnerForNewTasks(['m1', 'm2']);
    const runCommand = commandRunner.runCommand.getMockImplementation();
    if (!runCommand)
      throw new Error('command runner implementation is missing');
    commandRunner.runCommand.mockImplementation(async (command, args) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (command === 'claude') {
        reservationRepository.update((current) => ({
          recentNewTaskCreatedAtIso: [
            ...current.recentNewTaskCreatedAtIso,
            externallyAddedReservation,
          ],
        }));
      }
      return runCommand(command, args);
    });

    await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunner,
      undefined,
      reservationRepository,
    );

    expect(reservationRepository.state.recentNewTaskCreatedAtIso).toEqual(
      expect.arrayContaining([
        externallyAddedReservation,
        expect.any(String),
        expect.any(String),
      ]),
    );
    expect(reservationRepository.state.recentNewTaskCreatedAtIso).toHaveLength(
      3,
    );
  });

  it('does not count a reservation older than ten minutes', async () => {
    const { configFilePath, messagesFilePath } = writeTokenFixtures(
      [newTaskMessage('m1')],
      1,
    );
    const reservationRepository = inMemoryServeStateRepository(
      emptyServeState(['2020-01-01T00:00:00.000Z']),
    );

    const result = await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunnerForNewTasks(['m1']),
      undefined,
      reservationRepository,
    );

    expect(result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(reservationRepository.state.recentNewTaskCreatedAtIso).toHaveLength(
      1,
    );
  });

  it('drops an expired reservation when it reserves a new slot', async () => {
    const now = Date.now();
    const expiredIso = new Date(now - 20 * 60 * 1000).toISOString();
    const recentIso1 = new Date(now - 1 * 60 * 1000).toISOString();
    const recentIso2 = new Date(now - 2 * 60 * 1000).toISOString();
    const initialReservations = [expiredIso, recentIso1, recentIso2];
    const { configFilePath, messagesFilePath } = writeTokenFixtures(
      [newTaskMessage('m1')],
      3,
    );
    const reservationRepository = inMemoryServeStateRepository(
      emptyServeState(initialReservations),
    );

    const result = await ingestInboundMessages(
      { configFilePath, projectCode: 'example', messagesFilePath },
      commandRunnerForNewTasks(['m1']),
      undefined,
      reservationRepository,
    );

    const reservations = reservationRepository.state.recentNewTaskCreatedAtIso;
    expect(result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(reservations).toHaveLength(3);
    expect(reservations).not.toContain(expiredIso);
    expect(reservations).toEqual(
      expect.arrayContaining([recentIso1, recentIso2]),
    );
    expect(
      reservations.filter(
        (reservation) => !initialReservations.includes(reservation),
      ),
    ).toHaveLength(1);
  });
});
