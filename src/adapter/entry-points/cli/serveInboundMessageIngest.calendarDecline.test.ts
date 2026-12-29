import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { calendar_v3 } from 'googleapis';
import type { InboundServeState } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import {
  serveInboundMessageIngest,
  type ServeInboundMessageAdapterFactory,
} from './serveInboundMessageIngest';
import { GoogleCalendarDeclineSource } from './googleCalendarDeclineSource';
import { withDistinctiveNameExtraction } from '../../../domain/usecases/inboundTriageTestHelper';

const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'calendar-decline-serve-'),
);
const originalTokenPath = process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
beforeEach(() => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = '/tmp/test-tokens.json';
});
afterAll(() => {
  if (originalTokenPath === undefined)
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
  else process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = originalTokenPath;
  fs.rmSync(directory, { recursive: true, force: true });
});

const realReadFileSync = fs.readFileSync;
const NOW_ISO = '2026-12-13T00:01:00Z';
const OWNER_ADDRESS = 'owner@example-company.test';
const INTERNAL_DOMAIN = 'example-company.test';
const INTERNAL_ATTENDEE = 'colleague@example-company.test';
const EXTERNAL_ATTENDEE = 'attendee@example.net';
const SECOND_EXTERNAL_ATTENDEE = 'second@example.org';
const EVENT_ID = 'event-1';
const EVENT_TITLE = 'Quarterly planning review';
const EVENT_START_ISO = '2026-12-20T01:00:00Z';
const DECLINE_COMMENT = 'Cannot attend, please reschedule';
const ONE_SECOND_MILLISECONDS = 1000;
const CALENDAR_POLL_INTERVAL_MILLISECONDS = 60 * 1000;
const MAX_TIMER_STEPS = 1000;
const MINIMUM_CALENDAR_POLLS = 3;

type CalendarEvent = calendar_v3.Schema$Event;
type CalendarAttendee = calendar_v3.Schema$EventAttendee;
type IngestRecord = {
  outcomes: InboundMessageOutcome[];
  messages: InboundMessage[];
  nowIso: string;
};

const attendee = (email: string, responseStatus: string): CalendarAttendee => ({
  email,
  responseStatus,
  comment: DECLINE_COMMENT,
  displayName: 'Attendee Example',
});

const calendarEvent = (
  attendees: CalendarAttendee[],
  overrides: { startIso?: string; status?: string } = {},
): CalendarEvent => ({
  id: EVENT_ID,
  summary: EVENT_TITLE,
  status: overrides.status ?? 'confirmed',
  start: { dateTime: overrides.startIso ?? EVENT_START_ISO },
  attendees,
});

const writeConfig = (calendarStateFilePath: string): string => {
  const criteria = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteria, 'criteria');
  const oauthFile = path.join(directory, 'oauth.json');
  fs.writeFileSync(
    oauthFile,
    JSON.stringify({
      client_id: 'client',
      client_secret: 'secret',
      refresh_token: 'refresh',
    }),
  );
  const file = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    file,
    YAML.stringify({
      manager: 'example-manager',
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        stateDirectoryPath: directory,
        opusCheck: { model: 'model', rulesFilePath: criteria },
        triage: { model: 'model' },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            taskRepository: 'example/tasks',
            criteriaFilePath: criteria,
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
        serve: {
          stateFilePath: path.join(directory, 'serve.json'),
          sweepIntervalMinutes: 15,
          stallThresholdMinutes: 15,
          renewalMarginMinutes: 60,
          gmail: {
            mailboxAddress: 'user@example.com',
            topicName: 'projects/example/topics/gmail',
            subscriptionName: 'projects/example/subscriptions/gmail',
            serviceAccountKeyFilePath: '/tmp/key',
            userOAuthCredentialsFilePath: oauthFile,
            receivedLabelNames: {
              recorded: 'recorded',
              newTask: 'new-task',
              noAction: 'no-action',
            },
          },
          chat: {
            mailboxUserName: 'users/1',
            subscriptionName: 'subscriptions/chat',
            targetResource: '//chat.googleapis.com/spaces/-',
            eventType: 'google.workspace.chat.message.v1.created',
            notificationTopicName: 'projects/example/topics/chat',
            subscriptionPullName: 'projects/example/subscriptions/chat',
            serviceAccountKeyFilePath: '/tmp/key',
            userOAuthCredentialsFilePath: oauthFile,
          },
          calendarDecline: {
            calendarId: OWNER_ADDRESS,
            delegatedUserEmail: OWNER_ADDRESS,
            serviceAccountKeyFilePath: path.join(directory, 'unused-key.json'),
            ownerAddress: OWNER_ADDRESS,
            internalDomains: [INTERNAL_DOMAIN],
            lookAheadDays: 30,
            pollIntervalMinutes: 1,
            stateFilePath: calendarStateFilePath,
          },
        },
      },
    }),
  );
  return file;
};

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

type TriageRun = (input: { prompt: string }) => Promise<{
  rawText: string;
  inputTokens: number;
  outputTokens: number;
}>;

type FakeOptions = {
  triageRun?: TriageRun;
  listSentMessagesInThread?: (threadId: string) => Promise<never[]>;
};

const fakes = (
  calendar: {
    before: CalendarEvent[];
    after: CalendarEvent[];
  },
  options: FakeOptions = {},
) => {
  const control = { gmailFailing: false, calendarPolls: 0 };
  const logs: string[] = [];
  const ignoreEveryMessageTriage: TriageRun = async ({ prompt }) => ({
    rawText: JSON.stringify({
      judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map((match) => ({
        messageId: match[1],
        category: 'ignore',
      })),
    }),
    inputTokens: 3,
    outputTokens: 1,
  });
  const triageRun = jest.fn(options.triageRun ?? ignoreEveryMessageTriage);
  const listSentMessagesInThread = jest.fn(
    options.listSentMessagesInThread ?? (async (): Promise<never[]> => []),
  );
  const recordIngestResult = jest.fn<Promise<void>, [IngestRecord]>(
    async () => undefined,
  );
  const calendarClient = {
    events: {
      list: async () => {
        control.calendarPolls += 1;
        return {
          data: {
            items:
              control.calendarPolls === 1 ? calendar.before : calendar.after,
          },
        };
      },
    },
  };
  const calendarDeclineSource = new GoogleCalendarDeclineSource(
    {
      calendarId: OWNER_ADDRESS,
      delegatedUserEmail: OWNER_ADDRESS,
      serviceAccountKeyFilePath: path.join(directory, 'unused-key.json'),
    },
    () => calendarClient,
    () => 'fake-auth',
  );
  let serveState: InboundServeState = {
    serviceStartedAtIso: '2026-12-12T00:00:00Z',
    gmailHistoryId: 'h0',
    gmailLastSuccessAtIso: null,
    gmailMessagesListedAtIso: null,
    chatLastSuccessAtIso: null,
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso: [],
  };
  const processedKeys = new Set<string>();
  const pendingRecords: Array<{
    outcomes: InboundMessageOutcome[];
    messages: InboundMessage[];
    nowIso: string;
  }> = [];
  const factory: ServeInboundMessageAdapterFactory = async (input) => {
    expect(input.processedStateFilePath).toBe(
      path.join(directory, 'processed.json'),
    );
    return {
      pushSubscription: {
        pull: async (name) => {
          await nextTurn();
          if (name.endsWith('/gmail') && control.gmailFailing)
            throw Object.assign(new Error('invalid_grant: token revoked'), {
              code: 400,
            });
          return [];
        },
        acknowledge: async () => undefined,
      },
      gmailApi: {
        listHistoryMessageIds: async () => ({
          kind: 'ok',
          historyId: 'h1',
          messageIds: [],
        }),
        listMessageIdsSince: async () => [],
        findThreadIdByRfcMessageId: async () => null,
        currentHistoryId: async () => 'h1',
        getMessage: async () => {
          throw new Error('no gmail message is expected');
        },
        ensureLabelIds: async (names) =>
          Object.fromEntries(names.map((n) => [n, `id-${n}`])),
        addLabel: async () => undefined,
        renewWatch: async () => ({ expiresAtIso: '2099-01-01T00:00:00Z' }),
        listSentMessagesInThread,
      },
      chatSubscriptionApi: {
        ensureSubscription: async () => ({
          name: 'subscriptions/chat',
          expireTimeIso: '2099-01-01T00:00:00Z',
        }),
      },
      stateRepository: {
        load: () => serveState,
        update: (change) => {
          serveState = { ...serveState, ...change(serveState) };
          return serveState;
        },
      },
      stallIssueRepository: {
        findOpenStallIssueUrl: async () => null,
        createStallIssue: async () =>
          'https://github.com/example/tasks/issues/1',
      },
      taskRepository: {
        searchOpenTasksMentioning: async () => [],
        searchOpenTasksRecordingConversation: async () => [],
        searchOpenTasksMentioningSentMessages: async () => [],
        findTaskByExactTitleUpdatedSince: async () => null,
        commentOnTask: async () => undefined,
        createTask: async (task: { title: string }) => ({
          issueUrl: 'https://github.com/example/tasks/issues/9',
          title: task.title,
        }),
      },
      processedStateRepository: {
        isProcessed: async (key) => processedKeys.has(key),
        markProcessed: async (keys) => {
          keys.forEach((key) => processedKeys.add(key));
        },
      },
      triageRepository: {
        runTriage: withDistinctiveNameExtraction(triageRun),
      },
      calendarDeclineSource,
      clock: { nowIso: () => NOW_ISO },
      logWriter: { write: (line) => logs.push(line) },
      recordIngestResult,
      pendingIngestRecordRepository: {
        load: async () => pendingRecords,
        save: async (records) => {
          pendingRecords.splice(0, pendingRecords.length, ...records);
        },
      },
      sleep: async () => {
        await nextTurn();
      },
    };
  };
  return { factory, control, recordIngestResult, listSentMessagesInThread };
};

type Fakes = ReturnType<typeof fakes>;

const yieldRealTurns = async (count: number): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) await nextTurn();
};

const advanceTimersUntil = async (
  condition: () => boolean,
  stepMilliseconds: number,
): Promise<void> => {
  for (let step = 0; step < MAX_TIMER_STEPS && !condition(); step += 1) {
    await jest.advanceTimersByTimeAsync(stepMilliseconds);
    await nextTurn();
  }
  expect(condition()).toBe(true);
};

const serveUntilGmailFails = async (
  configFilePath: string,
  fake: Fakes,
): Promise<unknown> => {
  let finished = false;
  const served = serveInboundMessageIngest(
    { configFilePath, projectCode: 'example', dryRun: false },
    { runCommand: jest.fn(), spawnInteractive: jest.fn() },
    fake.factory,
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  void served.finally(() => {
    finished = true;
  });
  await advanceTimersUntil(
    () => fake.control.calendarPolls >= MINIMUM_CALENDAR_POLLS,
    CALENDAR_POLL_INTERVAL_MILLISECONDS,
  );
  await yieldRealTurns(10);
  fake.control.gmailFailing = true;
  await advanceTimersUntil(() => finished, ONE_SECOND_MILLISECONDS);
  await yieldRealTurns(10);
  return served;
};

const failureMessage = (served: unknown): string | null =>
  served instanceof Error ? served.message : null;

const recordedMessages = (fake: Fakes): InboundMessage[] =>
  fake.recordIngestResult.mock.calls.flatMap(([input]) => input.messages);

const newStateFilePath = (): string =>
  path.join(fs.mkdtempSync(path.join(directory, 'state-')), 'calendar.json');

const stateFileMentions = (stateFilePath: string, text: string): boolean =>
  fs.existsSync(stateFilePath) &&
  realReadFileSync(stateFilePath, 'utf8').includes(text);

describe('serveInboundMessageIngest calendar decline polling', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date(NOW_ISO),
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
      ],
    });
    jest.spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      const [file] = args;
      if (
        typeof file === 'string' &&
        file.startsWith(directory) &&
        !fs.existsSync(file)
      )
        throw Object.assign(
          new Error(`ENOENT: no such file or directory, open '${file}'`),
          { code: 'ENOENT' },
        );
      return realReadFileSync(...args);
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('records exactly the external declines that appear after the first run, each once', async () => {
    const cases: Array<{
      name: string;
      before: CalendarEvent[];
      after: CalendarEvent[];
      expectedDecliners: string[];
    }> = [
      {
        name: 'external decline first seen after the first run',
        before: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'accepted')])],
        after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
        expectedDecliners: [EXTERNAL_ATTENDEE],
      },
      {
        name: 'two external declines on one event are each recorded once',
        before: [
          calendarEvent([
            attendee(EXTERNAL_ATTENDEE, 'accepted'),
            attendee(SECOND_EXTERNAL_ATTENDEE, 'accepted'),
          ]),
        ],
        after: [
          calendarEvent([
            attendee(EXTERNAL_ATTENDEE, 'declined'),
            attendee(SECOND_EXTERNAL_ATTENDEE, 'declined'),
          ]),
        ],
        expectedDecliners: [EXTERNAL_ATTENDEE, SECOND_EXTERNAL_ATTENDEE].sort(),
      },
      {
        name: 'external decline already present before the first run',
        before: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
        after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
        expectedDecliners: [],
      },
      {
        name: 'internal attendee decline',
        before: [],
        after: [calendarEvent([attendee(INTERNAL_ATTENDEE, 'declined')])],
        expectedDecliners: [],
      },
      {
        name: 'owner decline',
        before: [],
        after: [calendarEvent([attendee(OWNER_ADDRESS, 'declined')])],
        expectedDecliners: [],
      },
      {
        name: 'decline on an event that already started',
        before: [],
        after: [
          calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')], {
            startIso: '2026-12-12T10:00:00Z',
          }),
        ],
        expectedDecliners: [],
      },
      {
        name: 'decline on a cancelled event',
        before: [],
        after: [
          calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')], {
            status: 'cancelled',
          }),
        ],
        expectedDecliners: [],
      },
      {
        name: 'external accepted response',
        before: [],
        after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'accepted')])],
        expectedDecliners: [],
      },
    ];
    for (const testCase of cases) {
      const fake = fakes({ before: testCase.before, after: testCase.after });
      const served = await serveUntilGmailFails(
        writeConfig(newStateFilePath()),
        fake,
      );
      expect(failureMessage(served)).toMatch(
        /consecutive authentication failures/,
      );
      expect({
        case: testCase.name,
        decliners: recordedMessages(fake)
          .map((message) => message.senderAddress)
          .sort(),
      }).toEqual({
        case: testCase.name,
        decliners: testCase.expectedDecliners,
      });
    }
  }, 120000);

  it('puts the event title, start time, event ID, declining attendee and comment in the message body', async () => {
    const fake = fakes({
      before: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'accepted')])],
      after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
    });
    await serveUntilGmailFails(writeConfig(newStateFilePath()), fake);
    const messages = recordedMessages(fake);
    expect(messages).toHaveLength(1);
    const [message] = messages;
    const expectedParts = [
      EVENT_TITLE,
      EVENT_START_ISO,
      EVENT_ID,
      EXTERNAL_ATTENDEE,
      DECLINE_COMMENT,
    ];
    expect(
      expectedParts.filter((part) => !message.body.includes(part)),
    ).toEqual([]);
  }, 60000);

  it('does not record a decline again when the serve loop restarts with the same state file', async () => {
    const stateFilePath = newStateFilePath();
    const firstRun = fakes({
      before: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'accepted')])],
      after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
    });
    await serveUntilGmailFails(writeConfig(stateFilePath), firstRun);
    expect(recordedMessages(firstRun)).toHaveLength(1);
    expect(fs.existsSync(stateFilePath)).toBe(true);

    const secondRun = fakes({
      before: [],
      after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
    });
    await serveUntilGmailFails(writeConfig(stateFilePath), secondRun);
    expect(recordedMessages(secondRun)).toEqual([]);
  }, 120000);

  it('leaves a decline unrecorded when its processing is retryable, then records it once on the next poll', async () => {
    const retryableFailures: Array<{ name: string; triageRun: TriageRun }> = [
      {
        name: 'message outcome failed (triage call throws)',
        triageRun: async () => {
          throw new Error('triage backend unavailable');
        },
      },
      {
        name: 'message outcome rateLimited (triage call returns 429)',
        triageRun: async () => {
          throw Object.assign(new Error('429 Too Many Requests'), {
            status: 429,
          });
        },
      },
      {
        name: 'message outcome unjudged (triage returns no judgement)',
        triageRun: async () => ({
          rawText: JSON.stringify({ judgements: [] }),
          inputTokens: 1,
          outputTokens: 1,
        }),
      },
    ];
    for (const testCase of retryableFailures) {
      const stateFilePath = newStateFilePath();
      const failingRun = fakes(
        {
          before: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'accepted')])],
          after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
        },
        { triageRun: testCase.triageRun },
      );
      await serveUntilGmailFails(writeConfig(stateFilePath), failingRun);
      expect({
        case: testCase.name,
        stateRecordsDecliner: stateFileMentions(
          stateFilePath,
          EXTERNAL_ATTENDEE,
        ),
      }).toEqual({ case: testCase.name, stateRecordsDecliner: false });

      const retryRun = fakes({
        before: [],
        after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
      });
      await serveUntilGmailFails(writeConfig(stateFilePath), retryRun);
      expect({
        case: testCase.name,
        decliners: recordedMessages(retryRun).map(
          (message) => message.senderAddress,
        ),
      }).toEqual({ case: testCase.name, decliners: [EXTERNAL_ATTENDEE] });
    }
  }, 120000);

  it('does not look up a calendar decline as a Gmail thread, and still records it once', async () => {
    const throwsForNonGmailThreadId = async (
      threadId: string,
    ): Promise<never[]> => {
      if (!/^[0-9a-f]{16}$/.test(threadId))
        throw new Error(`not a Gmail thread id: ${threadId}`);
      return [];
    };
    const stateFilePath = newStateFilePath();
    const fake = fakes(
      {
        before: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'accepted')])],
        after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
      },
      { listSentMessagesInThread: throwsForNonGmailThreadId },
    );
    await serveUntilGmailFails(writeConfig(stateFilePath), fake);
    expect({
      calendarDeclineThreadLookups: fake.listSentMessagesInThread.mock.calls
        .map(([threadId]) => threadId)
        .filter((threadId) => threadId.startsWith('calendar-decline:')),
    }).toEqual({ calendarDeclineThreadLookups: [] });
    expect(
      recordedMessages(fake).map((message) => message.senderAddress),
    ).toEqual([EXTERNAL_ATTENDEE]);
    expect(stateFileMentions(stateFilePath, EXTERNAL_ATTENDEE)).toBe(true);
  }, 60000);

  it('does not start a calendar decline poll while the previous poll is still processing, so one decline is recorded once', async () => {
    const stateFilePath = newStateFilePath();
    let releaseTriage: () => void = () => undefined;
    const triageReleased = new Promise<void>((resolve) => {
      releaseTriage = resolve;
    });
    let triageCalls = 0;
    const fake = fakes(
      {
        before: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'accepted')])],
        after: [calendarEvent([attendee(EXTERNAL_ATTENDEE, 'declined')])],
      },
      {
        triageRun: async ({ prompt }) => {
          triageCalls += 1;
          await triageReleased;
          return {
            rawText: JSON.stringify({
              judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
                (match) => ({ messageId: match[1], category: 'ignore' }),
              ),
            }),
            inputTokens: 3,
            outputTokens: 1,
          };
        },
      },
    );
    let finished = false;
    const served = serveInboundMessageIngest(
      {
        configFilePath: writeConfig(stateFilePath),
        projectCode: 'example',
        dryRun: false,
      },
      { runCommand: jest.fn(), spawnInteractive: jest.fn() },
      fake.factory,
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    void served.finally(() => {
      finished = true;
    });
    await advanceTimersUntil(
      () => triageCalls === 1,
      CALENDAR_POLL_INTERVAL_MILLISECONDS,
    );
    await jest.advanceTimersByTimeAsync(
      CALENDAR_POLL_INTERVAL_MILLISECONDS * 3,
    );
    await yieldRealTurns(20);
    expect({ triageCallsWhilePollPending: triageCalls }).toEqual({
      triageCallsWhilePollPending: 1,
    });

    releaseTriage();
    await yieldRealTurns(20);
    await jest.advanceTimersByTimeAsync(
      CALENDAR_POLL_INTERVAL_MILLISECONDS * 2,
    );
    await yieldRealTurns(20);
    expect(
      recordedMessages(fake).map((message) => message.senderAddress),
    ).toEqual([EXTERNAL_ATTENDEE]);

    fake.control.gmailFailing = true;
    await advanceTimersUntil(() => finished, ONE_SECOND_MILLISECONDS);
  }, 120000);
});
