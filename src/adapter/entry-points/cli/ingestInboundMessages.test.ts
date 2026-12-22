import fs from 'fs';
import os from 'os';
import path from 'path';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import type {
  InboundServeState,
  InboundServeStateRepository,
} from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import { ProcessInboundMessagesUseCase } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import { ingestInboundMessages } from './ingestInboundMessages';
import { persistInboundIngestRecords } from './inboundOperations';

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
    activity?: { command: string; domains: string[] },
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
        ...(activity === undefined
          ? []
          : [
              `  activityCommand: ${activity.command}`,
              `  activityOwnDomains: [${activity.domains.join(', ')}]`,
            ]),
        '  triage:',
        '    model: claude-haiku-5-5',
        '  projects:',
        '    - projectCode: example',
        '      taskRepository: example-owner/example-tasks',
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
    activity?: { command: string; domains: string[] },
  ) => {
    const tokenListJsonPath = path.join(directory, 'config-tokens.json');
    fs.writeFileSync(
      tokenListJsonPath,
      JSON.stringify([{ name: 'config', token: 'token-config' }]),
    );
    const fixtures = writeFixtures(messages, maxNewTasksPer10Minutes, activity);
    fs.writeFileSync(
      fixtures.configFilePath,
      `claudeCodeOauthTokenListJsonPath: ${tokenListJsonPath}\n${fs.readFileSync(fixtures.configFilePath, 'utf8')}`,
    );
    return fixtures;
  };

  it('wires activity dependencies only when configured', async () => {
    const rows = [
      { name: 'without activity configuration', activity: undefined },
      {
        name: 'with activity configuration',
        activity: { command: 'activity-log', domains: ['example.com'] },
      },
    ];
    for (const row of rows) {
      const { configFilePath, messagesFilePath } = writeTokenFixtures(
        [],
        undefined,
        row.activity,
      );
      let dependencies: unknown;
      const executeSpy = jest
        .spyOn(ProcessInboundMessagesUseCase.prototype, 'execute')
        .mockImplementation(function (this: ProcessInboundMessagesUseCase) {
          dependencies = Reflect.get(this, 'dependencies');
          return Promise.resolve({ outcomes: [], triageUsages: [] });
        });
      try {
        await ingestInboundMessages(
          { configFilePath, projectCode: 'example', messagesFilePath },
          { runCommand: jest.fn(), spawnInteractive: () => undefined },
        );
      } finally {
        executeSpy.mockRestore();
      }
      if (row.activity === undefined) {
        expect(dependencies).not.toHaveProperty('activityRepository');
        expect(dependencies).not.toHaveProperty('issueRepository');
        expect(dependencies).not.toHaveProperty('activityOwnDomains');
      } else {
        expect(dependencies).toHaveProperty('activityRepository');
        expect(dependencies).toHaveProperty('issueRepository');
        expect(dependencies).toHaveProperty(
          'activityOwnDomains',
          row.activity.domains,
        );
      }
    }
  });

  const addServeSection = (
    configFilePath: string,
    stateFilePath: string,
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
        '      mailboxAddress: user@example.com',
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

  it('persists the candidate list when retry records are written', async () => {
    const message = {
      messageId: 'm1',
      channel: 'gmail',
      conversationId: 't1',
      senderAddress: 'sender@example.com',
      sentAtIso: '2026-12-13T00:00:00Z',
      subject: 'subject',
      body: 'body',
      labelIds: [],
      isSentByMailbox: false,
    };
    const { configFilePath, messagesFilePath } = writeFixtures([message]);
    fs.writeFileSync(
      configFilePath,
      fs
        .readFileSync(configFilePath, 'utf8')
        .replace(
          'inboundMessageIngest:\n',
          `inboundMessageIngest:\n  stateDirectoryPath: ${directory}\n  opusCheck:\n    model: claude-opus-5-5\n    rulesFilePath: ${path.join(directory, 'rules.md')}\n  slack: null\n`,
        ),
    );
    fs.writeFileSync(
      configFilePath,
      fs
        .readFileSync(configFilePath, 'utf8')
        .replace(
          '      taskRepository: example-owner/example-tasks\n',
          '      taskRepository: example-owner/example-tasks\n      projectUrl: https://github.com/example-owner/example-tasks\n',
        ),
    );
    fs.writeFileSync(path.join(directory, 'rules.md'), 'rules');
    const messageKey = 'gmail:m1';
    const candidateUrls = [
      'https://github.com/example-owner/example-tasks/issues/2',
      'https://github.com/example-owner/example-tasks/issues/1',
    ];
    const options = {
      configFilePath,
      projectCode: 'example',
      messagesFilePath,
      outcomes: [
        {
          messageKey,
          outcome: 'taskCreated' as const,
          issueUrl: 'https://github.com/example-owner/example-tasks/issues/3',
        },
      ],
      nowIso: '2026-12-14T00:00:00Z',
      candidatesByMessageKey: new Map([
        [
          messageKey,
          candidateUrls.map((issueUrl) => ({
            issueUrl,
            title: `candidate ${issueUrl}`,
          })),
        ],
      ]),
    };

    await persistInboundIngestRecords(options);

    const triageLog = ((text: string): unknown => JSON.parse(text))(
      fs.readFileSync(path.join(directory, 'triage-log.json'), 'utf8'),
    );
    expect(triageLog).toEqual({
      records: [
        expect.objectContaining({
          candidates: candidateUrls.map((issueUrl): unknown =>
            expect.objectContaining({ issueUrl }),
          ),
        }),
      ],
    });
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

  const commandRunnerForNewTasks = (messageIds: string[]) => ({
    runCommand: jest.fn(async (command: string, args: string[]) => {
      if (command === 'gh' && args[0] === 'issue')
        return {
          exitCode: 0,
          stdout: 'https://github.com/example-owner/example-tasks/issues/1\n',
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
                category: 'action',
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
