import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type {
  LocalCommandRunner,
  LocalCommandRunnerOptions,
} from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundSlackSourceRepository } from '../../../domain/usecases/adapter-interfaces/InboundSlackSourceRepository';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { SlackRawMessage } from '../../../domain/services/inboundMessage/inboundSlackMessage';
import { inboundMessageKeyOf } from '../../../domain/services/inboundMessage/inboundTaskComment';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import type { InboundNextActionRepository } from '../../../domain/usecases/adapter-interfaces/InboundNextActionRepository';
import { InboundMessageStatusWakeUseCase } from '../../../domain/usecases/InboundMessageStatusWakeUseCase';
import {
  inboundOutcomeRecorderOf,
  persistInboundRecords,
  persistInboundIngestRecords,
  runIngestSlackInboundMessages,
} from './inboundOperations';
import * as processInboundModule from '../../../domain/usecases/ProcessInboundMessagesUseCase';

jest.mock('../../repositories/GitHubSearchPacer', () => {
  const actual = jest.requireActual<
    typeof import('../../repositories/GitHubSearchPacer')
  >('../../repositories/GitHubSearchPacer');
  return {
    ...actual,
    GitHubSearchPacer: class extends actual.GitHubSearchPacer {
      constructor() {
        super({ sleep: async () => undefined });
      }
    },
  };
});

const mockWakeRun = jest.fn<Promise<{ kind: string }>, [unknown]>(async () => ({
  kind: 'notMoved',
}));

jest.mock('../../../domain/usecases/InboundMessageStatusWakeUseCase', () => ({
  InboundMessageStatusWakeUseCase: jest.fn().mockImplementation(() => ({
    run: (params: unknown) => mockWakeRun(params),
  })),
}));

const issueUrl = 'https://github.com/example-org/example-tasks/issues/7';

type CommandRunnerMock = jest.MockedFunction<LocalCommandRunner['runCommand']>;

const postedCommentCallsOf = (runCommand: CommandRunnerMock) =>
  runCommand.mock.calls.filter(
    ([, args]) =>
      args.includes('-X') &&
      args.includes('POST') &&
      args.some((argument) => argument.endsWith('/comments')),
  );

type TestPaths = {
  root: string;
  configFilePath: string;
  stateFilePath: string;
  stateDirectoryPath: string;
  messagesFilePath: string;
};

type SlackPersistenceTestConfig = {
  inboundMessageIngest: {
    serve?: {
      stateFilePath?: string;
    };
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSlackPersistenceTestConfig = (
  value: unknown,
): value is SlackPersistenceTestConfig =>
  isRecord(value) && isRecord(value.inboundMessageIngest);

const createTestPaths = async (): Promise<TestPaths> => {
  const root = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'inbound-operations-'),
  );
  const stateDirectoryPath = path.join(root, 'state');
  const stateFilePath = path.join(root, 'processed.json');
  const configFilePath = path.join(root, 'config.yaml');
  const messagesFilePath = path.join(root, 'messages.json');
  const criteriaFilePath = path.join(root, 'criteria.txt');
  const rulesFilePath = path.join(root, 'rules.txt');
  const tokenListJsonPath = path.join(root, 'tokens.json');
  await fs.promises.mkdir(stateDirectoryPath, { recursive: true });
  await fs.promises.writeFile(criteriaFilePath, 'Neutral criteria.');
  await fs.promises.writeFile(rulesFilePath, 'Neutral rules.');
  await fs.promises.writeFile(
    tokenListJsonPath,
    JSON.stringify([{ name: 'test', token: 'TRIAGE-OAUTH-TOKEN' }]),
  );
  await fs.promises.writeFile(
    configFilePath,
    YAML.stringify({
      claudeCodeOauthTokenListJsonPath: tokenListJsonPath,
      manager: 'HiromiShikata',
      inboundMessageIngest: {
        stateFilePath,
        stateDirectoryPath,
        triage: { model: 'claude-haiku-5-5' },
        opusCheck: { model: 'claude-opus-5-5', rulesFilePath },
        slack: {
          botTokenFilePath: path.join(root, 'slack-token'),
          botUserId: 'U0EXAMPLE',
          channelTypes: ['private_channel'],
        },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            taskRepository: 'example-org/example-tasks',
            criteriaFilePath,
            skipLabelIds: [],
            newTaskLabelNames: ['inbound-message'],
          },
        ],
      },
    }),
  );
  return {
    root,
    configFilePath,
    stateFilePath,
    stateDirectoryPath,
    messagesFilePath,
  };
};

const slackMessage: SlackRawMessage = {
  ts: '1797175800.000000',
  text: 'Please review this existing matter, ID: 123456',
  user: 'U1EXAMPLE',
};

const createSlackSource = (): InboundSlackSourceRepository => ({
  listMemberChannelIds: async () => ['C1EXAMPLE'],
  readChannelHistorySince: async () => [slackMessage],
});

const createCommandRunner = (
  claudeResult = JSON.stringify({
    judgements: [
      {
        messageId: 'C1EXAMPLE/1797175800.000000',
        category: 'action',
        candidateIssueUrl: issueUrl,
      },
    ],
  }),
) => {
  const runCommand = jest.fn(
    async (
      program: string,
      args: string[],
      options?: LocalCommandRunnerOptions,
    ) => {
      void options;
      if (
        program === 'gh' &&
        args[0] === 'api' &&
        args[1]?.startsWith('repos/') &&
        args[1].includes('/issues?state=open')
      ) {
        return { stdout: '[]', stderr: '', exitCode: 0 };
      }
      if (
        program === 'gh' &&
        args[0] === 'api' &&
        args.includes('search/issues')
      ) {
        const query = args.find((argument) => argument.startsWith('q=')) ?? '';
        return {
          stdout: query.includes('123456')
            ? JSON.stringify({
                total_count: 1,
                items: [
                  {
                    html_url: issueUrl,
                    title: 'Existing task',
                    body: 'Matter ID: 123456',
                  },
                ],
              })
            : JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (program === 'claude') {
        return {
          stdout: JSON.stringify({
            result: claudeResult,
            usage: { input_tokens: 4, output_tokens: 2 },
          }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (
        program === 'gh' &&
        args[0] === 'api' &&
        args[1] === 'repos/example-org/example-tasks/issues/7'
      ) {
        return {
          stdout: JSON.stringify({ title: 'Existing task', body: '' }),
          stderr: '',
          exitCode: 0,
        };
      }
      if (
        program === 'gh' &&
        args[0] === 'api' &&
        args.some(
          (argument) =>
            argument === 'repos/example-org/example-tasks/issues/7/comments',
        )
      ) {
        return { stdout: '[]', stderr: '', exitCode: 0 };
      }
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      throw new Error(`unexpected command: ${program} ${args.join(' ')}`);
    },
  );
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  return { runner, runCommand };
};

const readJson = async (filePath: string): Promise<unknown> =>
  JSON.parse(await fs.promises.readFile(filePath, 'utf8'));

const EXISTING_CHANNEL_CURSOR = '1797174000';

const emptyNextActionRepository: InboundNextActionRepository = {
  clearNextActionIfSet: async () => false,
  findIssueUrlsWithNextActionSet: async () => [],
};

const seedSlackCursors = async (
  paths: TestPaths,
  cursors: Record<string, string>,
): Promise<void> =>
  fs.promises.writeFile(
    path.join(paths.stateDirectoryPath, 'slack-cursors.json'),
    JSON.stringify(cursors),
  );

const reservationsOf = (value: unknown): string[] => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('recentNewTaskCreatedAtIso' in value) ||
    !Array.isArray(value.recentNewTaskCreatedAtIso) ||
    !value.recentNewTaskCreatedAtIso.every((item) => typeof item === 'string')
  )
    throw new Error('unexpected new-task reservation state shape');
  return value.recentNewTaskCreatedAtIso;
};

const isIssueUrlRecord = (value: unknown): value is { issueUrl: string } =>
  typeof value === 'object' &&
  value !== null &&
  'issueUrl' in value &&
  typeof value.issueUrl === 'string';

const recordsWithIssueUrls = (
  value: unknown,
): { records: Array<{ issueUrl: string; message?: InboundMessage }> } => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('records' in value) ||
    !Array.isArray(value.records) ||
    !value.records.every(isIssueUrlRecord)
  )
    throw new Error('unexpected triage log shape');
  return { records: value.records };
};

const pendingWithIssueUrls = (
  value: unknown,
): {
  pending: Array<{
    issueUrl: string;
    messageSource?: { channel: string; messageId: string };
  }>;
} => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('pending' in value) ||
    !Array.isArray(value.pending) ||
    !value.pending.every(isIssueUrlRecord)
  )
    throw new Error('unexpected wake state shape');
  return { pending: value.pending };
};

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

describe('runIngestSlackInboundMessages persistence', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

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
      const paths = await createTestPaths();
      const config: unknown = YAML.parse(
        await fs.promises.readFile(paths.configFilePath, 'utf8'),
      );
      if (!isRecord(config) || !isRecord(config.inboundMessageIngest))
        throw new Error('inboundMessageIngest config is missing');
      const inboundMessageIngest = config.inboundMessageIngest;
      inboundMessageIngest.serve = {
        gmail: {
          mailboxAddress: 'mailbox-placeholder@example.com',
          ...(forwardingAddresses.length === 0 ? {} : { forwardingAddresses }),
        },
      };
      await fs.promises.writeFile(paths.configFilePath, YAML.stringify(config));

      let ownMailboxAddresses: readonly string[] | undefined;
      const processSpy = jest
        .spyOn(processInboundModule, 'ProcessInboundMessagesUseCase')
        .mockImplementation((dependencies) => {
          ownMailboxAddresses = dependencies.ownMailboxAddresses;
          throw new Error('captured use case dependencies');
        });
      const { runner } = createCommandRunner();

      await expect(
        runIngestSlackInboundMessages(
          {
            configFilePath: paths.configFilePath,
            projectCode: 'example',
            dryRun: true,
            nowIso: '2026-12-13T16:00:00.000Z',
          },
          {
            commandRunner: runner,
            slackSource: createSlackSource(),
            nextActionRepository: emptyNextActionRepository,
          },
        ),
      ).rejects.toThrow('captured use case dependencies');

      expect(ownMailboxAddresses).toEqual(expected);
      processSpy.mockRestore();
    },
  );

  test('does not persist processed keys when inbound record persistence fails', async () => {
    const paths = await createTestPaths();
    await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
    const { runner, runCommand } = createCommandRunner();
    const originalRename =
      jest.requireActual<typeof import('fs')>('fs').promises.rename;
    const rename = jest
      .spyOn(fs.promises, 'rename')
      .mockImplementation(async (source, destination) => {
        if (
          destination ===
          path.join(paths.stateDirectoryPath, 'wake-pending.json')
        )
          throw new Error('wake-pending persistence failed');
        return originalRename(source, destination);
      });

    await expect(
      runIngestSlackInboundMessages(
        {
          configFilePath: paths.configFilePath,
          projectCode: 'example',
          dryRun: false,
          nowIso: '2026-12-13T16:00:00.000Z',
        },
        {
          commandRunner: runner,
          slackSource: createSlackSource(),
          nextActionRepository: emptyNextActionRepository,
        },
      ),
    ).rejects.toThrow('wake-pending persistence failed');

    expect(await readJson(paths.stateFilePath)).toEqual({
      processedMessageKeys: [
        'inbound-body-commented:slack:C1EXAMPLE/1797175800.000000:https://github.com/example-org/example-tasks/issues/7',
      ],
    });
    rename.mockRestore();

    const secondRun = await runIngestSlackInboundMessages(
      {
        configFilePath: paths.configFilePath,
        projectCode: 'example',
        dryRun: false,
        nowIso: '2026-12-13T16:01:00.000Z',
      },
      {
        commandRunner: runner,
        slackSource: createSlackSource(),
        nextActionRepository: emptyNextActionRepository,
      },
    );

    expect(secondRun.outcomes).toHaveLength(1);
    expect(await readJson(paths.stateFilePath)).toEqual({
      processedMessageKeys: [
        'inbound-body-commented:slack:C1EXAMPLE/1797175800.000000:https://github.com/example-org/example-tasks/issues/7',
        'slack:C1EXAMPLE/1797175800.000000',
      ],
    });
    expect(postedCommentCallsOf(runCommand)).toHaveLength(1);
  });

  test('does not duplicate triage or wake records when processed-key flush fails', async () => {
    const paths = await createTestPaths();
    await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
    const { runner, runCommand } = createCommandRunner();
    const originalRename =
      jest.requireActual<typeof import('fs')>('fs').promises.rename;
    let shouldFailProcessedStateFlush = true;
    const rename = jest
      .spyOn(fs.promises, 'rename')
      .mockImplementation(async (source, destination) => {
        if (
          shouldFailProcessedStateFlush &&
          destination === paths.stateFilePath
        ) {
          shouldFailProcessedStateFlush = false;
          throw new Error('processed-key persistence failed');
        }
        return originalRename.call(fs.promises, source, destination);
      });

    await expect(
      runIngestSlackInboundMessages(
        {
          configFilePath: paths.configFilePath,
          projectCode: 'example',
          dryRun: false,
          nowIso: '2026-12-13T16:00:00.000Z',
        },
        {
          commandRunner: runner,
          slackSource: createSlackSource(),
          nextActionRepository: emptyNextActionRepository,
        },
      ),
    ).rejects.toThrow('processed-key persistence failed');

    rename.mockRestore();
    const secondRun = await runIngestSlackInboundMessages(
      {
        configFilePath: paths.configFilePath,
        projectCode: 'example',
        dryRun: false,
        nowIso: '2026-12-13T16:01:00.000Z',
      },
      {
        commandRunner: runner,
        slackSource: createSlackSource(),
        nextActionRepository: emptyNextActionRepository,
      },
    );

    expect(secondRun.outcomes).toEqual([]);
    const triageRecords = recordsWithIssueUrls(
      await readJson(path.join(paths.stateDirectoryPath, 'triage-log.json')),
    ).records;
    const triageRecordsForMessage = triageRecords.filter(
      (record) =>
        record.issueUrl === issueUrl &&
        record.message !== undefined &&
        inboundMessageKeyOf(record.message) ===
          'slack:C1EXAMPLE/1797175800.000000',
    );

    const wakeEntries = pendingWithIssueUrls(
      await readJson(path.join(paths.stateDirectoryPath, 'wake-pending.json')),
    ).pending;
    const wakeEntriesForMessage = wakeEntries.filter(
      (entry) =>
        entry.issueUrl === issueUrl &&
        `${entry.messageSource?.channel}:${entry.messageSource?.messageId}` ===
          'slack:C1EXAMPLE/1797175800.000000',
    );
    expect({
      triageRecordsForMessage: triageRecordsForMessage.length,
      wakeEntriesForMessage: wakeEntriesForMessage.length,
    }).toEqual({
      triageRecordsForMessage: 1,
      wakeEntriesForMessage: 1,
    });
    expect(postedCommentCallsOf(runCommand)).toHaveLength(1);
  });

  test('recovers processed keys after persistence succeeds but cursor writing fails', async () => {
    const paths = await createTestPaths();
    await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
    const { runner, runCommand } = createCommandRunner();
    const originalRename =
      jest.requireActual<typeof import('fs')>('fs').promises.rename;
    const rename = jest
      .spyOn(fs.promises, 'rename')
      .mockImplementation(async (source, destination) => {
        if (
          destination ===
          path.join(paths.stateDirectoryPath, 'slack-cursors.json')
        )
          throw new Error('cursor persistence failed');
        return originalRename.call(fs.promises, source, destination);
      });

    await expect(
      runIngestSlackInboundMessages(
        {
          configFilePath: paths.configFilePath,
          projectCode: 'example',
          dryRun: false,
          nowIso: '2026-12-13T16:00:00.000Z',
        },
        {
          commandRunner: runner,
          slackSource: createSlackSource(),
          nextActionRepository: emptyNextActionRepository,
        },
      ),
    ).rejects.toThrow('cursor persistence failed');

    rename.mockRestore();
    const secondRun = await runIngestSlackInboundMessages(
      {
        configFilePath: paths.configFilePath,
        projectCode: 'example',
        dryRun: false,
        nowIso: '2026-12-13T16:01:00.000Z',
      },
      {
        commandRunner: runner,
        slackSource: createSlackSource(),
        nextActionRepository: emptyNextActionRepository,
      },
    );

    expect(secondRun.outcomes).toEqual([]);
    expect(postedCommentCallsOf(runCommand)).toHaveLength(1);
  });

  test.each([
    { name: 'non-dry run persists processed Slack state', dryRun: false },
    { name: 'dry run does not persist Slack state', dryRun: true },
  ])('$name', async ({ dryRun }) => {
    const paths = await createTestPaths();
    await seedSlackCursors(paths, {
      C1EXAMPLE: EXISTING_CHANNEL_CURSOR,
    });
    const { runner, runCommand } = createCommandRunner();
    const result = await runIngestSlackInboundMessages(
      {
        configFilePath: paths.configFilePath,
        projectCode: 'example',
        dryRun,
        nowIso: '2026-12-13T16:00:00.000Z',
      },
      {
        commandRunner: runner,
        slackSource: createSlackSource(),
        nextActionRepository: emptyNextActionRepository,
      },
    );

    expect(result.entries).toBe(1);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'slack:C1EXAMPLE/1797175800.000000',
        outcome: 'actionOnExistingTask',
        issueUrl,
      },
    ]);
    expect(
      runCommand.mock.calls.filter(([program]) => program === 'claude'),
    ).toHaveLength(1);
    const claudeCall = runCommand.mock.calls.find(
      ([program]) => program === 'claude',
    );
    expect(claudeCall?.[2]).toEqual(
      expect.objectContaining({
        env: { CLAUDE_CODE_OAUTH_TOKEN: 'TRIAGE-OAUTH-TOKEN' },
      }),
    );
    expect(postedCommentCallsOf(runCommand)).toHaveLength(dryRun ? 0 : 1);

    const stateFileExists = fs.existsSync(paths.stateFilePath);
    const triageLogPath = path.join(
      paths.stateDirectoryPath,
      'triage-log.json',
    );
    const wakePendingPath = path.join(
      paths.stateDirectoryPath,
      'wake-pending.json',
    );
    const cursorPath = path.join(
      paths.stateDirectoryPath,
      'slack-cursors.json',
    );
    if (dryRun) {
      expect(stateFileExists).toBe(false);
      expect(fs.existsSync(triageLogPath)).toBe(false);
      expect(fs.existsSync(wakePendingPath)).toBe(false);
      expect(await readJson(cursorPath)).toEqual({
        C1EXAMPLE: EXISTING_CHANNEL_CURSOR,
      });
      expect(result.intendedActions).toEqual([`commentOnTask ${issueUrl}`]);
      return;
    }

    expect(stateFileExists).toBe(true);
    expect(await readJson(paths.stateFilePath)).toEqual({
      processedMessageKeys: [
        'inbound-body-commented:slack:C1EXAMPLE/1797175800.000000:https://github.com/example-org/example-tasks/issues/7',
        inboundMessageKeyOf({
          messageId: 'C1EXAMPLE/1797175800.000000',
          channel: 'slack',
          conversationId: 'C1EXAMPLE/1797175800.000000',
          senderAddress: 'slack:U1EXAMPLE',
          sentAtIso: '2026-12-13T15:30:00.000Z',
          subject: 'Please review this existing matter',
          body: 'Please review this existing matter',
          labelIds: [],
          isSentByMailbox: false,
          senderDisplayName: null,
        }),
      ],
    });
    expect(await readJson(triageLogPath)).toEqual({
      records: [expect.objectContaining({ category: 'action', issueUrl })],
    });
    expect(await readJson(wakePendingPath)).toEqual({
      pending: [
        {
          issueUrl,
          recordedAtIso: '2026-12-13T16:00:00.000Z',
          reason: 'actionOnExistingTask',
          messageSource: {
            channel: 'slack',
            messageId: 'C1EXAMPLE/1797175800.000000',
            sentAtIso: '2026-12-13T15:30:00.000Z',
          },
        },
      ],
    });
    expect(await readJson(cursorPath)).toEqual({
      C1EXAMPLE: '1797175800.000000',
    });

    const secondRun = await runIngestSlackInboundMessages(
      {
        configFilePath: paths.configFilePath,
        projectCode: 'example',
        dryRun: false,
        nowIso: '2026-12-13T16:01:00.000Z',
      },
      {
        commandRunner: runner,
        slackSource: createSlackSource(),
        nextActionRepository: emptyNextActionRepository,
      },
    );
    expect(secondRun.outcomes).toEqual([]);
    expect(
      runCommand.mock.calls.filter(([program]) => program === 'claude'),
    ).toHaveLength(1);
    expect(postedCommentCallsOf(runCommand)).toHaveLength(1);
  });
});

test('does not advance the Slack cursor when strict triage parsing fails', async () => {
  const paths = await createTestPaths();
  await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
  const { runner, runCommand } = createCommandRunner('not a strict JSON array');

  const firstRun = await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso: '2026-12-13T16:00:00.000Z',
    },
    {
      commandRunner: runner,
      slackSource: createSlackSource(),
      nextActionRepository: emptyNextActionRepository,
    },
  );
  expect(firstRun.outcomes[0]?.outcome).toBe('unjudged');
  const cursorPath = path.join(paths.stateDirectoryPath, 'slack-cursors.json');
  expect(fs.existsSync(cursorPath) ? await readJson(cursorPath) : {}).toEqual({
    C1EXAMPLE: '1797174000',
  });

  const secondRun = await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso: '2026-12-13T16:01:00.000Z',
    },
    {
      commandRunner: runner,
      slackSource: createSlackSource(),
      nextActionRepository: emptyNextActionRepository,
    },
  );
  expect(secondRun.outcomes[0]?.outcome).toBe('unjudged');
  expect(
    runCommand.mock.calls.filter(([program]) => program === 'claude'),
  ).toHaveLength(4);
  expect(await readJson(cursorPath)).toEqual({
    C1EXAMPLE: '1797174000',
  });
});

test('reuses the existing channel cursor when a message fails', async () => {
  const paths = await createTestPaths();
  await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
  const base = createCommandRunner();
  let claudeCallCount = 0;
  const runCommand = jest.fn(async (program: string, args: string[]) => {
    if (isBoardRecentItemsCall(args)) return boardEmptyResult;
    if (program === 'claude') claudeCallCount += 1;
    if (program === 'claude' && claudeCallCount <= 2)
      return {
        stdout: JSON.stringify({
          result: 'not a strict JSON array',
          usage: { input_tokens: 4, output_tokens: 2 },
        }),
        stderr: '',
        exitCode: 0,
      };
    return base.runCommand(program, args);
  });
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  const source = {
    listMemberChannelIds: jest.fn(async () => ['C1EXAMPLE']),
    readChannelHistorySince: jest.fn(async () => [slackMessage]),
  };

  const firstRun = await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso: '2026-12-13T16:00:00.000Z',
    },
    {
      commandRunner: runner,
      slackSource: source,
      nextActionRepository: emptyNextActionRepository,
    },
  );
  expect(firstRun.outcomes).toEqual([
    {
      messageKey: 'slack:C1EXAMPLE/1797175800.000000',
      outcome: 'unjudged',
      reason: 'triage returned no judgement for this message',
    },
  ]);
  const cursorPath = path.join(paths.stateDirectoryPath, 'slack-cursors.json');
  expect(await readJson(cursorPath)).toEqual({
    C1EXAMPLE: '1797174000',
  });

  const secondRun = await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso: '2026-12-13T19:00:00.000Z',
    },
    {
      commandRunner: runner,
      slackSource: source,
      nextActionRepository: emptyNextActionRepository,
    },
  );

  expect(source.readChannelHistorySince).toHaveBeenNthCalledWith(
    1,
    'C1EXAMPLE',
    '1797174000',
  );
  expect(source.readChannelHistorySince).toHaveBeenNthCalledWith(
    2,
    'C1EXAMPLE',
    '1797174000',
  );
  expect(secondRun.outcomes).toEqual([
    {
      messageKey: 'slack:C1EXAMPLE/1797175800.000000',
      outcome: 'actionOnExistingTask',
      issueUrl,
    },
  ]);
  expect(claudeCallCount).toBe(3);
  expect(await readJson(cursorPath)).toEqual({
    C1EXAMPLE: '1797175800.000000',
  });
});

test('persists the first-run baseline at now when a channel has no messages', async () => {
  const paths = await createTestPaths();
  const { runner } = createCommandRunner();
  await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso: '2026-12-13T16:00:00.000Z',
    },
    {
      commandRunner: runner,
      slackSource: {
        listMemberChannelIds: async () => ['C1EXAMPLE'],
        readChannelHistorySince: async () => [],
      },
      nextActionRepository: emptyNextActionRepository,
    },
  );
  expect(
    await readJson(path.join(paths.stateDirectoryPath, 'slack-cursors.json')),
  ).toEqual({ C1EXAMPLE: '1797177600' });
});

test('processes successful Slack channels and preserves the failing channel cursor', async () => {
  const paths = await createTestPaths();
  const nowIso = '2026-12-13T16:00:00.000Z';
  const firstRunBaselineSeconds = Math.floor(Date.parse(nowIso) / 1000);
  const messageTimestamp = `${firstRunBaselineSeconds + 1}.000000`;
  const message: SlackRawMessage = { ...slackMessage, ts: messageTimestamp };
  const { runner } = createCommandRunner(
    JSON.stringify({
      judgements: [
        {
          messageId: `C2EXAMPLE/${messageTimestamp}`,
          category: 'ignore',
          candidateIssueUrl: null,
        },
      ],
    }),
  );
  const result = await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso,
    },
    {
      commandRunner: runner,
      slackSource: {
        listMemberChannelIds: async () => ['C1EXAMPLE', 'C2EXAMPLE'],
        readChannelHistorySince: async (channelId) => {
          if (channelId === 'C1EXAMPLE')
            throw new Error('C1 history unavailable');
          return [message];
        },
      },
      nextActionRepository: emptyNextActionRepository,
    },
  );
  expect(result.entries).toBe(1);
  expect(result.channelFailures).toEqual([
    { channelId: 'C1EXAMPLE', reason: 'C1 history unavailable' },
  ]);
  expect(
    await readJson(path.join(paths.stateDirectoryPath, 'slack-cursors.json')),
  ).toEqual({
    C1EXAMPLE: String(firstRunBaselineSeconds),
    C2EXAMPLE: messageTimestamp,
  });
});

test('advances the Slack cursor for an ignored message', async () => {
  const paths = await createTestPaths();
  await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
  const { runner } = createCommandRunner(
    JSON.stringify({
      judgements: [
        {
          messageId: 'C1EXAMPLE/1797175800.000000',
          category: 'ignore',
          candidateIssueUrl: null,
        },
      ],
    }),
  );
  await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso: '2026-12-13T16:00:00.000Z',
    },
    {
      commandRunner: runner,
      slackSource: createSlackSource(),
      nextActionRepository: emptyNextActionRepository,
    },
  );
  expect(
    await readJson(path.join(paths.stateDirectoryPath, 'slack-cursors.json')),
  ).toEqual({
    C1EXAMPLE: '1797175800.000000',
  });
});

test('AC-J a Slack run that would create more than 5 new tasks in 10 minutes creates 5 and reports the rest as rateLimited, with reservations persisted', async () => {
  const paths = await createTestPaths();
  const parsedConfig: unknown = YAML.parse(
    await fs.promises.readFile(paths.configFilePath, 'utf8'),
  );
  if (!isSlackPersistenceTestConfig(parsedConfig)) {
    throw new Error('test config must have an inboundMessageIngest section');
  }
  const config = parsedConfig;
  config.inboundMessageIngest.serve = {
    stateFilePath: path.join(paths.root, 'serve-state.json'),
  };
  await fs.promises.writeFile(paths.configFilePath, YAML.stringify(config));
  await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
  const messages: SlackRawMessage[] = Array.from({ length: 7 }, (_, index) => ({
    ts: `${1797175801 + index}.000000`,
    text: `Please review new matter ${index + 1}`,
    user: 'U1EXAMPLE',
  }));
  const createdIssueUrls: string[] = [];
  const runCommand = jest.fn(async (program: string, args: string[]) => {
    if (isBoardRecentItemsCall(args)) return boardEmptyResult;
    if (program === 'claude')
      return {
        stdout: JSON.stringify({
          result: JSON.stringify({
            judgements: messages.map((message) => ({
              messageId: `C1EXAMPLE/${message.ts}`,
              category: 'action',
              candidateIssueUrl: 'new',
            })),
          }),
          usage: { input_tokens: 4, output_tokens: 2 },
        }),
        stderr: '',
        exitCode: 0,
      };
    if (
      program === 'gh' &&
      args[0] === 'api' &&
      args[3] === 'repos/example-org/example-tasks/issues'
    ) {
      const issueUrl = `https://github.com/example-org/example-tasks/issues/${100 + createdIssueUrls.length + 1}`;
      createdIssueUrls.push(issueUrl);
      return {
        stdout: JSON.stringify({ html_url: issueUrl }),
        stderr: '',
        exitCode: 0,
      };
    }
    if (
      program === 'gh' &&
      args[0] === 'api' &&
      args[1]?.startsWith('repos/') &&
      args[1].includes('/issues?state=open')
    )
      return { stdout: '[]', stderr: '', exitCode: 0 };
    if (program === 'gh' && args.includes('search/issues'))
      return {
        stdout: JSON.stringify({ total_count: 0, items: [] }),
        stderr: '',
        exitCode: 0,
      };
    return { stdout: '{}', stderr: '', exitCode: 0 };
  });
  const result = await runIngestSlackInboundMessages(
    {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      dryRun: false,
      nowIso: '2026-12-13T16:00:00.000Z',
    },
    {
      commandRunner: { runCommand, spawnInteractive: () => undefined },
      slackSource: {
        listMemberChannelIds: async () => ['C1EXAMPLE'],
        readChannelHistorySince: async () => messages,
      },
      nextActionRepository: emptyNextActionRepository,
    },
  );

  const outcomeKinds = result.outcomes.map((outcome) => outcome.outcome);
  expect(outcomeKinds.filter((kind) => kind === 'taskCreated')).toHaveLength(5);
  expect(outcomeKinds.filter((kind) => kind === 'rateLimited')).toHaveLength(2);
  expect(createdIssueUrls).toHaveLength(5);
  expect(
    reservationsOf(await readJson(path.join(paths.root, 'serve-state.json'))),
  ).toEqual(Array(5).fill('2026-12-13T16:00:00.000Z'));
});

test('keeps a rate-limited Slack message unread for the next poll', async () => {
  const paths = await createTestPaths();
  await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
  const messages: SlackRawMessage[] = Array.from({ length: 7 }, (_, index) => ({
    ts: `${1797175801 + index}.000000`,
    text: `Please review rate-limited matter ${index + 1}`,
    user: 'U1EXAMPLE',
  }));
  const runCommand = jest.fn(async (program: string, args: string[]) => {
    if (isBoardRecentItemsCall(args)) return boardEmptyResult;
    if (program === 'claude')
      return {
        stdout: JSON.stringify({
          result: JSON.stringify({
            judgements: messages.map((message) => ({
              messageId: `C1EXAMPLE/${message.ts}`,
              category: 'action',
              candidateIssueUrl: 'new',
            })),
          }),
          usage: { input_tokens: 4, output_tokens: 2 },
        }),
        stderr: '',
        exitCode: 0,
      };
    if (
      program === 'gh' &&
      args[0] === 'api' &&
      args[3] === 'repos/example-org/example-tasks/issues'
    )
      return {
        stdout: JSON.stringify({ html_url: issueUrl }),
        stderr: '',
        exitCode: 0,
      };
    if (
      program === 'gh' &&
      args[0] === 'api' &&
      args[1]?.startsWith('repos/') &&
      args[1].includes('/issues?state=open')
    )
      return { stdout: '[]', stderr: '', exitCode: 0 };
    if (program === 'gh' && args.includes('search/issues'))
      return {
        stdout: JSON.stringify({ total_count: 0, items: [] }),
        stderr: '',
        exitCode: 0,
      };
    return { stdout: '{}', stderr: '', exitCode: 0 };
  });
  const source = {
    listMemberChannelIds: jest.fn(async () => ['C1EXAMPLE']),
    readChannelHistorySince: jest.fn(async () => messages),
  };
  const options = {
    configFilePath: paths.configFilePath,
    projectCode: 'example',
    dryRun: false,
    nowIso: '2026-12-13T16:00:00.000Z',
  };

  const firstRun = await runIngestSlackInboundMessages(options, {
    commandRunner: { runCommand, spawnInteractive: () => undefined },
    slackSource: source,
    nextActionRepository: emptyNextActionRepository,
  });

  expect(
    firstRun.outcomes.filter(({ outcome }) => outcome === 'rateLimited'),
  ).toHaveLength(2);
  expect(
    await readJson(path.join(paths.stateDirectoryPath, 'slack-cursors.json')),
  ).toEqual({
    C1EXAMPLE: messages[4]?.ts,
  });
});

describe('persistInboundIngestRecords', () => {
  it('appends triage records and wake pending entries to the state directory', async () => {
    const paths = await createTestPaths();
    const message: InboundMessage = {
      messageId: 'slack:C1EXAMPLE/1797175800.000000',
      channel: 'slack',
      conversationId: 'C1EXAMPLE/1797175800.000000',
      senderAddress: 'slack:U1EXAMPLE',
      sentAtIso: '2026-12-13T15:30:00.000Z',
      subject: 'Please review this existing matter',
      body: 'Please review this existing matter',
      labelIds: [],
      isSentByMailbox: false,
      senderDisplayName: null,
    };
    await fs.promises.writeFile(
      paths.messagesFilePath,
      JSON.stringify([message]),
    );
    const outcome: InboundMessageOutcome = {
      messageKey: inboundMessageKeyOf(message),
      outcome: 'actionOnExistingTask',
      issueUrl,
    };

    await persistInboundIngestRecords({
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      messagesFilePath: paths.messagesFilePath,
      outcomes: [outcome],
      nowIso: '2026-12-13T16:00:00.000Z',
    });

    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'triage-log.json')),
    ).toEqual({
      records: [expect.objectContaining({ category: 'action', issueUrl })],
    });
    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'wake-pending.json')),
    ).toEqual({
      pending: [
        {
          issueUrl,
          recordedAtIso: '2026-12-13T16:00:00.000Z',
          reason: 'actionOnExistingTask',
          messageSource: {
            channel: 'slack',
            messageId: 'slack:C1EXAMPLE/1797175800.000000',
            sentAtIso: '2026-12-13T15:30:00.000Z',
          },
        },
      ],
    });
  });

  it('does not duplicate a marked record or wake entry when persistence is retried', async () => {
    const paths = await createTestPaths();
    const message: InboundMessage = {
      messageId: 'slack:C1EXAMPLE/1797175800.000000',
      channel: 'slack',
      conversationId: 'C1EXAMPLE/1797175800.000000',
      senderAddress: 'slack:U1EXAMPLE',
      sentAtIso: '2026-12-13T15:30:00.000Z',
      subject: 'Please review this existing matter',
      body: 'Please review this existing matter',
      labelIds: [],
      isSentByMailbox: false,
      senderDisplayName: null,
    };
    await fs.promises.writeFile(
      paths.messagesFilePath,
      JSON.stringify([message]),
    );
    const outcome: InboundMessageOutcome = {
      messageKey: inboundMessageKeyOf(message),
      outcome: 'actionOnExistingTask',
      issueUrl,
    };
    const retryInput = {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      messagesFilePath: paths.messagesFilePath,
      outcomes: [outcome],
      nowIso: '2026-12-13T16:00:00.000Z',
      mayAlreadyBeRecorded: true,
    };

    const normalInput = {
      ...retryInput,
      mayAlreadyBeRecorded: false,
    };
    await persistInboundIngestRecords(normalInput);
    await persistInboundIngestRecords(retryInput);

    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'triage-log.json')),
    ).toEqual({ records: [expect.anything()] });
    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'wake-pending.json')),
    ).toEqual({ pending: [expect.anything()] });
  });

  it('writes a marked record and wake entry when no prior record exists', async () => {
    const paths = await createTestPaths();
    const message: InboundMessage = {
      messageId: 'slack:C1EXAMPLE/1797175801.000000',
      channel: 'slack',
      conversationId: 'C1EXAMPLE/1797175801.000000',
      senderAddress: 'slack:U1EXAMPLE',
      sentAtIso: '2026-12-13T15:30:00.000Z',
      subject: 'Please review this new matter',
      body: 'Please review this new matter',
      labelIds: [],
      isSentByMailbox: false,
      senderDisplayName: null,
    };
    await fs.promises.writeFile(
      paths.messagesFilePath,
      JSON.stringify([message]),
    );
    const outcome: InboundMessageOutcome = {
      messageKey: inboundMessageKeyOf(message),
      outcome: 'actionOnExistingTask',
      issueUrl,
    };
    const retryInput = {
      configFilePath: paths.configFilePath,
      projectCode: 'example',
      messagesFilePath: paths.messagesFilePath,
      outcomes: [outcome],
      nowIso: '2026-12-13T16:00:00.000Z',
      mayAlreadyBeRecorded: true,
    };

    await persistInboundIngestRecords(retryInput);

    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'triage-log.json')),
    ).toEqual({ records: [expect.anything()] });
    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'wake-pending.json')),
    ).toEqual({ pending: [expect.anything()] });
  });
});

describe('persistInboundRecords', () => {
  it('writes terminal triage records and only wakeable records', async () => {
    const paths = await createTestPaths();
    const messages = [
      'task-created',
      'existing-task',
      'operation-result',
      'ignored',
      'thread-matched',
      'failed',
    ].map((id) => ({
      messageId: id,
      channel: 'slack' as const,
      conversationId: id,
      senderAddress: 'slack:U1EXAMPLE',
      sentAtIso: '2026-12-13T15:30:00.000Z',
      subject: id,
      body: id,
      labelIds: [],
      isSentByMailbox: false,
      senderDisplayName: null,
    }));
    const issueUrls = messages.map(
      (_, index) =>
        `https://github.com/example-org/example-tasks/issues/${index + 1}`,
    );
    const outcomes: InboundMessageOutcome[] = [
      {
        messageKey: inboundMessageKeyOf(messages[0]),
        outcome: 'taskCreated',
        issueUrl: issueUrls[0],
      },
      {
        messageKey: inboundMessageKeyOf(messages[1]),
        outcome: 'actionOnExistingTask',
        issueUrl: issueUrls[1],
      },
      {
        messageKey: inboundMessageKeyOf(messages[2]),
        outcome: 'recorded',
        issueUrl: issueUrls[2],
      },
      { messageKey: inboundMessageKeyOf(messages[3]), outcome: 'ignored' },
      {
        messageKey: inboundMessageKeyOf(messages[4]),
        outcome: 'threadMatchedWoken',
        issueUrl: issueUrls[4],
        createdTask: false,
      },
      {
        messageKey: inboundMessageKeyOf(messages[5]),
        outcome: 'failed',
        reason: 'triage failed',
      },
    ];
    const recordedAtIso = '2026-12-13T16:00:00.000Z';

    await persistInboundRecords({
      stateDirectoryPath: paths.stateDirectoryPath,
      messages,
      outcomes,
      nowIso: recordedAtIso,
    });

    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'triage-log.json')),
    ).toEqual({
      records: [
        expect.objectContaining({ category: 'action', issueUrl: issueUrls[0] }),
        expect.objectContaining({ category: 'action', issueUrl: issueUrls[1] }),
        expect.objectContaining({ category: 'record', issueUrl: issueUrls[2] }),
        expect.objectContaining({ category: 'ignore', issueUrl: null }),
        expect.objectContaining({ category: 'action', issueUrl: issueUrls[4] }),
      ],
    });
    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'wake-pending.json')),
    ).toEqual({
      pending: [
        {
          issueUrl: issueUrls[1],
          recordedAtIso,
          reason: 'actionOnExistingTask',
          messageSource: {
            channel: 'slack',
            messageId: 'existing-task',
            sentAtIso: '2026-12-13T15:30:00.000Z',
          },
        },
        {
          issueUrl: issueUrls[4],
          recordedAtIso,
          reason: 'threadMatchedWoken',
          messageSource: {
            channel: 'slack',
            messageId: 'thread-matched',
            sentAtIso: '2026-12-13T15:30:00.000Z',
          },
        },
      ],
    });
  });

  it('keeps every record when concurrent calls persist distinct messages', async () => {
    const paths = await createTestPaths();
    const calls = Array.from({ length: 40 }, (_, index) => {
      const messageId = `concurrent-${index}`;
      const message: InboundMessage = {
        messageId,
        channel: 'slack',
        conversationId: messageId,
        senderAddress: 'slack:U1EXAMPLE',
        sentAtIso: '2026-12-13T15:30:00.000Z',
        subject: messageId,
        body: messageId,
        labelIds: [],
        isSentByMailbox: false,
        senderDisplayName: null,
      };
      const issueUrl = `https://github.com/example-org/example-tasks/issues/${index + 1}`;
      return persistInboundRecords({
        stateDirectoryPath: paths.stateDirectoryPath,
        messages: [message],
        outcomes: [
          {
            messageKey: inboundMessageKeyOf(message),
            outcome: 'actionOnExistingTask',
            issueUrl,
          },
        ],
        nowIso: '2026-12-13T16:00:00.000Z',
      });
    });

    await expect(Promise.all(calls)).resolves.toHaveLength(calls.length);

    const triageLog = recordsWithIssueUrls(
      await readJson(path.join(paths.stateDirectoryPath, 'triage-log.json')),
    );
    const wakeState = pendingWithIssueUrls(
      await readJson(path.join(paths.stateDirectoryPath, 'wake-pending.json')),
    );
    expect(triageLog.records.map((record) => record.issueUrl).sort()).toEqual(
      Array.from(
        { length: calls.length },
        (_, index) =>
          `https://github.com/example-org/example-tasks/issues/${index + 1}`,
      ).sort(),
    );
    expect(wakeState.pending.map((entry) => entry.issueUrl).sort()).toEqual(
      Array.from(
        { length: calls.length },
        (_, index) =>
          `https://github.com/example-org/example-tasks/issues/${index + 1}`,
      ).sort(),
    );
  });
});

describe('inboundOutcomeRecorderOf', () => {
  it('appends each recorded outcome once and returns only the outcomes it did not record', async () => {
    const paths = await createTestPaths();
    const message: InboundMessage = {
      messageId: 'slack:C1EXAMPLE/1797175800.000000',
      channel: 'slack',
      conversationId: 'C1EXAMPLE/1797175800.000000',
      senderAddress: 'slack:U1EXAMPLE',
      sentAtIso: '2026-12-13T15:30:00.000Z',
      subject: 'Please review this existing matter',
      body: 'Please review this existing matter',
      labelIds: [],
      isSentByMailbox: false,
      senderDisplayName: null,
    };
    const recordedOutcome: InboundMessageOutcome = {
      messageKey: inboundMessageKeyOf(message),
      outcome: 'actionOnExistingTask',
      issueUrl,
    };
    const failedOutcome: InboundMessageOutcome = {
      messageKey: 'slack:C1EXAMPLE/1797175801.000000',
      outcome: 'failed',
      reason: 'comment write failed',
    };
    const recorder = inboundOutcomeRecorderOf({
      stateDirectoryPath: paths.stateDirectoryPath,
      messages: [message],
      nowIso: '2026-12-13T16:00:00.000Z',
    });

    await recorder.recordBeforeMark([recordedOutcome]);

    expect(
      recorder.unrecordedOutcomesOf([recordedOutcome, failedOutcome]),
    ).toEqual([failedOutcome]);
    expect(
      await readJson(path.join(paths.stateDirectoryPath, 'triage-log.json')),
    ).toEqual({
      records: [expect.objectContaining({ category: 'action', issueUrl })],
    });
  });
});

describe('runIngestSlackInboundMessages status wake', () => {
  beforeEach(() => {
    mockWakeRun.mockClear();
    jest.mocked(InboundMessageStatusWakeUseCase).mockClear();
  });

  test('runs the status wake for a commented counterparty Slack message when not a dry run', async () => {
    const paths = await createTestPaths();
    await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
    const { runner } = createCommandRunner();

    await runIngestSlackInboundMessages(
      {
        configFilePath: paths.configFilePath,
        projectCode: 'example',
        dryRun: false,
        nowIso: '2026-12-13T16:00:00.000Z',
      },
      {
        commandRunner: runner,
        slackSource: createSlackSource(),
        nextActionRepository: emptyNextActionRepository,
      },
    );

    expect(InboundMessageStatusWakeUseCase).toHaveBeenCalled();
    expect(mockWakeRun).toHaveBeenCalledWith(
      expect.objectContaining({ issueUrl }),
    );
  });

  test('does not run the status wake on a dry run', async () => {
    const paths = await createTestPaths();
    await seedSlackCursors(paths, { C1EXAMPLE: EXISTING_CHANNEL_CURSOR });
    const { runner } = createCommandRunner();

    await runIngestSlackInboundMessages(
      {
        configFilePath: paths.configFilePath,
        projectCode: 'example',
        dryRun: true,
        nowIso: '2026-12-13T16:00:00.000Z',
      },
      {
        commandRunner: runner,
        slackSource: createSlackSource(),
        nextActionRepository: emptyNextActionRepository,
      },
    );

    expect(InboundMessageStatusWakeUseCase).not.toHaveBeenCalled();
    expect(mockWakeRun).not.toHaveBeenCalled();
  });
});
