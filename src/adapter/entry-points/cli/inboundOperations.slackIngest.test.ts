import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import { program } from './index';

type CommandResult = { stdout: string; stderr: string; exitCode: number };
const mockRunCommand = jest.fn<Promise<CommandResult>, [string, string[]]>();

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

jest.mock('../../repositories/NodeLocalCommandRunner', () => ({
  NodeLocalCommandRunner: jest.fn().mockImplementation(() => ({
    runCommand: mockRunCommand,
    spawnInteractive: jest.fn(),
  })),
}));

const NOW_ISO = '2026-12-14T10:00:00.000Z';
const NOW_SECONDS = Date.parse(NOW_ISO) / 1000;
const BOT_USER_ID = 'U_BOT_TEST';
const USER_ID = 'U_USER_TEST';
const OTHER_USER_ID = 'U_OTHER_TEST';
const BOT_TOKEN = 'xoxb-TEST-BOT';
const USER_TOKEN = 'xoxp-TEST-USER';
const READ_METHODS = [
  'auth.test',
  'conversations.history',
  'conversations.list',
  'search.messages',
  'users.conversations',
];

const tsAt = (secondsBeforeNow: number): string =>
  `${NOW_SECONDS - secondsBeforeNow}.000100`;

type SlackCall = {
  method: string;
  params: URLSearchParams;
  authorization: string | null;
  cookie: string | null;
};
type SlackAnswers = Record<
  string,
  (call: SlackCall) => Record<string, unknown>
>;
type CliOutput = {
  entries: number;
  outcomes: unknown[];
  intendedActions: string[];
  channelFailures: { channelId: string; reason: string }[];
  baselineIsoByChannel?: Record<string, string>;
};
type Fixture = {
  root: string;
  stateDirectoryPath: string;
  configFilePath: string;
};
type SlackConfigMode = 'null' | 'bot' | 'botAndUser';

const createdRoots: string[] = [];
let slackCalls: SlackCall[] = [];
let slackAnswers: SlackAnswers = {};
let fetchSpy: { mockRestore: () => void } | undefined;
let homedirSpy: { mockRestore: () => void } | undefined;

const ingestCommand = () => {
  const command = program.commands.find(
    (item) => item.name() === 'ingestSlackInboundMessages',
  );
  if (command === undefined)
    throw new Error('ingestSlackInboundMessages is not registered');
  return command;
};

const createFixture = (input: {
  mode: SlackConfigMode;
  cursors?: Record<string, string>;
  userTokenCookie?: string;
  workNeedGate?: boolean;
}): Fixture => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-ingest-test-'));
  createdRoots.push(root);
  const stateDirectoryPath = path.join(root, 'state');
  fs.mkdirSync(stateDirectoryPath);
  const criteriaFilePath = path.join(root, 'criteria.txt');
  const rulesFilePath = path.join(root, 'rules.txt');
  const tokenListJsonPath = path.join(root, 'triage-tokens.json');
  const botTokenFilePath = path.join(root, 'slack-bot-token');
  const userTokenFilePath = path.join(root, 'slack-user-token');
  const userTokenCookieFilePath = path.join(root, 'slack-user-cookie');
  const skillsDirectoryPath = path.join(root, 'skills');
  const configFilePath = path.join(root, 'config.yaml');
  fs.writeFileSync(criteriaFilePath, 'Neutral criteria.');
  fs.writeFileSync(rulesFilePath, 'Neutral rules.');
  if (input.workNeedGate === true) {
    fs.mkdirSync(skillsDirectoryPath);
    fs.mkdirSync(path.join(skillsDirectoryPath, 'gate-skill'));
    fs.writeFileSync(
      path.join(skillsDirectoryPath, 'gate-skill', 'SKILL.md'),
      'description: Gate duties.',
    );
  }
  fs.writeFileSync(
    tokenListJsonPath,
    JSON.stringify([{ name: 'test', token: 'TRIAGE-OAUTH-TOKEN' }]),
  );
  fs.writeFileSync(botTokenFilePath, `${BOT_TOKEN}\n`);
  fs.writeFileSync(userTokenFilePath, `${USER_TOKEN}\n`);
  if (input.userTokenCookie !== undefined)
    fs.writeFileSync(userTokenCookieFilePath, `${input.userTokenCookie}\n`);
  if (input.cursors !== undefined)
    fs.writeFileSync(
      path.join(stateDirectoryPath, 'slack-cursors.json'),
      JSON.stringify(input.cursors),
    );
  const slack =
    input.mode === 'null'
      ? null
      : {
          botTokenFilePath,
          botUserId: BOT_USER_ID,
          channelTypes: ['private_channel'],
          ...(input.mode === 'botAndUser' ? { userTokenFilePath } : {}),
          ...(input.userTokenCookie === undefined
            ? {}
            : { userTokenCookieFilePath }),
        };
  fs.writeFileSync(
    configFilePath,
    YAML.stringify({
      manager: 'HiromiShikata',
      claudeCodeOauthTokenListJsonPath: tokenListJsonPath,
      inboundMessageIngest: {
        stateFilePath: path.join(stateDirectoryPath, 'processed.json'),
        stateDirectoryPath,
        triage: { model: 'claude-haiku-5-5' },
        ...(input.workNeedGate === true
          ? {
              workNeedGate: {
                model: 'claude-haiku-5-5',
                skillsDirectoryPath,
              },
            }
          : {}),
        opusCheck: { model: 'claude-opus-5-5', rulesFilePath },
        slack,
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
  return { root, stateDirectoryPath, configFilePath };
};

const toText = (chunk: unknown): string => {
  if (typeof chunk === 'string') return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString('utf8');
  return '';
};

const isCliOutput = (value: unknown): value is CliOutput =>
  typeof value === 'object' &&
  value !== null &&
  'outcomes' in value &&
  Array.isArray(value.outcomes) &&
  'channelFailures' in value &&
  Array.isArray(value.channelFailures);

const isStringMap = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((entry) => typeof entry === 'string');

const parseCliOutput = (text: string): CliOutput | null => {
  if (!text.trimStart().startsWith('{')) return null;
  const parsed: unknown = JSON.parse(text);
  if (!isCliOutput(parsed))
    throw new Error(`unexpected CLI output: ${text.slice(0, 200)}`);
  return parsed;
};

const runIngestCli = async (
  fixture: Fixture,
  extraArgs: string[] = [],
): Promise<{ stdoutText: string; output: CliOutput | null }> => {
  const chunks: string[] = [];
  const stdoutSpy = jest
    .spyOn(process.stdout, 'write')
    .mockImplementation((...args: unknown[]) => {
      chunks.push(toText(args[0]));
      return true;
    });
  try {
    await program.parseAsync([
      'node',
      'tdpm',
      'ingestSlackInboundMessages',
      '--configFilePath',
      fixture.configFilePath,
      '--projectCode',
      'example',
      ...extraArgs,
    ]);
  } finally {
    stdoutSpy.mockRestore();
  }
  const stdoutText = chunks.join('');
  return { stdoutText, output: parseCliOutput(stdoutText) };
};

const callsOf = (method: string): SlackCall[] =>
  slackCalls.filter((call) => call.method === method);

const distinctMethods = (): string[] => [
  ...new Set(slackCalls.map((call) => call.method)),
];

const outcomeCount = (output: CliOutput | null, messageId: string): number =>
  (output?.outcomes ?? []).filter((outcome) =>
    JSON.stringify(outcome).includes(messageId),
  ).length;

const cursorsOf = (fixture: Fixture): Record<string, string> => {
  const parsed: unknown = JSON.parse(
    fs.readFileSync(
      path.join(fixture.stateDirectoryPath, 'slack-cursors.json'),
      'utf8',
    ),
  );
  if (!isStringMap(parsed)) throw new Error('slack-cursors.json has no map');
  return parsed;
};

const dmMessages = [
  { ts: tsAt(60), user: USER_ID, text: 'SELF_TEST_TEXT' },
  { ts: tsAt(40), user: OTHER_USER_ID, text: 'DM_TEST_TEXT_ONE' },
];
const mentionMessageOne = {
  ts: tsAt(60),
  user: OTHER_USER_ID,
  text: `MENTION_TEST_ONE <@${USER_ID}> please check`,
};
const mentionMessageTwo = {
  ts: tsAt(30),
  user: OTHER_USER_ID,
  text: `MENTION_TEST_TWO <@${USER_ID}>`,
};
const userTokenAnswers = (): SlackAnswers => ({
  'users.conversations': () => ({ ok: true, channels: [{ id: 'C_TEST_1' }] }),
  'conversations.list': () => ({ ok: true, channels: [{ id: 'D_TEST_1' }] }),
  'conversations.history': (call) => ({
    ok: true,
    messages:
      call.params.get('channel') === 'D_TEST_1'
        ? dmMessages
        : call.params.get('channel') === 'C_TEST_1'
          ? [mentionMessageOne]
          : [],
  }),
  'search.messages': () => ({
    ok: true,
    messages: {
      matches: [
        { ...mentionMessageOne, channel: { id: 'C_TEST_1' } },
        { ...mentionMessageTwo, channel: { id: 'C_TEST_1' } },
      ],
    },
  }),
  'auth.test': () => ({ ok: true, user_id: USER_ID }),
});

const userCursors = { C_TEST_1: tsAt(600), D_TEST_1: tsAt(600) };

beforeEach(() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-ingest-home-'));
  createdRoots.push(home);
  homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(home);
  slackCalls = [];
  slackAnswers = {};
  mockRunCommand.mockReset();
  mockRunCommand.mockImplementation(async (program: string, args: string[]) =>
    program === 'gh' && args.includes('search/issues')
      ? {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        }
      : { stdout: '', stderr: '', exitCode: 0 },
  );
  jest.useFakeTimers({
    now: new Date(NOW_ISO),
    doNotFake: [
      'nextTick',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
    ],
  });
  fetchSpy = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      const url = new URL(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      const call: SlackCall = {
        method: url.pathname.replace(/^\/api\//, ''),
        params: url.searchParams,
        authorization: new Headers(init?.headers).get('authorization'),
        cookie: new Headers(init?.headers).get('cookie'),
      };
      slackCalls.push(call);
      const answer = slackAnswers[call.method];
      const body = answer ? answer(call) : { ok: true };
      return new Response(JSON.stringify(body), { status: 200 });
    });
  ingestCommand().setOptionValue('dryRun', false);
  ingestCommand().setOptionValue('tokenConfigFilePath', undefined);
  process.exitCode = undefined;
});

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = undefined;
  homedirSpy?.mockRestore();
  homedirSpy = undefined;
  jest.useRealTimers();
  process.exitCode = undefined;
  for (const root of createdRoots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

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

describe('ingestSlackInboundMessages CLI (Slack inbound ingest)', () => {
  it('pins the bot flow: users.conversations with channelTypes, history with the bot token, bot own message skipped', async () => {
    const fixture = createFixture({
      mode: 'bot',
      cursors: { C_TEST_1: tsAt(600) },
    });
    const botMessageTs = tsAt(60);
    slackAnswers = {
      'users.conversations': () => ({
        ok: true,
        channels: [{ id: 'C_TEST_1' }],
      }),
      'conversations.history': () => ({
        ok: true,
        messages: [
          { ts: botMessageTs, user: BOT_USER_ID, text: 'BOT_OWN_TEST_TEXT' },
        ],
      }),
    };

    const { output } = await runIngestCli(fixture);

    const listCall = callsOf('users.conversations')[0];
    expect(listCall?.params.get('types')).toBe('private_channel');
    expect(listCall?.authorization).toBe(`Bearer ${BOT_TOKEN}`);
    const historyCall = callsOf('conversations.history')[0];
    expect(historyCall?.params.get('channel')).toBe('C_TEST_1');
    expect(historyCall?.params.get('oldest')).toBe(tsAt(600));
    expect(historyCall?.authorization).toBe(`Bearer ${BOT_TOKEN}`);
    expect(output?.outcomes).toEqual([]);
    expect(
      mockRunCommand.mock.calls.filter((call) => call[0].includes('claude')),
    ).toEqual([]);
    expect(cursorsOf(fixture).C_TEST_1).toBe(botMessageTs);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('pins dry run writes nothing while a normal run writes the cursor file (table-driven)', async () => {
    const rows: {
      name: string;
      extraArgs: string[];
      expectCursorFile: boolean;
    }[] = [
      {
        name: 'dry run writes no state file',
        extraArgs: ['--dryRun'],
        expectCursorFile: false,
      },
      {
        name: 'normal run writes the cursor file',
        extraArgs: [],
        expectCursorFile: true,
      },
    ];
    for (const row of rows) {
      const fixture = createFixture({ mode: 'bot' });
      slackAnswers = {
        'users.conversations': () => ({
          ok: true,
          channels: [{ id: 'C_TEST_1' }],
        }),
        'conversations.history': () => ({
          ok: true,
          messages: [
            {
              ts: tsAt(60),
              user: BOT_USER_ID,
              text: 'BOT_OWN_TEST_TEXT',
            },
          ],
        }),
      };
      await runIngestCli(fixture, row.extraArgs);
      const stateFiles = fs.readdirSync(fixture.stateDirectoryPath);
      expect({ name: row.name, hasCursorFile: stateFiles.length > 0 }).toEqual({
        name: row.name,
        hasCursorFile: row.expectCursorFile,
      });
    }
  });

  it('dry run reads existing reservations from the configured serve state file', async () => {
    const fixture = createFixture({
      mode: 'bot',
      cursors: { C_TEST_1: tsAt(600) },
    });
    const serveStateFilePath = path.join(fixture.root, 'serve-state.json');
    const serve = {
      stateFilePath: serveStateFilePath,
      sweepIntervalMinutes: 5,
      stallThresholdMinutes: 10,
      renewalMarginMinutes: 2,
      gmail: {
        mailboxAddress: 'test@example.com',
        topicName: 'test-topic',
        subscriptionName: 'test-subscription',
        serviceAccountKeyFilePath: path.join(
          fixture.root,
          'service-account.json',
        ),
        userOAuthCredentialsFilePath: path.join(
          fixture.root,
          'user-oauth.json',
        ),
        receivedLabelNames: {
          recorded: 'recorded',
          newTask: 'new-task',
          noAction: 'no-action',
        },
      },
      chat: {
        mailboxUserName: 'test-user',
        subscriptionName: 'test-chat-subscription',
        targetResource: 'test-resource',
        eventType: 'test-event',
        notificationTopicName: 'test-notification-topic',
        subscriptionPullName: 'test-pull',
        serviceAccountKeyFilePath: path.join(
          fixture.root,
          'chat-service-account.json',
        ),
        userOAuthCredentialsFilePath: path.join(
          fixture.root,
          'chat-user-oauth.json',
        ),
      },
    };
    const parsedConfig: unknown = YAML.parse(
      fs.readFileSync(fixture.configFilePath, 'utf8'),
    );
    const configRecord =
      typeof parsedConfig === 'object' && parsedConfig !== null
        ? parsedConfig
        : {};
    const ingestSection: unknown =
      'inboundMessageIngest' in configRecord
        ? configRecord.inboundMessageIngest
        : null;
    const ingestRecord =
      typeof ingestSection === 'object' && ingestSection !== null
        ? ingestSection
        : {};
    fs.writeFileSync(
      fixture.configFilePath,
      YAML.stringify({
        ...configRecord,
        inboundMessageIngest: { ...ingestRecord, serve },
      }),
    );
    const recentReservations = Array.from({ length: 5 }, (_, index) =>
      new Date(Date.parse(NOW_ISO) - (index + 1) * 60_000).toISOString(),
    );
    fs.writeFileSync(
      serveStateFilePath,
      JSON.stringify({ recentNewTaskCreatedAtIso: recentReservations }),
    );
    slackAnswers = {
      'users.conversations': () => ({
        ok: true,
        channels: [{ id: 'C_TEST_1' }],
      }),
      'conversations.history': () => ({
        ok: true,
        messages: [
          {
            ts: tsAt(60),
            user: OTHER_USER_ID,
            text: 'NEW_TASK_RATE_LIMIT_TEST_TEXT',
          },
        ],
      }),
    };
    mockRunCommand.mockImplementation(async (program, args) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (program === 'claude')
        return {
          stdout: JSON.stringify({
            result: JSON.stringify({
              judgements: [
                {
                  messageId: `C_TEST_1/${tsAt(60)}`,
                  category: 'action',
                  candidateIssueUrl: 'new',
                },
              ],
            }),
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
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
      if (
        program === 'gh' &&
        args[0] === 'api' &&
        args.includes('search/issues')
      )
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      throw new Error(`unexpected command: ${program} ${args.join(' ')}`);
    });
    const beforeServeState = fs.readFileSync(serveStateFilePath, 'utf8');
    const beforeStateFiles = fs.readdirSync(fixture.stateDirectoryPath);

    const { output } = await runIngestCli(fixture, ['--dryRun']);

    expect(output?.outcomes).toEqual([
      {
        messageKey: `slack:C_TEST_1/${tsAt(60)}`,
        outcome: 'rateLimited',
      },
    ]);
    expect(output?.intendedActions).toEqual([]);
    expect(fs.readdirSync(fixture.stateDirectoryPath)).toEqual(
      beforeStateFiles,
    );
    expect(fs.readFileSync(serveStateFilePath, 'utf8')).toBe(beforeServeState);
  });

  it('AC-A first run with no cursor: baseline is now, no older history is read or ingested, cursor is persisted', async () => {
    const fixture = createFixture({ mode: 'bot' });
    const olderTs = tsAt(100);
    slackAnswers = {
      'users.conversations': () => ({
        ok: true,
        channels: [{ id: 'C_TEST_1' }],
      }),
      'conversations.history': (call) => ({
        ok: true,
        messages: [
          {
            ts: olderTs,
            user: OTHER_USER_ID,
            text: 'PRE_BASELINE_TEST_TEXT',
          },
        ].filter(
          (message) => Number(message.ts) >= Number(call.params.get('oldest')),
        ),
      }),
    };

    const { output } = await runIngestCli(fixture);

    for (const call of callsOf('conversations.history'))
      expect(Number(call.params.get('oldest'))).toBeGreaterThanOrEqual(
        NOW_SECONDS,
      );
    expect(Number(cursorsOf(fixture).C_TEST_1)).toBe(NOW_SECONDS);
    expect(outcomeCount(output, `C_TEST_1/${olderTs}`)).toBe(0);
  });

  it('AC-A2 dry run with no cursor: writes nothing and reports the baseline it would set', async () => {
    const fixture = createFixture({ mode: 'bot' });
    slackAnswers = {
      'users.conversations': () => ({
        ok: true,
        channels: [{ id: 'C_TEST_1' }],
      }),
    };

    const { output } = await runIngestCli(fixture, ['--dryRun']);

    expect(output?.baselineIsoByChannel).toEqual({ C_TEST_1: NOW_ISO });
  });

  it('AC-B user token: lists IM and MPIM conversations and ingests their messages through the same flow', async () => {
    const fixture = createFixture({
      mode: 'botAndUser',
      cursors: userCursors,
    });
    slackAnswers = userTokenAnswers();

    const { output } = await runIngestCli(fixture);

    const listCall = callsOf('conversations.list')[0];
    expect(listCall?.params.get('types')).toBe('im,mpim');
    expect(listCall?.authorization).toBe(`Bearer ${USER_TOKEN}`);
    const dmHistoryCall = callsOf('conversations.history').find(
      (call) => call.params.get('channel') === 'D_TEST_1',
    );
    expect(dmHistoryCall?.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(outcomeCount(output, `D_TEST_1/${tsAt(40)}`)).toBe(1);
  });

  it('AC-I reads the user cookie file for user requests, excludes it from bot requests and output', async () => {
    const cookie = 'encoded-cookie';
    const fixture = createFixture({
      mode: 'botAndUser',
      cursors: userCursors,
      userTokenCookie: cookie,
    });
    slackAnswers = userTokenAnswers();

    const { stdoutText, output } = await runIngestCli(fixture);

    const userCalls = slackCalls.filter((call) =>
      call.authorization?.includes(USER_TOKEN),
    );
    expect(userCalls.length).toBeGreaterThan(0);
    expect(userCalls.every((call) => call.cookie === `d=${cookie}`)).toBe(true);
    const botCalls = slackCalls.filter((call) =>
      call.authorization?.includes(BOT_TOKEN),
    );
    expect(botCalls.length).toBeGreaterThan(0);
    expect(botCalls.every((call) => call.cookie === null)).toBe(true);
    expect(stdoutText).not.toContain(cookie);
    expect(JSON.stringify(output)).not.toContain(cookie);
  });

  it('keeps the bot path ingesting the user own message in a bot-visible channel', async () => {
    const fixture = createFixture({
      mode: 'botAndUser',
      cursors: { C_TEST_1: tsAt(600), D_TEST_1: tsAt(600) },
    });
    const selfMessage = {
      ts: tsAt(40),
      user: USER_ID,
      text: 'BOT_VISIBLE_SELF_MESSAGE',
    };
    slackAnswers = {
      'users.conversations': () => ({
        ok: true,
        channels: [{ id: 'C_TEST_1' }],
      }),
      'conversations.history': (call) => ({
        ok: true,
        messages:
          call.params.get('channel') === 'C_TEST_1' ? [selfMessage] : [],
      }),
      'conversations.list': () => ({ ok: true, channels: [] }),
      'search.messages': () => ({ ok: true, messages: { matches: [] } }),
      'auth.test': () => ({ ok: true, user_id: USER_ID }),
    };
    mockRunCommand.mockImplementation(async (program, args) => {
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      if (program === 'claude')
        return {
          stdout: JSON.stringify({
            result: JSON.stringify({
              judgements: [
                {
                  messageId: `C_TEST_1/${selfMessage.ts}`,
                  category: 'ignore',
                  candidateIssueUrl: null,
                },
              ],
            }),
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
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
      if (
        program === 'gh' &&
        args[0] === 'api' &&
        args.includes('search/issues')
      )
        return {
          stdout: JSON.stringify({ total_count: 0, items: [] }),
          stderr: '',
          exitCode: 0,
        };
      if (
        program === 'gh' &&
        args.some((argument) => argument.endsWith('/comments'))
      )
        return { stdout: '{}', stderr: '', exitCode: 0 };
      if (isBoardRecentItemsCall(args)) return boardEmptyResult;
      throw new Error(`unexpected command: ${program} ${args.join(' ')}`);
    });

    const { output } = await runIngestCli(fixture);

    expect(outcomeCount(output, `C_TEST_1/${selfMessage.ts}`)).toBe(1);
    const claudeCall = mockRunCommand.mock.calls.find(
      ([program]) => program === 'claude',
    );
    expect(claudeCall?.[1]).toEqual(
      expect.arrayContaining([
        expect.stringContaining('BOT_VISIBLE_SELF_MESSAGE'),
      ]),
    );
  });

  it('AC-C user token: a missing mentions cursor starts at now, so older search hits are not backfilled, even when channel cursors exist', async () => {
    const fixture = createFixture({
      mode: 'botAndUser',
      cursors: { C_TEST_1: tsAt(20), D_TEST_1: tsAt(600) },
    });
    slackAnswers = userTokenAnswers();

    const { output } = await runIngestCli(fixture);

    const searchCall = callsOf('search.messages')[0];
    expect(searchCall?.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(searchCall?.params.get('query')).toContain(`<@${USER_ID}>`);
    expect(outcomeCount(output, `C_TEST_1/${tsAt(60)}`)).toBe(0);
    expect(outcomeCount(output, `C_TEST_1/${tsAt(30)}`)).toBe(0);
    expect(Number(cursorsOf(fixture).mentions)).toBe(NOW_SECONDS);
  });

  it('AC-D self skip: a message sent by the user themself is not ingested, while another sender in the same DM is', async () => {
    const fixture = createFixture({
      mode: 'botAndUser',
      cursors: userCursors,
    });
    slackAnswers = userTokenAnswers();

    const { output } = await runIngestCli(fixture);

    expect(outcomeCount(output, `D_TEST_1/${tsAt(60)}`)).toBe(0);
    expect(outcomeCount(output, `D_TEST_1/${tsAt(40)}`)).toBe(1);
    expect(JSON.stringify(mockRunCommand.mock.calls)).not.toContain(
      'SELF_TEST_TEXT',
    );
  });

  it('AC-E never marks read: every Slack call is a read method and none ends in .mark', async () => {
    const fixture = createFixture({
      mode: 'botAndUser',
      cursors: userCursors,
    });
    slackAnswers = userTokenAnswers();

    await runIngestCli(fixture);

    const methods = distinctMethods();
    expect(methods).toEqual(
      expect.arrayContaining(['conversations.list', 'search.messages']),
    );
    for (const method of methods) {
      expect(method.endsWith('.mark')).toBe(false);
      expect(READ_METHODS).toContain(method);
    }
  });

  it('AC-G bot only without userTokenFilePath: no IM, MPIM, search or auth call is made', async () => {
    const fixture = createFixture({
      mode: 'bot',
      cursors: { C_TEST_1: tsAt(600) },
    });
    slackAnswers = {
      'users.conversations': () => ({
        ok: true,
        channels: [{ id: 'C_TEST_1' }],
      }),
      'conversations.history': () => ({ ok: true, messages: [] }),
    };

    await runIngestCli(fixture);

    expect(distinctMethods().sort()).toEqual([
      'conversations.history',
      'users.conversations',
    ]);
    expect(
      slackCalls.every((call) => call.authorization === `Bearer ${BOT_TOKEN}`),
    ).toBe(true);
  });

  it('AC-H scope failure is visible: channelFailures carries the Slack error, the bot path still runs, exit code is 1', async () => {
    const rows: string[] = ['missing_scope', 'not_allowed_token_type'];
    for (const errorCode of rows) {
      const fixture = createFixture({
        mode: 'botAndUser',
        cursors: userCursors,
      });
      slackAnswers = {
        ...userTokenAnswers(),
        'conversations.list': () => ({ ok: false, error: errorCode }),
      };
      process.exitCode = undefined;

      const { output } = await runIngestCli(fixture);

      expect(
        output?.channelFailures.some((failure) =>
          failure.reason.includes(errorCode),
        ),
      ).toBe(true);
      expect(outcomeCount(output, `C_TEST_1/${tsAt(60)}`)).toBe(1);
      expect(process.exitCode).toBe(1);
    }
  });

  it('falls back to triage when the configured work-need gate returns non-JSON', async () => {
    const run = async (workNeedGate: boolean): Promise<CliOutput | null> => {
      const fixture = createFixture({
        mode: 'bot',
        cursors: { C_TEST_1: tsAt(600) },
        workNeedGate,
      });
      slackAnswers = {
        'users.conversations': () => ({
          ok: true,
          channels: [{ id: 'C_TEST_1' }],
        }),
        'conversations.history': () => ({
          ok: true,
          messages: [
            {
              ts: tsAt(60),
              user: OTHER_USER_ID,
              text: 'WORK_NEED_GATE_FALLBACK_TEXT',
            },
          ],
        }),
      };
      mockRunCommand.mockImplementation(async (program, args) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (program === 'claude')
          return {
            stdout: JSON.stringify({
              result: args.includes('--tools')
                ? 'not-json'
                : JSON.stringify({
                    judgements: [
                      {
                        messageId: `C_TEST_1/${tsAt(60)}`,
                        category: 'ignore',
                      },
                    ],
                  }),
              usage: { input_tokens: 1, output_tokens: 1 },
            }),
            stderr: '',
            exitCode: 0,
          };
        if (
          program === 'gh' &&
          args[0] === 'api' &&
          args.includes('search/issues')
        )
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (
          program === 'gh' &&
          args[0] === 'api' &&
          args[1]?.startsWith('repos/') &&
          args[1].includes('/issues?state=open')
        )
          return { stdout: '[]', stderr: '', exitCode: 0 };
        throw new Error(`unexpected command: ${program} ${args.join(' ')}`);
      });
      const runCallStart = mockRunCommand.mock.calls.length;
      const { output } = await runIngestCli(fixture);
      const runCalls = mockRunCommand.mock.calls.slice(runCallStart);
      if (workNeedGate) {
        const gateCallIndex = runCalls.findIndex(
          ([program, args]) =>
            program === 'claude' &&
            args.includes('--tools') &&
            args.some((argument) =>
              argument.includes('gate-skill: Gate duties.'),
            ),
        );
        expect(runCalls[gateCallIndex]?.[1]).toEqual(
          expect.arrayContaining([
            expect.stringContaining('gate-skill: Gate duties.'),
            expect.stringContaining('本文: WORK_NEED_GATE_FALLBACK_TEXT'),
          ]),
        );
        const triageCallIndex = runCalls.findIndex(
          ([program, args]) =>
            program === 'claude' &&
            args[1]?.startsWith('You classify inbound messages.') === true,
        );
        expect(gateCallIndex).toBeGreaterThanOrEqual(0);
        expect(triageCallIndex).toBeGreaterThanOrEqual(0);
        expect(gateCallIndex).toBeLessThan(triageCallIndex);
      }
      const messageOutcome = output?.outcomes.find((outcome) =>
        JSON.stringify(outcome).includes(`C_TEST_1/${tsAt(60)}`),
      );
      expect(messageOutcome).toBeDefined();
      expect(JSON.stringify(messageOutcome)).not.toContain(
        '"outcome":"failed"',
      );
      return output;
    };

    const withoutGate = await run(false);
    const withGate = await run(true);
    expect(withGate).toEqual(withoutGate);
  });

  test.each([true, false])(
    'writes work-need gate logs only when dryRun is false (dryRun=%s)',
    async (dryRun) => {
      const fixture = createFixture({
        mode: 'bot',
        cursors: { C_TEST_1: tsAt(600) },
        workNeedGate: true,
      });
      slackAnswers = {
        'users.conversations': () => ({
          ok: true,
          channels: [{ id: 'C_TEST_1' }],
        }),
        'conversations.history': () => ({
          ok: true,
          messages: [
            {
              ts: tsAt(60),
              user: OTHER_USER_ID,
              text: 'WORK_NEED_GATE_DRY_RUN_TEXT',
            },
          ],
        }),
      };
      mockRunCommand.mockImplementation(async (program, args) => {
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        if (program === 'claude')
          return {
            stdout: JSON.stringify({
              result: args.includes('--tools')
                ? JSON.stringify({
                    workNeeded: false,
                    duty: 'none',
                    reason: 'no work',
                    category: 'ignore',
                  })
                : JSON.stringify({
                    judgements: [
                      {
                        messageId: `C_TEST_1/${tsAt(60)}`,
                        category: 'action',
                        candidateIssueUrl: 'new',
                      },
                    ],
                  }),
              usage: { input_tokens: 1, output_tokens: 1 },
            }),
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
        if (
          program === 'gh' &&
          args[0] === 'api' &&
          args.includes('search/issues')
        )
          return {
            stdout: JSON.stringify({ total_count: 0, items: [] }),
            stderr: '',
            exitCode: 0,
          };
        if (isBoardRecentItemsCall(args)) return boardEmptyResult;
        throw new Error(`unexpected command: ${program} ${args.join(' ')}`);
      });

      await runIngestCli(fixture, dryRun ? ['--dryRun'] : []);

      const decisionLogPath = path.join(
        fixture.stateDirectoryPath,
        'work-need-gate-decisions.jsonl',
      );
      const skippedLogPaths = fs
        .readdirSync(fixture.stateDirectoryPath)
        .filter((name) => name.startsWith('work-need-gate-skipped-'));
      expect(fs.existsSync(decisionLogPath)).toBe(!dryRun);
      expect(skippedLogPaths.length).toBe(dryRun ? 0 : 1);
    },
  );

  it('AC-F slack null: logs one skip line, exits 0, and makes no Slack, GitHub or state call', async () => {
    const fixture = createFixture({ mode: 'null' });
    const lines: string[] = [];
    const captureLine = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    const captureWrite = (...args: unknown[]): boolean => {
      lines.push(toText(args[0]));
      return true;
    };
    const consoleSpies = [
      jest.spyOn(console, 'log').mockImplementation(captureLine),
      jest.spyOn(console, 'info').mockImplementation(captureLine),
      jest.spyOn(console, 'warn').mockImplementation(captureLine),
      jest.spyOn(console, 'error').mockImplementation(captureLine),
    ];
    const stderrSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(captureWrite);

    try {
      const { stdoutText } = await runIngestCli(fixture);
      lines.push(stdoutText);
    } finally {
      stderrSpy.mockRestore();
      for (const spy of consoleSpies) spy.mockRestore();
    }

    const skipLines = lines
      .join('\n')
      .split('\n')
      .filter((line) => line.trim() !== '');
    expect(skipLines).toHaveLength(1);
    expect(skipLines[0]).toMatch(/slack/i);
    expect(skipLines[0]).toMatch(/skip/i);
    expect(process.exitCode ?? 0).toBe(0);
    expect(slackCalls).toEqual([]);
    expect(mockRunCommand).not.toHaveBeenCalled();
    expect(fs.readdirSync(fixture.stateDirectoryPath)).toEqual([]);
  });
});
