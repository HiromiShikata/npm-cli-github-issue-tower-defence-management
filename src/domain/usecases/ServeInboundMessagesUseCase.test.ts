import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { gzipSync } from 'node:zlib';
import {
  ProcessInboundMessagesUseCase,
  type InboundMessageOutcome,
} from './ProcessInboundMessagesUseCase';
import {
  GraphqlProjectInboundIssueStatusRepository,
  type GraphqlProjectIssueSource,
  type GraphqlProjectRepositories,
  type GraphqlProjectSource,
} from '../../adapter/repositories/GraphqlProjectInboundIssueStatusRepository';
import { GraphqlProjectInboundIssueCycleSnapshot } from '../../adapter/repositories/GraphqlProjectInboundIssueCycleSnapshot';
import { GraphqlProjectInboundNextActionRepository } from '../../adapter/repositories/GraphqlProjectInboundNextActionRepository';
type PendingRecord = {
  outcomes: InboundMessageOutcome[];
  messages: InboundMessage[];
  nowIso: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const config = {
  stateFilePath: '/tmp/state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'user@example.com',
    topicName: 'projects/example/topics/gmail',
    subscriptionName: 'projects/example/subscriptions/gmail',
    serviceAccountKeyFilePath: '/tmp/key',
    userOAuthCredentialsFilePath: '/tmp/oauth',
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
    userOAuthCredentialsFilePath: '/tmp/oauth',
  },
} satisfies InboundServeConfig;

const dmarcConfig = (enabled: boolean): InboundServeConfig => ({
  ...config,
  gmail: { ...config.gmail, dmarcAggregateAllPassSkip: enabled },
});

describe('ServeInboundMessagesUseCase project read cycle', () => {
  const chatDelivery = (id: string): InboundPushDelivery => ({
    ...delivery({
      message: {
        name: id,
        sender: { name: 'users/2' },
        createTime: '2026-12-13T00:00:00Z',
        text: 'message',
      },
    }),
    ackId: `ack-${id}`,
  });

  const projectIssueCycle = () => {
    const issueUrl = 'https://github.com/example/tasks/issues/1';
    let currentIssue: GraphqlProjectIssueSource = {
      url: issueUrl,
      status: 'Todo',
      isClosed: false,
      nextActionDate: null,
      nextActionHour: null,
    };
    const project: GraphqlProjectSource = {
      status: { statuses: [{ id: 'done-id', name: 'Done' }] },
    };
    const getAllIssues = jest.fn(async () => ({
      issues: [{ ...currentIssue }],
    }));
    const getIssueByUrl = jest.fn(async (url: string) =>
      url === issueUrl ? { ...currentIssue } : null,
    );
    const updateStatus = jest.fn(
      async (
        _project: GraphqlProjectSource,
        _issue: GraphqlProjectIssueSource,
        statusId: string,
      ) => {
        if (statusId === 'done-id')
          currentIssue = { ...currentIssue, status: 'Done' };
      },
    );
    const repositories: GraphqlProjectRepositories = {
      projectRepository: {
        findProjectIdByUrl: jest.fn(async () => 'project-id'),
        getProject: jest.fn(async () => project),
      },
      issueRepository: {
        getAllIssues,
        getIssueByUrl,
        updateStatus,
      },
    };
    const snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl: 'https://github.com/example/tasks',
      githubRepositories: () => repositories,
    });
    const status = new GraphqlProjectInboundIssueStatusRepository({
      projectUrl: 'https://github.com/example/tasks',
      githubRepositories: () => repositories,
      snapshot,
    });
    const nextAction = new GraphqlProjectInboundNextActionRepository({
      projectUrl: 'https://github.com/example/tasks',
      githubRepositories: () => repositories,
      snapshot,
    });
    return {
      issueUrl,
      snapshot,
      status,
      nextAction,
      getAllIssues,
      getIssueByUrl,
    };
  };

  it.each([3, 4, 5])(
    'reads the project once across %i units in one serve pass',
    async (unitCount) => {
      const project = projectIssueCycle();
      const processMessages = {
        isProcessed: jest.fn().mockResolvedValue(false),
        beginCycle: jest.fn(() => project.snapshot.beginCycle()),
        endCycle: jest.fn(() => project.snapshot.endCycle()),
        execute: jest.fn(async () => {
          await project.status.readIssueStatus(project.issueUrl);
          await project.nextAction.findIssueUrlsWithNextActionSet([
            project.issueUrl,
          ]);
          await project.status.updateIssueStatus(project.issueUrl, 'Done');
          return {
            outcomes: [{ messageKey: 'chat:m', outcome: 'ignored' }],
            triageUsages: [],
          };
        }),
      };
      const { deps } = dependencies({ processMessages });
      await new ServeInboundMessagesUseCase(deps).handleChatDeliveries(
        Array.from({ length: unitCount }, (_, index) =>
          chatDelivery(`m${index}`),
        ),
      );
      expect(project.getAllIssues).toHaveBeenCalledTimes(1);
      expect(processMessages.beginCycle).toHaveBeenCalledTimes(1);
      expect(processMessages.endCycle).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a repository write visible to a later unit and pre-reads only its target', async () => {
    const project = projectIssueCycle();
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      beginCycle: jest.fn(() => project.snapshot.beginCycle()),
      endCycle: jest.fn(() => project.snapshot.endCycle()),
      execute: jest.fn(async ({ messages }: { messages: InboundMessage[] }) => {
        if (messages[0]?.messageId === 'm0') {
          await project.status.readIssueStatus(project.issueUrl);
          expect(project.getIssueByUrl).toHaveBeenCalledTimes(1);
          await project.status.updateIssueStatus(project.issueUrl, 'Done');
        }
        if (messages[0]?.messageId === 'm2')
          expect(
            await project.status.readIssueStatus(project.issueUrl),
          ).toEqual({
            status: 'Done',
            isClosed: false,
          });
        return {
          outcomes: [
            {
              messageKey: `chat:${messages[0]?.messageId}`,
              outcome: 'ignored',
            },
          ],
          triageUsages: [],
        };
      }),
    };
    const { deps } = dependencies({ processMessages });
    await new ServeInboundMessagesUseCase(deps).handleChatDeliveries([
      chatDelivery('m0'),
      chatDelivery('m1'),
      chatDelivery('m2'),
    ]);
    expect(project.getAllIssues).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh project read on the next pass and closes each pass', async () => {
    const project = projectIssueCycle();
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      beginCycle: jest.fn(() => project.snapshot.beginCycle()),
      endCycle: jest.fn(() => project.snapshot.endCycle()),
      execute: jest.fn(async () => {
        await project.status.readIssueStatus(project.issueUrl);
        await project.status.updateIssueStatus(project.issueUrl, 'Done');
        return {
          outcomes: [{ messageKey: 'chat:m', outcome: 'ignored' }],
          triageUsages: [],
        };
      }),
    };
    const { deps } = dependencies({ processMessages });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleChatDeliveries([chatDelivery('m0')]);
    expect(processMessages.endCycle).toHaveBeenCalledTimes(1);
    await useCase.handleChatDeliveries([chatDelivery('m1')]);
    expect(project.getAllIssues).toHaveBeenCalledTimes(2);
    expect(processMessages.beginCycle).toHaveBeenCalledTimes(2);
    expect(processMessages.endCycle).toHaveBeenCalledTimes(2);
  });

  it('closes a project cycle when a unit fails and the next pass starts fresh', async () => {
    const project = projectIssueCycle();
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      beginCycle: jest.fn(() => project.snapshot.beginCycle()),
      endCycle: jest.fn(() => project.snapshot.endCycle()),
      execute: jest
        .fn()
        .mockImplementationOnce(async () => {
          await project.status.readIssueStatus(project.issueUrl);
          await project.status.updateIssueStatus(project.issueUrl, 'Done');
          throw new Error('unit failed');
        })
        .mockImplementationOnce(async () => {
          await project.status.readIssueStatus(project.issueUrl);
          await project.status.updateIssueStatus(project.issueUrl, 'Done');
          return {
            outcomes: [{ messageKey: 'chat:m1', outcome: 'ignored' }],
            triageUsages: [],
          };
        }),
    };
    const { deps } = dependencies({ processMessages });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleChatDeliveries([chatDelivery('m0')]),
    ).rejects.toThrow('unit failed');
    expect(processMessages.endCycle).toHaveBeenCalledTimes(1);
    await useCase.handleChatDeliveries([chatDelivery('m1')]);
    expect(project.getAllIssues).toHaveBeenCalledTimes(2);
    expect(processMessages.endCycle).toHaveBeenCalledTimes(2);
  });
});

const dmarcXml = (dkim: string, spf: string) =>
  `<feedback><report_metadata /><record><row><policy_evaluated><dkim>${dkim}</dkim><spf>${spf}</spf></policy_evaluated></row></record></feedback>`;

const dmarcMessage = (
  id: string,
  attachment: Partial<
    NonNullable<GmailMessageResource['payload']['parts']>[number]
  > | null,
): GmailMessageResource => ({
  ...gmailResource(),
  id,
  payload: {
    ...gmailResource().payload,
    headers: [{ name: 'Subject', value: 'Report Domain: example.com' }],
    parts: attachment ? [attachment] : [],
  },
});

const crc32 = (bytes: Buffer) => {
  let checksum = 0xffffffff;
  for (const byte of bytes) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
  }
  return (checksum ^ 0xffffffff) >>> 0;
};

const zipAttachment = (filename: string, bytes: Buffer) => {
  const filenameBytes = Buffer.from(filename);
  const checksum = crc32(bytes);
  const localHeader = Buffer.alloc(30 + filenameBytes.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(0, 8);
  localHeader.writeUInt16LE(0, 10);
  localHeader.writeUInt16LE(0, 12);
  localHeader.writeUInt32LE(checksum, 14);
  localHeader.writeUInt32LE(bytes.length, 18);
  localHeader.writeUInt32LE(bytes.length, 22);
  localHeader.writeUInt16LE(filenameBytes.length, 26);
  filenameBytes.copy(localHeader, 30);
  const centralDirectory = Buffer.alloc(46 + filenameBytes.length);
  centralDirectory.writeUInt32LE(0x02014b50, 0);
  centralDirectory.writeUInt16LE(20, 4);
  centralDirectory.writeUInt16LE(20, 6);
  centralDirectory.writeUInt16LE(0, 8);
  centralDirectory.writeUInt16LE(0, 10);
  centralDirectory.writeUInt16LE(0, 12);
  centralDirectory.writeUInt16LE(0, 14);
  centralDirectory.writeUInt32LE(checksum, 16);
  centralDirectory.writeUInt32LE(bytes.length, 20);
  centralDirectory.writeUInt32LE(bytes.length, 24);
  centralDirectory.writeUInt16LE(filenameBytes.length, 28);
  filenameBytes.copy(centralDirectory, 46);
  const endOfCentralDirectory = Buffer.alloc(22);
  endOfCentralDirectory.writeUInt32LE(0x06054b50, 0);
  endOfCentralDirectory.writeUInt16LE(1, 8);
  endOfCentralDirectory.writeUInt16LE(1, 10);
  endOfCentralDirectory.writeUInt32LE(centralDirectory.length, 12);
  endOfCentralDirectory.writeUInt32LE(localHeader.length + bytes.length, 16);
  return Buffer.concat([
    localHeader,
    bytes,
    centralDirectory,
    endOfCentralDirectory,
  ]);
};

const topLevelDmarcMessage = (
  id: string,
  filename: string | undefined,
  mimeType: string,
  attachmentId: string | undefined,
): GmailMessageResource => {
  const baseMessage = dmarcMessage(id, null);
  return {
    ...baseMessage,
    payload: {
      ...baseMessage.payload,
      mimeType,
      ...(filename ? { filename } : {}),
      body: attachmentId ? { attachmentId } : baseMessage.payload.body,
      parts: [],
    },
  };
};

const consumedCodeConfig = (waitMinutes = 5): InboundServeConfig => ({
  ...config,
  gmail: {
    ...config.gmail,
    consumedCodeNotice: {
      subjectIncludesAny: ['verification code'],
      labelName: 'consumed-code-label',
      waitMinutes,
    },
  },
});

const consumedCodeMessage = (
  id: string,
  overrides: Partial<GmailMessageResource> = {},
): GmailMessageResource => ({
  ...gmailResource(),
  id,
  payload: {
    ...gmailResource().payload,
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'Subject', value: 'Your VERIFICATION CODE is ready' },
    ],
  },
  ...overrides,
});

const consumedCodeHoldsOf = (state: InboundServeState) =>
  state.consumedCodeHolds ?? [];

const gmailHistoryCursorObtainedAtIsoOf = (state: InboundServeState) =>
  state.gmailHistoryCursorObtainedAtIso;

const delivery = (data: unknown): InboundPushDelivery => ({
  ackId: 'ack-1',
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(JSON.stringify(data)).toString('base64'),
});

const gmailResource = (
  overrides: Partial<GmailMessageResource> = {},
): GmailMessageResource => ({
  id: 'm1',
  threadId: 't1',
  internalDate: String(Date.UTC(2026, 11, 13)),
  labelIds: [],
  ...overrides,
  payload: {
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'Subject', value: 'subject' },
    ],
    mimeType: 'text/plain',
    body: { data: Buffer.from('body').toString('base64url') },
    ...overrides.payload,
  },
});

const groupRelayedMessage = (
  overrides: Partial<GmailMessageResource> = {},
): GmailMessageResource => ({
  ...gmailResource(),
  ...overrides,
  payload: {
    ...gmailResource().payload,
    headers: [
      { name: 'From', value: 'Sample Sender <group@example.com>' },
      { name: 'X-Google-Group-Id', value: '123456789' },
      { name: 'X-Original-Sender', value: 'mailbox@example.com' },
      { name: 'Message-ID', value: '<group-message@example.com>' },
      ...(overrides.payload?.headers ?? []),
    ],
    ...overrides.payload,
  },
});

const calendarBookingNoticeMessage = (
  subject: string,
  overrides: Partial<GmailMessageResource> = {},
): GmailMessageResource => ({
  ...gmailResource(),
  labelIds: ['SENT', 'INBOX'],
  ...overrides,
  payload: {
    ...gmailResource().payload,
    headers: [
      { name: 'From', value: 'Mailbox <mailbox@example.com>' },
      {
        name: 'Sender',
        value: 'Google Calendar <calendar-notification@google.com>',
      },
      { name: 'Reply-To', value: 'mailbox@example.com' },
      { name: 'To', value: 'mailbox@example.com, booker@example.com' },
      { name: 'Subject', value: subject },
      { name: 'Message-ID', value: '<calendar-booking@google.com>' },
      ...(overrides.payload?.headers ?? []),
    ],
    ...overrides.payload,
  },
});

const message = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 't1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00.000Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
  threadHeaders: 'noReplyHeader',
  ...overrides,
});

class FakeState {
  state: InboundServeState = {
    serviceStartedAtIso: '2026-12-12T23:00:00Z',
    gmailHistoryId: 'h0',
    gmailLastSuccessAtIso: '2026-12-12T23:59:00Z',
    gmailMessagesListedAtIso: '2026-12-12T23:59:00Z',
    chatLastSuccessAtIso: '2026-12-12T23:59:00Z',
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso: [],
    ...Object.assign(
      {},
      {
        gmailHeldDeliveriesPending: false,
        chatHeldDeliveriesPending: false,
      },
    ),
  };
  writes = 0;
  changes: Array<Partial<InboundServeState>> = [];
  load() {
    return this.state;
  }
  update(change: (current: typeof this.state) => Partial<typeof this.state>) {
    const next = change(this.state);
    this.changes.push(next);
    this.state = { ...this.state, ...next };
    this.writes += 1;
    return this.state;
  }
}

const dependencies = (overrides: Record<string, unknown> = {}) => {
  const state = new FakeState();
  const acked: string[] = [];
  const labels: string[] = [];
  const logs: string[] = [];
  const processMessages = {
    isProcessed: jest.fn().mockResolvedValue(false),
    execute: jest.fn().mockResolvedValue({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      triageUsages: [],
    }),
  };
  const recordIngestResult = jest.fn().mockResolvedValue(undefined);
  const pendingRecords: PendingRecord[] = [];
  const pendingIngestRecordRepository = {
    records: pendingRecords,
    load: jest.fn(async (): Promise<PendingRecord[]> => pendingRecords),
    save: jest.fn(async (records: PendingRecord[]): Promise<void> => {
      pendingRecords.splice(0, pendingRecords.length, ...records);
    }),
  };
  const deps = {
    processMessages,
    project: {
      projectCode: 'example',
      taskRepository: 'example/tasks',
      projectUrl: 'https://github.com/users/example/projects/7',
      criteriaFilePath: '/tmp/criteria',
      skipLabelIds: [],
      newTaskLabelNames: [],
      newTaskLabelRules: [],
    },
    triageModel: 'model',
    loadCriteriaText: () => 'criteria',
    config,
    pushSubscription: {
      pull: jest.fn(),
      acknowledge: jest.fn(async (_name: string, ids: string[]) => {
        if (ids.length === 0 || ids.some((id) => id === ''))
          throw new Error('ackIds must be non-empty');
        acked.push(...ids);
      }),
    },
    gmailApi: {
      listHistoryMessageIds: jest.fn().mockResolvedValue({
        kind: 'ok',
        historyId: 'h1',
        messageIds: ['m1'],
        otherMessageIds: [],
      }),
      listMessageIdsSince: jest.fn().mockResolvedValue([]),
      findThreadIdByRfcMessageId: jest.fn().mockResolvedValue(null),
      currentHistoryId: jest.fn().mockResolvedValue('h1'),
      getMessage: jest.fn().mockResolvedValue({}),
      getAttachment: jest.fn(),
      ensureLabelIds: jest.fn().mockResolvedValue({ 'no-action': 'label-1' }),
      addLabel: jest.fn(async (_messageId: string, labelId: string) => {
        labels.push(labelId);
      }),
      renewWatch: jest
        .fn()
        .mockResolvedValue({ expiresAtIso: '2026-12-14T00:00:00Z' }),
    },
    chatSubscriptionApi: {
      ensureSubscription: jest.fn().mockResolvedValue({
        name: 'subscriptions/chat',
        expireTimeIso: '2026-12-14T00:00:00Z',
      }),
    },
    stateRepository: state,
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
      createStallIssue: jest
        .fn()
        .mockResolvedValue('https://github.com/example/tasks/issues/2'),
    },
    logWriter: { write: jest.fn((line: string) => logs.push(line)) },
    clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
    recordIngestResult,
    pendingIngestRecordRepository,
    dryRun: false,
    ...overrides,
  };
  return {
    deps,
    state,
    acked,
    labels,
    logs,
    processMessages,
    recordIngestResult,
    pendingIngestRecordRepository,
  };
};

describe('ServeInboundMessagesUseCase history and concurrency', () => {
  it('does not process an old message found only in other history records', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-old',
          messageIds: [],
          otherMessageIds: ['old-only'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'old-only',
            internalDate: String(Date.parse('2026-12-17T00:00:00Z')),
          }),
        ),
      },
    });
    deps.clock.nowIso.mockReturnValue('2026-12-21T05:18:20Z');
    Object.assign(state.state, {
      gmailHistoryCursorObtainedAtIso: '2026-12-21T04:18:00.000Z',
    });
    state.state.gmailMessagesListedAtIso = '2026-12-21T04:18:20Z';
    state.state.gmailListFloorIso = '2026-12-12T23:59:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-old' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
  });

  it('processes a newly arrived message found only in other history records once', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-new',
          messageIds: [],
          otherMessageIds: ['new-only'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'new-only',
            internalDate: String(Date.parse('2026-12-21T04:18:20Z')),
          }),
        ),
      },
    });
    deps.clock.nowIso.mockReturnValue('2026-12-21T05:18:20Z');
    state.state.gmailMessagesListedAtIso = '2026-12-21T04:18:20Z';
    state.state.gmailListFloorIso = '2026-12-21T04:00:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-new' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          message({
            messageId: 'new-only',
            sentAtIso: '2026-12-21T04:18:20.000Z',
          }),
        ],
      }),
    );
  });

  it('processes a message that arrived after the persisted cursor obtained time, even when the cycle runs an hour or more later', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-next',
          messageIds: [],
          otherMessageIds: ['arrival-0430'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'arrival-0430',
            internalDate: String(Date.parse('2026-12-21T04:30:00Z')),
          }),
        ),
      },
    });
    Object.assign(state.state, {
      gmailHistoryCursorObtainedAtIso: '2026-12-21T04:18:00.000Z',
      gmailMessagesListedAtIso: '2026-12-14T00:00:00Z',
      gmailListFloorIso: '2026-12-14T00:00:00Z',
    });
    deps.clock.nowIso.mockReturnValue('2026-12-21T07:00:00.000Z');
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-next' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('persists the cursor obtained time read before the history listing when the cursor advances', async () => {
    const { deps, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-next',
          messageIds: [],
          otherMessageIds: [],
        }),
      },
    });
    Object.assign(state.state, {
      gmailHistoryCursorObtainedAtIso: '2026-12-21T04:18:00.000Z',
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    deps.clock.nowIso
      .mockReset()
      .mockReturnValueOnce('2026-12-21T06:00:00.000Z')
      .mockReturnValueOnce('2026-12-21T06:50:00.000Z')
      .mockReturnValue('2026-12-21T07:00:00.000Z');

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-next' }),
    ]);

    expect(state.state.gmailHistoryId).toBe('h-next');
    expect(gmailHistoryCursorObtainedAtIsoOf(state.state)).toBe(
      '2026-12-21T06:00:00.000Z',
    );
  });

  it('persists the baseline cursor obtained time read before the profile call', async () => {
    const { deps, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('h-baseline'),
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-baseline',
          messageIds: [],
          otherMessageIds: [],
        }),
      },
    });
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    deps.clock.nowIso
      .mockReset()
      .mockReturnValueOnce('2026-12-21T06:00:00.000Z')
      .mockReturnValueOnce('2026-12-21T06:40:00.000Z')
      .mockReturnValue('2026-12-21T07:00:00.000Z');

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-baseline' }),
    ]);

    expect(state.state.gmailHistoryId).toBe('h-baseline');
    expect(gmailHistoryCursorObtainedAtIsoOf(state.state)).toBe(
      '2026-12-21T06:00:00.000Z',
    );
  });

  it('anchors a baseline cycle on the baseline cursor obtained time, not on an old service start', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('h-baseline'),
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-baseline-next',
          messageIds: [],
          otherMessageIds: ['old-label-0'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'old-label-0',
            internalDate: String(Date.parse('2026-12-16T00:00:00Z')),
          }),
        ),
      },
    });
    Object.assign(state.state, {
      gmailHistoryId: null,
      serviceStartedAtIso: '2026-12-10T00:00:00.000Z',
      gmailMessagesListedAtIso: null,
      gmailHistoryCursorObtainedAtIso: undefined,
      gmailListFloorIso: '2026-12-01T00:00:00.000Z',
    });
    deps.clock.nowIso
      .mockReset()
      .mockReturnValueOnce('2026-12-09T00:00:00.000Z')
      .mockReturnValueOnce('2026-12-21T06:40:00.000Z')
      .mockReturnValueOnce('2026-12-21T06:40:00.000Z')
      .mockReturnValueOnce('2026-12-21T06:40:00.000Z')
      .mockReturnValue('2026-12-21T07:00:00.000Z');
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-baseline' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(state.state.gmailHistoryId).toBe('h-baseline-next');
    expect(gmailHistoryCursorObtainedAtIsoOf(state.state)).toBe(
      '2026-12-21T06:40:00.000Z',
    );
  });

  it('keeps the cursor obtained time when the cursor does not advance', async () => {
    const { deps, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h0',
          messageIds: [],
          otherMessageIds: [],
        }),
      },
    });
    Object.assign(state.state, {
      gmailHistoryCursorObtainedAtIso: '2026-12-21T04:18:00.000Z',
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h0' }),
    ]);

    expect(gmailHistoryCursorObtainedAtIsoOf(state.state)).toBe(
      '2026-12-21T04:18:00.000Z',
    );
  });

  it('does not process a message found only in other history records when it has no internal date', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-no-date',
          messageIds: [],
          otherMessageIds: ['no-date-only'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'no-date-only',
            internalDate: undefined,
          }),
        ),
      },
    });
    deps.clock.nowIso.mockReturnValue('2026-12-21T05:18:20Z');
    state.state.gmailMessagesListedAtIso = '2026-12-21T04:18:20Z';
    state.state.gmailListFloorIso = '2026-12-14T00:00:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-no-date' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
  });

  it('does not process an old never-processed message re-added to INBOX', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-inbox',
          messageIds: [],
          otherMessageIds: ['inbox-moved'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'inbox-moved',
            internalDate: String(Date.parse('2026-12-17T00:00:00Z')),
          }),
        ),
      },
    });
    deps.clock.nowIso.mockReturnValue('2026-12-21T05:18:20Z');
    state.state.gmailMessagesListedAtIso = '2026-12-21T04:18:20Z';
    state.state.gmailListFloorIso = '2026-12-12T23:59:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-inbox' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
  });

  it('processes a recent message re-added to INBOX once', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-inbox-recent',
          messageIds: [],
          otherMessageIds: ['inbox-moved-recent'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'inbox-moved-recent',
            internalDate: String(Date.parse('2026-12-21T04:30:00Z')),
          }),
        ),
      },
    });
    deps.clock.nowIso.mockReturnValue('2026-12-21T05:18:20Z');
    Object.assign(state.state, {
      gmailHistoryCursorObtainedAtIso: '2026-12-21T04:18:00.000Z',
      gmailMessagesListedAtIso: '2026-12-21T04:18:20Z',
      gmailListFloorIso: '2026-12-12T23:59:00Z',
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({
        emailAddress: 'user@example.com',
        historyId: 'h-inbox-recent',
      }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'uses the persisted obtained time instead of the listed time',
      gmailHistoryCursorObtainedAtIso: '2026-12-21T04:18:00Z',
      gmailMessagesListedAtIso: '2026-12-21T06:00:00Z',
      serviceStartedAtIso: '2026-12-21T00:00:00Z',
      internalDate: '2026-12-21T04:30:00.000Z',
      clockIso: '2026-12-21T07:00:00Z',
      expectedCalls: 1,
    },
    {
      name: 'falls back to the listed time when obtained time is absent',
      gmailHistoryCursorObtainedAtIso: undefined,
      gmailMessagesListedAtIso: '2026-12-21T05:00:00Z',
      serviceStartedAtIso: '2026-12-21T00:00:00Z',
      internalDate: '2026-12-21T04:30:00.000Z',
      clockIso: '2026-12-21T07:00:00Z',
      expectedCalls: 1,
    },
    {
      name: 'falls back to the service start when both stored times are absent',
      gmailHistoryCursorObtainedAtIso: undefined,
      gmailMessagesListedAtIso: null,
      serviceStartedAtIso: '2026-12-21T05:00:00Z',
      internalDate: '2026-12-21T04:30:00.000Z',
      clockIso: '2026-12-21T07:00:00Z',
      expectedCalls: 1,
    },
    {
      name: 'does not use a much later current clock',
      gmailHistoryCursorObtainedAtIso: '2026-12-21T05:00:00Z',
      gmailMessagesListedAtIso: '2026-12-21T04:00:00Z',
      serviceStartedAtIso: '2026-12-21T00:00:00Z',
      internalDate: '2026-12-21T04:30:00.000Z',
      clockIso: '2026-12-21T10:00:00Z',
      expectedCalls: 1,
    },
    {
      name: 'processes a message at the inclusive boundary',
      gmailHistoryCursorObtainedAtIso: '2026-12-21T05:00:00Z',
      gmailMessagesListedAtIso: '2026-12-21T04:00:00Z',
      serviceStartedAtIso: '2026-12-21T00:00:00Z',
      internalDate: '2026-12-21T04:00:00.000Z',
      clockIso: '2026-12-21T07:00:00Z',
      expectedCalls: 1,
    },
    {
      name: 'rejects a message one millisecond before the boundary',
      gmailHistoryCursorObtainedAtIso: '2026-12-21T05:00:00Z',
      gmailMessagesListedAtIso: '2026-12-21T04:00:00Z',
      serviceStartedAtIso: '2026-12-21T00:00:00Z',
      internalDate: '2026-12-21T03:59:59.999Z',
      clockIso: '2026-12-21T07:00:00Z',
      expectedCalls: 0,
    },
  ])(
    'anchors the other-history window on the persisted cursor obtained time, then the listed time, then the service start: $name',
    async ({
      gmailHistoryCursorObtainedAtIso,
      gmailMessagesListedAtIso,
      serviceStartedAtIso,
      internalDate,
      clockIso,
      expectedCalls,
    }) => {
      const { deps, processMessages, state } = dependencies({
        gmailApi: {
          ...dependencies().deps.gmailApi,
          listHistoryMessageIds: jest.fn().mockResolvedValue({
            kind: 'ok',
            historyId: 'h-fallback',
            messageIds: [],
            otherMessageIds: ['fallback-message'],
          }),
          getMessage: jest.fn().mockResolvedValue(
            gmailResource({
              id: 'fallback-message',
              internalDate: String(Date.parse(internalDate)),
            }),
          ),
        },
      });
      Object.assign(state.state, {
        gmailHistoryCursorObtainedAtIso,
        gmailMessagesListedAtIso,
        serviceStartedAtIso,
        gmailListFloorIso: '2026-12-14T00:00:00Z',
      });
      deps.clock.nowIso.mockReturnValue(clockIso);
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h-fallback' }),
      ]);

      expect(processMessages.execute).toHaveBeenCalledTimes(expectedCalls);
    },
  );

  it.each([
    {
      name: 'at the threshold',
      internalDate: '2026-12-21T04:18:20.000Z',
      expectedCalls: 1,
    },
    {
      name: 'one millisecond before the threshold',
      internalDate: '2026-12-21T04:18:19.999Z',
      expectedCalls: 0,
    },
  ])(
    'uses an inclusive one-hour threshold for other history records $name',
    async ({ internalDate, expectedCalls }) => {
      const { deps, processMessages, state } = dependencies({
        gmailApi: {
          ...dependencies().deps.gmailApi,
          listHistoryMessageIds: jest.fn().mockResolvedValue({
            kind: 'ok',
            historyId: 'h-boundary',
            messageIds: [],
            otherMessageIds: ['boundary-message'],
          }),
          getMessage: jest.fn().mockResolvedValue(
            gmailResource({
              id: 'boundary-message',
              internalDate: String(Date.parse(internalDate)),
            }),
          ),
        },
      });
      deps.clock.nowIso.mockReturnValue('2026-12-21T05:18:20Z');
      state.state.gmailMessagesListedAtIso = '2026-12-21T05:18:20Z';
      Object.assign(state.state, {
        gmailHistoryCursorObtainedAtIso: '2026-12-21T05:18:20Z',
      });
      state.state.gmailListFloorIso = '2026-12-21T00:00:00Z';
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h-boundary' }),
      ]);

      expect(processMessages.execute).toHaveBeenCalledTimes(expectedCalls);
    },
  );

  it.each([
    {
      name: 'sent before the list floor',
      internalDate: '2026-12-21T05:30:00.000Z',
      listFloorIso: '2026-12-21T06:00:00Z',
      expectedCalls: 0,
    },
    {
      name: 'sent at the list floor',
      internalDate: '2026-12-21T06:00:00.000Z',
      listFloorIso: '2026-12-21T06:00:00Z',
      expectedCalls: 1,
    },
  ])(
    'keeps the list floor gate for other history records $name',
    async ({ internalDate, listFloorIso, expectedCalls }) => {
      const { deps, processMessages, state } = dependencies({
        gmailApi: {
          ...dependencies().deps.gmailApi,
          listHistoryMessageIds: jest.fn().mockResolvedValue({
            kind: 'ok',
            historyId: 'h-floor',
            messageIds: [],
            otherMessageIds: ['floor-message'],
          }),
          getMessage: jest.fn().mockResolvedValue(
            gmailResource({
              id: 'floor-message',
              internalDate: String(Date.parse(internalDate)),
            }),
          ),
        },
      });
      deps.clock.nowIso.mockReturnValue('2026-12-21T07:00:00Z');
      state.state.gmailMessagesListedAtIso = '2026-12-21T05:00:00Z';
      state.state.gmailListFloorIso = listFloorIso;
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h-floor' }),
      ]);

      expect(processMessages.execute).toHaveBeenCalledTimes(expectedCalls);
    },
  );

  it.each([
    {
      name: 'ignores an earlier cycle clock',
      clockIso: '2026-12-21T05:30:00Z',
      internalDate: '2026-12-21T04:30:00.000Z',
      expectedCalls: 1,
    },
    {
      name: 'ignores a later cycle clock',
      clockIso: '2026-12-21T06:30:00Z',
      internalDate: '2026-12-21T04:30:00.000Z',
      expectedCalls: 1,
    },
  ])(
    'anchors the other-history threshold to the persisted cursor obtained time $name',
    async ({ clockIso, internalDate, expectedCalls }) => {
      const { deps, processMessages, state } = dependencies({
        gmailApi: {
          ...dependencies().deps.gmailApi,
          listHistoryMessageIds: jest.fn().mockResolvedValue({
            kind: 'ok',
            historyId: 'h-source',
            messageIds: [],
            otherMessageIds: ['source-message'],
          }),
          getMessage: jest.fn().mockResolvedValue(
            gmailResource({
              id: 'source-message',
              internalDate: String(Date.parse(internalDate)),
            }),
          ),
        },
      });
      deps.clock.nowIso.mockReturnValue(clockIso);
      Object.assign(state.state, {
        gmailHistoryCursorObtainedAtIso: '2026-12-21T05:30:00Z',
      });
      state.state.gmailMessagesListedAtIso = '2026-12-21T05:00:00Z';
      state.state.gmailListFloorIso = '2026-12-21T00:00:00Z';
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h-source' }),
      ]);

      expect(processMessages.execute).toHaveBeenCalledTimes(expectedCalls);
    },
  );

  it('does not move the other-history threshold when the clock advances during processing', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-clock-advance',
          messageIds: [],
          otherMessageIds: ['clock-advance-message'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'clock-advance-message',
            internalDate: String(Date.parse('2026-12-21T04:59:59Z')),
          }),
        ),
      },
    });
    deps.clock.nowIso
      .mockReturnValueOnce('2026-12-21T06:00:00Z')
      .mockReturnValue('2026-12-21T07:00:01Z');
    Object.assign(state.state, {
      gmailHistoryCursorObtainedAtIso: '2026-12-21T06:00:00Z',
    });
    state.state.gmailMessagesListedAtIso = '2026-12-21T05:59:59Z';
    state.state.gmailListFloorIso = '2026-12-21T00:00:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({
        emailAddress: 'user@example.com',
        historyId: 'h-clock-advance',
      }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
  });

  it('anchors the other-history threshold to the persisted cursor obtained time, not to the cycle clock', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-anchor',
          messageIds: [],
          otherMessageIds: ['messages-only-0530'],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'messages-only-0530',
            internalDate: String(Date.parse('2026-12-21T05:30:00Z')),
          }),
        ),
      },
      dryRun: true,
    });
    deps.clock.nowIso
      .mockReturnValueOnce('2026-12-21T05:59:00.000Z')
      .mockReturnValueOnce('2026-12-21T06:00:00.000Z')
      .mockReturnValue('2026-12-21T07:00:01.000Z');
    Object.assign(state.state, {
      gmailHistoryCursorObtainedAtIso: '2026-12-21T07:00:00Z',
    });
    state.state.gmailListFloorIso = '2026-12-14T00:00:00Z';
    state.state.gmailMessagesListedAtIso = '2026-12-21T04:00:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-anchor' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
  });

  it('processes fetched Gmail messages when only an old notification is pending', async () => {
    const { deps, state, processMessages } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('100'),
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: '101',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: '100' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [message()] }),
    );
    expect(state.state.gmailHistoryId).toBe('101');
  });

  it('loads pending ingest records once across concurrent Gmail and Chat runs', async () => {
    let resolveLoad: ((records: PendingRecord[]) => void) | undefined;
    const pendingRecordsLoad = new Promise<PendingRecord[]>((resolve) => {
      resolveLoad = resolve;
    });
    const pendingRecord: PendingRecord = {
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      messages: [message()],
      nowIso: '2026-12-13T00:01:00Z',
    };
    const pendingIngestRecordRepository = {
      records: [],
      load: jest.fn(() => pendingRecordsLoad),
      save: jest.fn().mockResolvedValue(undefined),
    };
    const { deps, recordIngestResult } = dependencies({
      pendingIngestRecordRepository,
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    const gmailRun = useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    const chatRun = useCase.handleChatDeliveries([]);

    await new Promise((resolve) => setImmediate(resolve));
    expect(pendingIngestRecordRepository.load).toHaveBeenCalledTimes(1);
    resolveLoad?.([pendingRecord]);
    await Promise.all([gmailRun, chatRun]);

    expect(recordIngestResult).toHaveBeenCalledTimes(1);
  });
});

describe('ServeInboundMessagesUseCase calendar attachment failures', () => {
  const calendarAttachmentMessage = (
    id: string,
    subject = 'Declined: Sample meeting',
  ): GmailMessageResource =>
    gmailResource({
      id,
      payload: {
        headers: [
          { name: 'From', value: 'guest@example.com' },
          { name: 'Subject', value: subject },
          { name: 'X-Google-Calendar-Notification', value: 'rsvpDeclined' },
          {
            name: 'Authentication-Results',
            value: 'mx.example.com; dkim=pass header.i=@google.com',
          },
        ],
        mimeType: 'multipart/mixed',
        parts: [
          {
            mimeType: 'text/calendar',
            body: { attachmentId: `attachment-${id}` },
          },
        ],
      },
    });

  it('continues the cycle, retries the failed decline, and does not ingest it as a task', async () => {
    const calendarMessage = (id: string): GmailMessageResource =>
      gmailResource({
        id,
        payload: {
          headers: [
            { name: 'From', value: 'guest@example.com' },
            { name: 'Subject', value: 'Declined: Sample meeting' },
            { name: 'X-Google-Calendar-Notification', value: 'rsvpDeclined' },
            {
              name: 'Authentication-Results',
              value: 'mx.example.com; dkim=pass header.i=@google.com',
            },
          ],
          mimeType: 'multipart/mixed',
          parts: [
            {
              mimeType: 'text/calendar',
              body: { attachmentId: `attachment-${id}` },
            },
          ],
        },
      });
    const processedMessageIds: string[] = [];
    const ingestedMessageIds: string[] = [];
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(async ({ messages }: { messages: InboundMessage[] }) => {
        processedMessageIds.push(
          ...messages.map((currentMessage) => currentMessage.messageId),
        );
        return {
          outcomes: messages.map((currentMessage) => ({
            messageKey: `gmail:${currentMessage.messageId}`,
            outcome: 'ignored' as const,
          })),
          triageUsages: [],
        };
      }),
    };
    const { deps, state } = dependencies({
      config: {
        ...config,
        calendarDecline: {
          ownerAddress: 'owner@example.com',
          internalDomains: ['internal.example.com'],
        },
      },
      processMessages,
      recordIngestResult: async ({
        messages,
      }: {
        messages: InboundMessage[];
      }) => {
        ingestedMessageIds.push(
          ...messages.map((currentMessage) => currentMessage.messageId),
        );
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['decline-1', 'mail-2'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            id === 'decline-1' ? calendarMessage(id) : gmailResource({ id }),
          ),
        getAttachment: jest
          .fn()
          .mockRejectedValue(new Error('attachment unavailable')),
      },
    });

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(processedMessageIds).toEqual(['mail-2']);
    expect(ingestedMessageIds).not.toContain('decline-1');
    expect(state.state.gmailPendingRetries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: 'decline-1' }),
      ]),
    );
  });

  it('ingests a Japanese-subject decline reply recognised by the rsvpDeclined header and a METHOD:REPLY calendar part', async () => {
    const declineIcs = [
      'BEGIN:VCALENDAR',
      'METHOD:REPLY',
      'BEGIN:VEVENT',
      'DTSTART:20270120T180000Z',
      'UID:event-id-1@google.com',
      'SUMMARY:Sample meeting',
      'ATTENDEE;PARTSTAT=DECLINED;CN=Guest:mailto:guest@example.com',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const declineMessage = gmailResource({
      id: 'decline-1',
      payload: {
        headers: [
          { name: 'From', value: 'guest@example.com' },
          { name: 'Subject', value: '辞退: Sample meeting' },
          { name: 'X-Google-Calendar-Notification', value: 'rsvpDeclined' },
          {
            name: 'Authentication-Results',
            value: 'mx.example.com; dkim=pass header.i=@google.com',
          },
        ],
        mimeType: 'multipart/mixed',
        parts: [
          {
            mimeType: 'text/calendar',
            body: { data: Buffer.from(declineIcs).toString('base64url') },
          },
        ],
      },
    });
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async ({ messages }: { messages: InboundMessage[] }) => ({
          outcomes: messages.map((message) => ({
            messageKey: `gmail:${message.messageId}`,
            outcome: 'ignored' as const,
          })),
          triageUsages: [],
        }),
      ),
    };
    const { deps, state } = dependencies({
      config: {
        ...config,
        calendarDecline: {
          ownerAddress: 'owner@example.com',
          internalDomains: ['internal.example.com'],
        },
      },
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['decline-1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(declineMessage),
        getAttachment: jest.fn(),
      },
    });
    state.state.gmailHistoryId = 'h0';

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();

    expect(deps.gmailApi.getAttachment).not.toHaveBeenCalled();
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          expect.objectContaining({
            messageId: 'decline-1',
            conversationId: 'calendar-decline:event-id-1',
            origin: 'calendarDecline',
          }),
        ],
      }),
    );
    expect(state.state.gmailPendingRetries ?? []).not.toContainEqual(
      expect.objectContaining({ messageId: 'decline-1' }),
    );
  });

  it('keeps the first failure time when a pending decline retry attachment fetch fails again', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async ({ messages }: { messages: InboundMessage[] }) => ({
          outcomes: messages.map((message) => ({
            messageKey: `gmail:${message.messageId}`,
            outcome: 'ignored' as const,
          })),
          triageUsages: [],
        }),
      ),
    };
    const { deps, state } = dependencies({
      config: {
        ...config,
        calendarDecline: {
          ownerAddress: 'owner@example.com',
          internalDomains: ['internal.example.com'],
        },
      },
      processMessages,
      clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:05:00Z') },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['mail-2'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            id === 'decline-1'
              ? calendarAttachmentMessage(id)
              : gmailResource({ id }),
          ),
        getAttachment: jest
          .fn()
          .mockRejectedValue(new Error('attachment unavailable')),
      },
    });
    state.state.gmailHistoryId = 'h0';
    state.state.gmailPendingRetries = [
      { messageId: 'decline-1', firstFailedAtIso: '2026-12-12T00:00:00Z' },
    ];

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();

    expect(deps.gmailApi.getAttachment).toHaveBeenCalled();
    expect(state.state.gmailPendingRetries).toEqual([
      { messageId: 'decline-1', firstFailedAtIso: '2026-12-12T00:00:00Z' },
    ]);
  });

  it('continues the cycle when a pending decline retry attachment fetch fails', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async ({ messages }: { messages: InboundMessage[] }) => ({
          outcomes: messages.map((message) => ({
            messageKey: `gmail:${message.messageId}`,
            outcome: 'ignored' as const,
          })),
          triageUsages: [],
        }),
      ),
    };
    const { deps, state, recordIngestResult } = dependencies({
      config: {
        ...config,
        calendarDecline: {
          ownerAddress: 'owner@example.com',
          internalDomains: ['internal.example.com'],
        },
      },
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['mail-2'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            id === 'decline-1'
              ? calendarAttachmentMessage(id)
              : gmailResource({ id }),
          ),
        getAttachment: jest
          .fn()
          .mockRejectedValue(new Error('attachment unavailable')),
      },
    });
    state.state.gmailHistoryId = 'h0';
    state.state.gmailPendingRetries = [
      { messageId: 'decline-1', firstFailedAtIso: '2026-12-12T00:00:00Z' },
    ];

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ messageId: 'mail-2' })],
      }),
    );
    expect(recordIngestResult).not.toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ messageId: 'decline-1' })],
      }),
    );
    expect(state.state.gmailPendingRetries).toContainEqual(
      expect.objectContaining({ messageId: 'decline-1' }),
    );
  });

  it('continues the cycle when a held decline recheck attachment fetch fails', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async ({ messages }: { messages: InboundMessage[] }) => ({
          outcomes: messages.map((message) => ({
            messageKey: `gmail:${message.messageId}`,
            outcome: 'ignored' as const,
          })),
          triageUsages: [],
        }),
      ),
    };
    const { deps, state } = dependencies({
      config: {
        ...consumedCodeConfig(0),
        calendarDecline: {
          ownerAddress: 'owner@example.com',
          internalDomains: ['internal.example.com'],
        },
      },
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['mail-2'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            id === 'decline-1'
              ? calendarAttachmentMessage(
                  id,
                  'Declined: verification code meeting',
                )
              : gmailResource({ id }),
          ),
        getAttachment: jest
          .fn()
          .mockRejectedValue(new Error('attachment unavailable')),
      },
    });
    state.state.gmailHistoryId = 'h0';
    state.state.consumedCodeHolds = [
      { messageId: 'decline-1', dueAtIso: '2026-12-13T00:00:00Z' },
    ];

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ messageId: 'mail-2' })],
      }),
    );
    expect(state.state.gmailPendingRetries).toContainEqual(
      expect.objectContaining({ messageId: 'decline-1' }),
    );
  });

  it('blocks a non-decline Gmail conversion failure without a decline retry', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [{ messageKey: 'gmail:mail-1', outcome: 'ignored' }],
        triageUsages: [],
      }),
    };
    const { deps, state } = dependencies({
      config: {
        ...config,
        calendarDecline: {
          ownerAddress: 'owner@example.com',
          internalDomains: ['internal.example.com'],
        },
      },
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['mail-1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(
          gmailResource({
            id: 'mail-1',
            payload: {
              headers: [
                { name: 'From', value: 'guest@example.com' },
                { name: 'Subject', value: 'Routine update' },
                {
                  name: 'Authentication-Results',
                  value: 'mx.example.com; dkim=pass header.i=@google.com',
                },
              ],
              mimeType: 'multipart/mixed',
              parts: [
                {
                  mimeType: 'text/calendar',
                  body: { attachmentId: 'attachment-mail-1' },
                },
              ],
            },
          }),
        ),
        getAttachment: jest
          .fn()
          .mockRejectedValue(new Error('attachment unavailable')),
      },
    });
    state.state.gmailHistoryId = 'h0';

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(state.state.gmailPendingRetries ?? []).not.toContainEqual(
      expect.objectContaining({ messageId: 'mail-1' }),
    );
    expect(state.state.gmailHistoryId).toBe('h1');
    expect(deps.pushSubscription.acknowledge).toHaveBeenCalledTimes(1);
    await expect(
      new ServeInboundMessagesUseCase(deps).handleChatDeliveries([]),
    ).resolves.toBeUndefined();
  });
});

describe('ServeInboundMessagesUseCase', () => {
  it('passes through empty Gmail units with skipped acknowledgements when DMARC skipping is off', async () => {
    const { deps } = dependencies();
    const unit = {
      ackIds: ['skipped-ack'],
      publishTimeIso: '2026-12-13T00:00:00Z',
      messages: [],
    };
    const useCase = new ServeInboundMessagesUseCase(deps);
    const prepared = await useCase.prepareGmailUnits([unit], null);
    expect(prepared).toBeInstanceOf(Array);
    expect(prepared[0]).toBe(unit);
    expect(prepared[0].ackIds).toEqual(['skipped-ack']);
  });

  it('skips an all-pass DMARC aggregate report and applies the no-action label', async () => {
    const { deps, processMessages, logs, labels } = dependencies({
      config: dmarcConfig(true),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['dmarc-1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(
          dmarcMessage('dmarc-1', {
            filename: 'aggregate.xml',
            body: { attachmentId: 'attachment-1' },
          }),
        ),
        getAttachment: jest
          .fn()
          .mockResolvedValue(Buffer.from(dmarcXml('pass', 'fail'))),
        ensureLabelIds: jest
          .fn()
          .mockResolvedValue({ 'no-action': 'no-action-id' }),
        addLabel: jest.fn(async (_messageId: string, labelId: string) => {
          labels.push(labelId);
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(deps.gmailApi.getAttachment).toHaveBeenCalledWith(
      'dmarc-1',
      'attachment-1',
    );
    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(labels).toEqual(['no-action-id']);
    expect(logs).toContainEqual(
      expect.stringContaining('dmarcAggregateAllPass'),
    );
  });

  it.each([
    {
      filename: 'foo.zip',
      mimeType: 'application/zip',
      attachment: zipAttachment(
        'aggregate.xml',
        Buffer.from(dmarcXml('pass', 'fail')),
      ),
    },
    {
      filename: 'aggregate.xml',
      mimeType: 'application/xml',
      attachment: Buffer.from(dmarcXml('pass', 'fail')),
    },
    {
      filename: 'aggregate.xml.gz',
      mimeType: 'application/gzip',
      attachment: gzipSync(Buffer.from(dmarcXml('pass', 'fail'))),
    },
  ])(
    'skips an all-pass DMARC report in a top-level $filename payload',
    async ({ filename, mimeType, attachment }) => {
      const { deps, processMessages, logs, labels } = dependencies({
        config: dmarcConfig(true),
        gmailApi: {
          ...dependencies().deps.gmailApi,
          listHistoryMessageIds: jest.fn().mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['dmarc-top-level-pass'],
            otherMessageIds: [],
          }),
          getMessage: jest
            .fn()
            .mockResolvedValue(
              topLevelDmarcMessage(
                'dmarc-top-level-pass',
                filename,
                mimeType,
                'attachment-top-level-pass',
              ),
            ),
          getAttachment: jest.fn().mockResolvedValue(attachment),
          ensureLabelIds: jest
            .fn()
            .mockResolvedValue({ 'no-action': 'no-action-id' }),
          addLabel: jest.fn(async (_messageId: string, labelId: string) => {
            labels.push(labelId);
          }),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]);

      expect(deps.gmailApi.getAttachment).toHaveBeenCalledWith(
        'dmarc-top-level-pass',
        'attachment-top-level-pass',
      );
      expect(processMessages.execute).not.toHaveBeenCalled();
      expect(labels).toEqual(['no-action-id']);
      expect(logs).toContainEqual(
        expect.stringContaining('dmarcAggregateAllPass'),
      );
    },
  );

  it.each([
    {
      name: 'a zip-named payload without an attachment id',
      message: topLevelDmarcMessage(
        'dmarc-top-level-missing',
        'aggregate.zip',
        'application/zip',
        undefined,
      ),
      expectedReason: 'attachmentMissing',
      expectedFetches: 0,
    },
    {
      name: 'a plain top-level payload without a filename',
      message: topLevelDmarcMessage(
        'dmarc-top-level-plain',
        undefined,
        'text/plain',
        undefined,
      ),
      expectedReason: undefined,
      expectedFetches: 0,
    },
  ])(
    'triages $name without treating it as a fetched DMARC attachment',
    async ({ message, expectedReason, expectedFetches }) => {
      const { deps, processMessages, logs } = dependencies({
        config: dmarcConfig(true),
        gmailApi: {
          ...dependencies().deps.gmailApi,
          listHistoryMessageIds: jest.fn().mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [message.id],
            otherMessageIds: [],
          }),
          getMessage: jest.fn().mockResolvedValue(message),
          getAttachment: jest.fn().mockResolvedValue(Buffer.from('unused')),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]);

      expect(processMessages.execute).toHaveBeenCalledTimes(1);
      expect(deps.gmailApi.getAttachment).toHaveBeenCalledTimes(
        expectedFetches,
      );
      if (expectedReason) expect(logs.join('\n')).toContain(expectedReason);
    },
  );

  it('triages a DMARC aggregate report that has a record failing both checks', async () => {
    const { deps, processMessages } = dependencies({
      config: dmarcConfig(true),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['dmarc-2'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(
          dmarcMessage('dmarc-2', {
            filename: 'aggregate.xml',
            body: { attachmentId: 'attachment-2' },
          }),
        ),
        getAttachment: jest
          .fn()
          .mockResolvedValue(Buffer.from(dmarcXml('fail', 'fail'))),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(deps.gmailApi.getAttachment).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'missing attachment',
      message: dmarcMessage('dmarc-missing', null),
      attachmentResult: Buffer.from('unused'),
      expectedReason: 'attachmentMissing',
      expectedFetches: 0,
    },
    {
      name: 'corrupt gzip attachment',
      message: dmarcMessage('dmarc-corrupt', {
        filename: 'aggregate.xml.gz',
        body: { attachmentId: 'attachment-corrupt' },
      }),
      attachmentResult: Buffer.from('not gzip'),
      expectedReason: undefined,
      expectedFetches: 1,
    },
  ])(
    '$name is logged and sent to normal triage',
    async ({ message, attachmentResult, expectedReason, expectedFetches }) => {
      const { deps, processMessages, logs } = dependencies({
        config: dmarcConfig(true),
        gmailApi: {
          ...dependencies().deps.gmailApi,
          listHistoryMessageIds: jest.fn().mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [message.id],
            otherMessageIds: [],
          }),
          getMessage: jest.fn().mockResolvedValue(message),
          getAttachment: jest.fn().mockResolvedValue(attachmentResult),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]);

      expect(processMessages.execute).toHaveBeenCalledTimes(1);
      expect(deps.gmailApi.getAttachment).toHaveBeenCalledTimes(
        expectedFetches,
      );
      const parseFailureLog = logs.find((line) => line.includes(message.id));
      expect(parseFailureLog).toEqual(expect.any(String));
      if (expectedReason) expect(parseFailureLog).toContain(expectedReason);
    },
  );

  it('does not fetch a DMARC attachment when the feature is disabled', async () => {
    const { deps, processMessages } = dependencies({
      config: dmarcConfig(false),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['dmarc-off'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(
          dmarcMessage('dmarc-off', {
            filename: 'aggregate.xml',
            body: { attachmentId: 'attachment-off' },
          }),
        ),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(deps.gmailApi.getAttachment).not.toHaveBeenCalled();
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('applies consumedByAgent when a matching message already has the configured label', async () => {
    const appliedLabels: string[] = [];
    const { deps, processMessages, state, logs } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        addLabel: jest.fn(async (_messageId: string, labelId: string) => {
          appliedLabels.push(labelId);
        }),
        getMessage: jest
          .fn()
          .mockResolvedValue(
            consumedCodeMessage('m1', { labelIds: ['consumed-label-id'] }),
          ),
        ensureLabelIds: jest.fn().mockResolvedValue({
          'consumed-code-label': 'consumed-label-id',
          'no-action': 'no-action-id',
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(appliedLabels).toEqual(['no-action-id']);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
    expect(logs).toContainEqual(
      expect.stringContaining('"outcome":"consumedByAgent"'),
    );
  });

  it('holds a matching message before its due time while processing other messages immediately', async () => {
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) =>
          id === 'm1'
            ? consumedCodeMessage(id)
            : {
                ...gmailResource(),
                id,
                payload: { ...gmailResource().payload },
              },
        ),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ messageId: 'm2' })],
      }),
    );
    expect(consumedCodeHoldsOf(state.state)).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);
  });

  it('rechecks a held message and applies consumedByAgent when it gains the label', async () => {
    let labelled = false;
    const appliedLabels: string[] = [];
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        addLabel: jest.fn(async (_messageId: string, labelId: string) => {
          appliedLabels.push(labelId);
        }),
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockImplementation(async () =>
          consumedCodeMessage('m1', {
            labelIds: labelled ? ['consumed-label-id'] : [],
          }),
        ),
        ensureLabelIds: jest.fn().mockResolvedValue({
          'consumed-code-label': 'consumed-label-id',
          'no-action': 'no-action-id',
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    labelled = true;
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');
    await useCase.sweepGmail();

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
    expect(appliedLabels).toContain('no-action-id');
  });

  it('rechecks a held message and triages it normally when it remains unlabelled', async () => {
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    processMessages.execute.mockClear();
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');
    await useCase.sweepGmail();

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('releases pending consumed-code holds through normal triage when the notice is removed from config', async () => {
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(consumedCodeHoldsOf(state.state)).toHaveLength(1);

    deps.config = config;
    processMessages.execute.mockClear();
    await useCase.sweepGmail();

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('keeps a due hold when the recheck fetch fails and retries it on the next sweep', async () => {
    const getMessage = jest
      .fn()
      .mockResolvedValueOnce(consumedCodeMessage('m1'))
      .mockRejectedValueOnce(new Error('temporary Gmail failure'))
      .mockResolvedValueOnce(consumedCodeMessage('m1'));
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage,
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');
    await expect(useCase.sweepGmail()).rejects.toThrow(
      'Gmail message get (message m1) failed: temporary Gmail failure',
    );

    expect(consumedCodeHoldsOf(state.state)).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);
    await useCase.sweepGmail();

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('keeps every due hold when a later hold fetch fails in the same sweep', async () => {
    const getMessage = jest
      .fn()
      .mockImplementation((id: string) =>
        id === 'm1'
          ? Promise.resolve(consumedCodeMessage('m1'))
          : id === 'm2'
            ? Promise.resolve(consumedCodeMessage('m2'))
            : Promise.reject(new Error('unexpected message')),
      );
    const { deps, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        }),
        getMessage,
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');
    getMessage.mockImplementationOnce(() =>
      Promise.resolve(consumedCodeMessage('m1')),
    );
    getMessage.mockImplementationOnce(() =>
      Promise.reject(new Error('temporary Gmail failure')),
    );

    await expect(useCase.sweepGmail()).rejects.toThrow(
      'Gmail message get (message m2) failed: temporary Gmail failure',
    );

    expect(consumedCodeHoldsOf(state.state)).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
      { messageId: 'm2', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);
  });

  it('keeps a due hold when triage fails after its message was fetched', async () => {
    const { deps, state } = dependencies({
      config: consumedCodeConfig(),
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockRejectedValueOnce(new Error('triage runner down'))
          .mockResolvedValue({
            outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
            triageUsages: [],
          }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await expect(useCase.sweepGmail()).rejects.toThrow(
      'Inbound message processing failed: triage runner down',
    );
    expect(consumedCodeHoldsOf(state.state)).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);

    await useCase.sweepGmail();

    expect(deps.processMessages.execute).toHaveBeenCalledTimes(2);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('keeps a due hold when its own triage outcome is rateLimited', async () => {
    const { deps, state } = dependencies({
      config: consumedCodeConfig(),
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'rateLimited' }],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await useCase.sweepGmail();

    expect(consumedCodeHoldsOf(state.state)).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);
  });

  it('keeps a due hold when its own triage outcome is failed', async () => {
    const { deps, state } = dependencies({
      config: consumedCodeConfig(),
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'failed',
              reason: 'triage failed',
            },
          ],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await expect(useCase.sweepGmail()).rejects.toThrow('triage failed');
    expect(consumedCodeHoldsOf(state.state)).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);
  });

  it('applies a sibling outcome that creates no task after a rate limit in the same cycle', async () => {
    const appliedLabels: string[] = [];
    let getMessageCall = 0;
    const { deps, state, logs } = dependencies({
      config: consumedCodeConfig(),
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'rateLimited' }],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) => {
          getMessageCall += 1;
          if (getMessageCall <= 2) return consumedCodeMessage(id);
          return id === 'm1'
            ? consumedCodeMessage(id)
            : consumedCodeMessage(id, { labelIds: ['consumed-label-id'] });
        }),
        ensureLabelIds: jest.fn().mockResolvedValue({
          'consumed-code-label': 'consumed-label-id',
          'no-action': 'no-action-id',
        }),
        addLabel: jest.fn(async (_messageId: string, labelId: string) => {
          appliedLabels.push(labelId);
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await useCase.sweepGmail();

    const holds = consumedCodeHoldsOf(state.state);
    for (const messageId of ['m1', 'm2']) {
      const holdExists = holds.some((hold) => hold.messageId === messageId);
      const outcomeWasWritten = logs.some(
        (line) =>
          line.includes(`"messageId":"${messageId}"`) &&
          line.includes('"outcome"'),
      );
      expect(holdExists || outcomeWasWritten).toBe(true);
    }
    expect(appliedLabels).toContain('no-action-id');
    expect(holds).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);
  });

  it('processes a due hold in the same cycle after a rate limit on an earlier unit', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest
        .fn()
        .mockResolvedValueOnce({
          outcomes: [{ messageKey: 'gmail:m2', outcome: 'rateLimited' }],
          triageUsages: [],
        })
        .mockResolvedValue({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
          triageUsages: [],
        }),
    };
    const { deps, state } = dependencies({
      config: consumedCodeConfig(),
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h2',
            messageIds: ['m2'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h3',
            messageIds: [],
            otherMessageIds: [],
          }),
        getMessage: jest
          .fn()
          .mockImplementation((id: string) =>
            Promise.resolve(
              id === 'm1' ? consumedCodeMessage('m1') : gmailResource(),
            ),
          ),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await useCase.sweepGmail();

    expect(deps.processMessages.execute).toHaveBeenCalledTimes(2);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);

    await useCase.sweepGmail();

    expect(deps.processMessages.execute).toHaveBeenCalledTimes(2);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('acknowledges a delivery whose only message is consumed by the agent', async () => {
    const { deps, acked, processMessages } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest
          .fn()
          .mockResolvedValue(
            consumedCodeMessage('m1', { labelIds: ['consumed-label-id'] }),
          ),
        ensureLabelIds: jest.fn().mockResolvedValue({
          'consumed-code-label': 'consumed-label-id',
          'no-action': 'no-action-id',
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(deps.pushSubscription.acknowledge).toHaveBeenCalledTimes(1);
    expect(acked).toEqual(['ack-1']);
    expect(processMessages.execute).not.toHaveBeenCalled();
  });

  it('reloads an unexpired consumed-code hold after a restart and rechecks it when due', async () => {
    const first = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const firstUseCase = new ServeInboundMessagesUseCase(first.deps);
    await firstUseCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    const second = dependencies({
      config: consumedCodeConfig(),
      stateRepository: first.state,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h2',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const secondUseCase = new ServeInboundMessagesUseCase(second.deps);
    await secondUseCase.sweepGmail();
    expect(second.processMessages.execute).not.toHaveBeenCalled();
    second.deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');
    await secondUseCase.sweepGmail();

    expect(second.processMessages.execute).toHaveBeenCalledTimes(1);
    expect(consumedCodeHoldsOf(second.state.state)).toEqual([]);
  });

  it('does not delay a non-matching subject when consumed-code notice is configured', async () => {
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('keeps today’s behavior when consumed-code notice is absent', async () => {
    const { deps, processMessages, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
    expect(deps.gmailApi.ensureLabelIds).toHaveBeenCalledWith(['no-action']);
  });

  it('processes an already-due matching message immediately without recording a hold', async () => {
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(consumedCodeMessage('m1')),
      },
    });
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('removes a held message when it is gone at recheck without triaging it', async () => {
    const getMessage = jest
      .fn()
      .mockResolvedValueOnce(consumedCodeMessage('m1'))
      .mockResolvedValueOnce(null);
    const { deps, processMessages, state } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');
    await useCase.sweepGmail();

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(consumedCodeHoldsOf(state.state)).toEqual([]);
  });

  it('ensures the configured consumed-code label once for a configured batch', async () => {
    const { deps } = dependencies({
      config: consumedCodeConfig(),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            consumedCodeMessage(id, { labelIds: ['consumed-label-id'] }),
          ),
        ensureLabelIds: jest.fn().mockResolvedValue({
          'consumed-code-label': 'consumed-label-id',
          'no-action': 'no-action-id',
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(deps.gmailApi.ensureLabelIds).toHaveBeenCalledTimes(1);
    expect(deps.gmailApi.ensureLabelIds).toHaveBeenCalledWith(
      expect.arrayContaining(['consumed-code-label']),
    );
  });
  it('triages a Gmail message at service start, marks it processed, and acknowledges it', async () => {
    const processed = new Set<string>();
    const runTriage = jest.fn().mockResolvedValue({
      rawText: JSON.stringify({
        judgements: [
          { messageId: 'm1', category: 'ignore', candidateIssueUrl: null },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    });
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: async (
        input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
      ) =>
        new ProcessInboundMessagesUseCase({
          skippedMessageLog: { append: jest.fn(async () => undefined) },
          triageRepository: { runTriage },
          taskRepository: {
            searchOpenTasksMentioning: jest.fn().mockResolvedValue([]),
            searchOpenTasksRecordingConversation: jest
              .fn()
              .mockResolvedValue([]),
            findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
            commentOnTask: jest.fn().mockResolvedValue(undefined),
            createTask: jest.fn(),
          },
          processedStateRepository: {
            isProcessed: async (key: string) => processed.has(key),
            markProcessed: async (keys: string[]) => {
              keys.forEach((key) => processed.add(key));
            },
          },
          threadIdOfRfcMessageId: jest.fn(async () => null),
        }).execute(input),
    };
    const { deps, acked } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(runTriage).toHaveBeenCalledTimes(1);
    expect(processed).toEqual(new Set(['gmail:m1']));
    expect(acked).toEqual(['ack-1']);
  });

  it('acknowledges a history-listed Gmail message before the service start without triaging it', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
        triageUsages: [],
      }),
    };
    const { deps, acked } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue({
          ...gmailResource(),
          internalDate: String(Date.parse('2026-12-12T22:59:00Z')),
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(acked).toEqual(['ack-1']);
  });

  it('triages a history-listed Gmail message before the service start when the persisted floor is earlier', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
        triageUsages: [],
      }),
    };
    const { deps, acked, state } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue({
          ...gmailResource(),
          internalDate: String(Date.parse('2026-12-12T22:59:00Z')),
        }),
      },
    });
    state.state = { ...state.state, gmailListFloorIso: '2026-12-12T00:00:00Z' };
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(acked).toEqual(['ack-1']);
  });

  it('does not triage a history-listed Gmail message before the persisted floor', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
        triageUsages: [],
      }),
    };
    const { deps, acked, state } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue({
          ...gmailResource(),
          internalDate: String(Date.parse('2026-12-12T22:59:00Z')),
        }),
      },
    });
    state.state = { ...state.state, gmailListFloorIso: '2026-12-12T23:30:00Z' };
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(acked).toEqual(['ack-1']);
  });

  it('logs the reason and acknowledges a Gmail message carrying a configured skip label', async () => {
    const { deps, processMessages, logs, acked } = dependencies({
      project: {
        ...dependencies().deps.project,
        skipLabelIds: ['SKIP_LABEL'],
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue({
          ...gmailResource(),
          labelIds: ['SKIP_LABEL'],
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(acked).toEqual(['ack-1']);
    expect(logs).toEqual([
      '{"source":"gmail","messageId":"m1","outcome":"skipped","reason":"skipLabel","dryRun":false}\n',
    ]);
  });

  it('processes a group-relayed Gmail message with SENT without writing a skip line', async () => {
    const { deps, processMessages, logs } = dependencies({
      config: {
        ...config,
        gmail: { ...config.gmail, mailboxAddress: 'mailbox@example.com' },
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue({
          ...gmailResource(),
          labelIds: ['SENT'],
          payload: {
            ...gmailResource().payload,
            headers: [
              { name: 'From', value: 'Sample Sender <group@example.com>' },
              { name: 'X-Google-Group-Id', value: '123456789' },
            ],
          },
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'mailbox@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalled();
    expect(logs.filter((line) => line.includes('"outcome":"skipped"'))).toEqual(
      [],
    );
  });

  it('routes a SENT group-relayed message to triage without a sent-message lookup during Gmail delivery handling', async () => {
    const gmailApi = {
      ...dependencies().deps.gmailApi,
      getMessage: jest
        .fn()
        .mockResolvedValue(groupRelayedMessage({ labelIds: ['SENT'] })),
      listSentMessageIdsByRfcMessageId: jest.fn().mockResolvedValue(['m1']),
    };
    const { deps, processMessages } = dependencies({
      ownerSenderIds: ['owner@example.com'],
      config: {
        ...config,
        gmail: { ...config.gmail, mailboxAddress: 'mailbox@example.com' },
      },
      gmailApi,
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'mailbox@example.com', historyId: 'h1' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ isSentByMailbox: false })],
      }),
    );
    expect(gmailApi.listSentMessageIdsByRfcMessageId).not.toHaveBeenCalled();
  });

  it('routes a SENT group-relayed message to triage without a sent-message lookup during consumed-code rechecks', async () => {
    const heldMessage = groupRelayedMessage({
      labelIds: ['SENT'],
      payload: {
        ...groupRelayedMessage().payload,
        headers: [
          ...(groupRelayedMessage().payload.headers ?? []),
          { name: 'Subject', value: 'Your VERIFICATION CODE is ready' },
        ],
      },
    });
    const gmailApi = {
      ...dependencies().deps.gmailApi,
      getMessage: jest.fn().mockResolvedValue(heldMessage),
      listSentMessageIdsByRfcMessageId: jest.fn().mockResolvedValue(['m1']),
    };
    const { deps, processMessages, state } = dependencies({
      ownerSenderIds: ['owner@example.com'],
      config: {
        ...consumedCodeConfig(),
        gmail: {
          ...consumedCodeConfig().gmail,
          mailboxAddress: 'mailbox@example.com',
        },
      },
      gmailApi,
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'mailbox@example.com', historyId: 'h1' }),
    ]);
    expect(consumedCodeHoldsOf(state.state)).toHaveLength(1);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await useCase.sweepGmail();

    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ isSentByMailbox: false })],
      }),
    );
    expect(gmailApi.listSentMessageIdsByRfcMessageId).not.toHaveBeenCalled();
  });

  it.each([
    '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
    '予約をキャンセルしました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
  ])(
    'routes a SENT Google Calendar booking notice to triage during Gmail delivery handling: %s',
    async (subject) => {
      const { deps, processMessages, logs } = dependencies({
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest
            .fn()
            .mockResolvedValue(calendarBookingNoticeMessage(subject)),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]);

      expect(processMessages.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: [
            expect.objectContaining({ isSentByMailbox: false, subject }),
          ],
        }),
      );
      expect(
        logs.some((line) => line.includes('"reason":"sentByMailbox"')),
      ).toBe(false);
    },
  );

  it('routes a SENT Google Calendar booking notice to triage during consumed-code rechecks', async () => {
    const subject =
      '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)';
    const gmailApi = {
      ...dependencies().deps.gmailApi,
      getMessage: jest
        .fn()
        .mockResolvedValue(calendarBookingNoticeMessage(subject)),
    };
    const { deps, processMessages, state, logs } = dependencies({
      config: {
        ...consumedCodeConfig(),
        gmail: {
          ...consumedCodeConfig().gmail,
          consumedCodeNotice: {
            subjectIncludesAny: ['予約が完了しました'],
            labelName: 'consumed-code-label',
            waitMinutes: 5,
          },
        },
      },
      gmailApi,
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(consumedCodeHoldsOf(state.state)).toHaveLength(1);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await useCase.sweepGmail();

    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          expect.objectContaining({ isSentByMailbox: false, subject }),
        ],
      }),
    );
    expect(logs.some((line) => line.includes('"reason":"sentByMailbox"'))).toBe(
      false,
    );
  });

  it.each([
    'Invitation: Weekly sync',
    'Updated invitation: Weekly sync',
    'New invitation: Weekly sync',
    'Canceled event: Weekly sync',
    '招待状Weekly sync',
    '更新された招待Weekly sync',
    'キャンセルされた予定Weekly sync',
    '招待: Weekly sync - 2026/12/20 (日) 10:00 ～ 10:30 (JST) (guest@example.com)',
  ])(
    'skips a SENT Calendar invitation notice with reason sentByMailbox: %s',
    async (subject) => {
      const { deps, processMessages, logs } = dependencies({
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest
            .fn()
            .mockResolvedValue(calendarBookingNoticeMessage(subject)),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);

      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]);

      expect(processMessages.execute).not.toHaveBeenCalled();
      expect(
        logs.filter((line) => line.includes('"reason":"sentByMailbox"')),
      ).toHaveLength(1);
    },
  );

  it('skips a SENT Calendar invitation notice with reason sentByMailbox during consumed-code rechecks', async () => {
    const subject = 'Invitation: Weekly sync';
    const gmailApi = {
      ...dependencies().deps.gmailApi,
      getMessage: jest
        .fn()
        .mockResolvedValue(calendarBookingNoticeMessage(subject)),
    };
    const { deps, processMessages, state, logs } = dependencies({
      config: {
        ...consumedCodeConfig(),
        gmail: {
          ...consumedCodeConfig().gmail,
          consumedCodeNotice: {
            subjectIncludesAny: ['Invitation:'],
            labelName: 'consumed-code-label',
            waitMinutes: 5,
          },
        },
      },
      gmailApi,
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(consumedCodeHoldsOf(state.state)).toHaveLength(1);
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:05:00Z');

    await useCase.sweepGmail();

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(
      logs.filter((line) => line.includes('"reason":"sentByMailbox"')),
    ).toHaveLength(1);
  });

  it('passes criteria reloaded between processing batches to processMessages', async () => {
    const loadCriteriaText = jest
      .fn()
      .mockReturnValueOnce('criteria v1')
      .mockReturnValueOnce('criteria v2');
    const { deps, processMessages } = dependencies({ loadCriteriaText });
    const useCase = new ServeInboundMessagesUseCase(deps);
    const first = delivery({
      message: {
        name: 'spaces/s/messages/first',
        sender: { name: 'users/2' },
        createTime: '2026-12-13T00:02:00Z',
        text: 'first',
      },
    });
    const second = delivery({
      message: {
        name: 'spaces/s/messages/second',
        sender: { name: 'users/2' },
        createTime: '2026-12-13T00:03:00Z',
        text: 'second',
      },
    });

    await useCase.handleChatDeliveries([first]);
    await useCase.handleChatDeliveries([second]);

    expect(loadCriteriaText).toHaveBeenCalledTimes(2);
    expect(processMessages.execute).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ criteriaText: 'criteria v1' }),
    );
    expect(processMessages.execute).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ criteriaText: 'criteria v2' }),
    );
  });

  it('acks only after terminal processing and advances the Gmail cursor', async () => {
    const triageAvailability = jest.fn().mockReturnValue(true);
    const { deps, acked, state, processMessages } = dependencies({
      triageAvailability,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [message()] }),
    );
    expect(acked).toEqual(['ack-1']);
    expect(state.state.gmailHistoryId).toBe('h1');
    expect(triageAvailability).toHaveBeenCalledTimes(1);
  });

  it('records each processed unit with its outcomes, messages, and current time', async () => {
    const triageAvailability = jest.fn().mockReturnValue(true);
    const { deps, recordIngestResult } = dependencies({
      triageAvailability,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(recordIngestResult).toHaveBeenCalledTimes(1);
    expect(recordIngestResult).toHaveBeenCalledWith({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      messages: [message()],
      nowIso: '2026-12-13T00:01:00Z',
    });
  });

  it('does not record processed units in dry run', async () => {
    const { deps, recordIngestResult } = dependencies({
      dryRun: true,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(recordIngestResult).not.toHaveBeenCalled();
  });

  it('propagates record persistence failures with the operation name', async () => {
    const rejectingRecordIngestResult = jest
      .fn()
      .mockRejectedValue(new Error('record store unavailable'));
    const { deps } = dependencies({
      recordIngestResult: rejectingRecordIngestResult,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow(
      'Ingest record persistence failed: record store unavailable',
    );
    expect(rejectingRecordIngestResult).toHaveBeenCalledTimes(1);
  });

  it('retries records that failed to persist before the next Gmail cycle', async () => {
    const recordIngestResult = jest
      .fn()
      .mockRejectedValueOnce(new Error('record store unavailable'))
      .mockResolvedValueOnce(undefined);
    const listHistoryMessageIds = jest
      .fn()
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h1',
        messageIds: ['m1'],
        otherMessageIds: [],
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h2',
        messageIds: [],
        otherMessageIds: [],
      });
    const { deps, processMessages } = dependencies({
      recordIngestResult,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow(
      'Ingest record persistence failed: record store unavailable',
    );
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h2' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(recordIngestResult).toHaveBeenCalledTimes(2);
    expect(recordIngestResult.mock.calls[1]).toEqual(
      recordIngestResult.mock.calls[0],
    );
  });

  it('drains a persisted ingest retry queue after a restart', async () => {
    const firstRecordIngestResult = jest
      .fn()
      .mockRejectedValue(new Error('record store unavailable'));
    const sharedPendingIngestRecordRepository =
      dependencies().pendingIngestRecordRepository;
    const gmailApi = {
      ...dependencies().deps.gmailApi,
      getMessage: jest.fn().mockResolvedValue(gmailResource()),
    };
    const first = dependencies({
      recordIngestResult: firstRecordIngestResult,
      pendingIngestRecordRepository: sharedPendingIngestRecordRepository,
      gmailApi,
    });
    const firstUseCase = new ServeInboundMessagesUseCase(first.deps);
    await expect(
      firstUseCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow(
      'Ingest record persistence failed: record store unavailable',
    );

    const secondRecordIngestResult = jest.fn().mockResolvedValue(undefined);
    const second = dependencies({
      recordIngestResult: secondRecordIngestResult,
      pendingIngestRecordRepository: sharedPendingIngestRecordRepository,
      gmailApi,
    });
    const secondUseCase = new ServeInboundMessagesUseCase(second.deps);
    await secondUseCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h2' }),
    ]);

    expect(secondRecordIngestResult).toHaveBeenCalledTimes(2);
    expect(secondRecordIngestResult).toHaveBeenNthCalledWith(1, {
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      messages: [message()],
      nowIso: '2026-12-13T00:01:00Z',
    });
    expect(secondRecordIngestResult).toHaveBeenNthCalledWith(2, {
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      messages: [message()],
      nowIso: '2026-12-13T00:01:00Z',
    });
    expect(sharedPendingIngestRecordRepository.save).toHaveBeenLastCalledWith(
      [],
    );
    expect(second.processMessages.execute).toHaveBeenCalledTimes(1);
    expect(second.acked).toEqual(['ack-1']);
  });

  it('does not repeat side effects when persistence failure causes a Gmail redelivery', async () => {
    const processed = new Set<string>();
    const createTask = jest.fn().mockResolvedValue({
      issueUrl: 'https://github.com/example/tasks/issues/9',
      title: 'new',
    });
    const commentOnTask = jest.fn().mockResolvedValue(undefined);
    const runTriage = jest.fn().mockResolvedValue({
      rawText: JSON.stringify({
        judgements: [
          { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    });
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: async (
        input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
      ) =>
        new ProcessInboundMessagesUseCase({
          skippedMessageLog: { append: jest.fn(async () => undefined) },
          triageRepository: { runTriage },
          taskRepository: {
            searchOpenTasksMentioning: jest.fn().mockResolvedValue([]),
            searchOpenTasksRecordingConversation: jest
              .fn()
              .mockResolvedValue([]),
            findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
            commentOnTask,
            createTask,
          },
          processedStateRepository: {
            isProcessed: async (key: string) => processed.has(key),
            markProcessed: async (keys: string[]) => {
              keys.forEach((key) => processed.add(key));
            },
          },
          threadIdOfRfcMessageId: jest.fn(async () => null),
        }).execute(input),
    };
    const recordIngestResult = jest
      .fn()
      .mockRejectedValueOnce(new Error('record store unavailable'))
      .mockResolvedValue(undefined);
    const listHistoryMessageIds = jest
      .fn()
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h1',
        messageIds: ['m1'],
        otherMessageIds: [],
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h2',
        messageIds: ['m1'],
        otherMessageIds: [],
      });
    const { deps, acked } = dependencies({
      processMessages,
      recordIngestResult,
      pendingIngestRecordRepository:
        dependencies().pendingIngestRecordRepository,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
        ensureLabelIds: jest.fn().mockResolvedValue({
          'new-task': 'label-new-task',
          'no-action': 'label-no-action',
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    const firstDelivery = delivery({
      emailAddress: 'user@example.com',
      historyId: 'h1',
    });

    await expect(
      useCase.handleGmailDeliveries([firstDelivery]),
    ).rejects.toThrow(
      'Ingest record persistence failed: record store unavailable',
    );
    await useCase.handleGmailDeliveries([
      {
        ...firstDelivery,
        dataBase64: Buffer.from(
          JSON.stringify({
            emailAddress: 'user@example.com',
            historyId: 'h2',
          }),
        ).toString('base64'),
      },
    ]);

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledTimes(0);
    expect(createTask.mock.calls.length + commentOnTask.mock.calls.length).toBe(
      1,
    );
    expect(acked).toEqual(['ack-1']);
  });

  it('leaves pending messages untouched while triage is unavailable', async () => {
    const { deps, acked, state, logs, processMessages } = dependencies({
      triageAvailability: jest.fn().mockReturnValue(false),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    for (let cycle = 0; cycle < 6; cycle += 1)
      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]);

    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(acked).toEqual([]);
    expect(deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
    expect(state.state.gmailHistoryId).toBe('h0');
    expect(logs).toHaveLength(6);
  });

  it('does not ack or advance cursor when processing is unjudged or failed', async () => {
    const { deps, acked, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'failed',
              reason: 'triage failed',
            },
          ],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('triage failed');
    expect(acked).toEqual([]);
    expect(state.state.gmailHistoryId).toBe('h1');
  });

  it('uses listMessageIdsSince after history expiration', async () => {
    const { deps } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'historyExpired' }),
        listMessageIdsSince: jest.fn().mockResolvedValue([]),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(deps.gmailApi.listMessageIdsSince).toHaveBeenCalledWith(
      '2026-12-12T23:59:00Z',
    );
  });

  it.each([
    {
      name: 'Gmail history list',
      gmailApi: {
        listHistoryMessageIds: jest
          .fn()
          .mockRejectedValue(new Error('Requested entity was not found.')),
      },
      expected: 'Gmail history list failed: Requested entity was not found.',
    },
    {
      name: 'Gmail message get',
      gmailApi: {
        getMessage: jest
          .fn()
          .mockRejectedValue(new Error('Requested entity was not found.')),
      },
      expected:
        'Gmail message get (message m1) failed: Requested entity was not found.',
    },
  ])(
    '$name failures identify the operation',
    async ({ gmailApi, expected }) => {
      const { deps } = dependencies({
        gmailApi: { ...dependencies().deps.gmailApi, ...gmailApi },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      await expect(
        useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'u', historyId: 'h1' }),
        ]),
      ).rejects.toThrow(expected);
    },
  );

  it('does not triage duplicate or SENT messages', async () => {
    const { deps, processMessages, logs } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest
          .fn()
          .mockResolvedValue({ ...gmailResource(), labelIds: ['SENT'] }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(
      logs.filter((line) => {
        try {
          const parsed: unknown = JSON.parse(line);
          if (!isRecord(parsed)) return false;
          return (
            parsed.outcome === 'skipped' && parsed.reason === 'sentByMailbox'
          );
        } catch {
          return false;
        }
      }),
    ).toHaveLength(1);
  });

  it('performs zero writes in dry run while logging intended processing', async () => {
    const { deps, acked, state, logs } = dependencies({
      dryRun: true,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(acked).toEqual([]);
    expect(state.writes).toBe(0);
    expect(logs.join('\n')).toContain('dryRun');
  });

  it('logs and skips a listed message that was deleted before it could be fetched', async () => {
    const { deps, acked, logs, processMessages } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(null),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '5' }),
    ]);
    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(acked).toEqual(['ack-1']);
    expect(logs).toContain(
      'skipped Gmail message m1: no longer in the mailbox',
    );
  });

  it('persists a gone Gmail message id without duplicating its skip log', async () => {
    const { deps, state, logs } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(null),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '5' }),
    ]);

    expect(state.state).toEqual(
      expect.objectContaining({ gmailGoneMessageIds: ['m1'] }),
    );
    expect(
      logs.filter(
        (line) => line === 'skipped Gmail message m1: no longer in the mailbox',
      ),
    ).toHaveLength(1);
  });

  it('does not refetch a persisted gone Gmail message when a held history window is listed again', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [{ messageKey: 'gmail:live', outcome: 'rateLimited' }],
        triageUsages: [],
      }),
    };
    const { deps, state, logs } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['gone', 'live'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            id === 'gone' ? null : gmailResource({ id }),
          ),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    const gmailDelivery = delivery({ emailAddress: 'u', historyId: 'h1' });

    await useCase.handleGmailDeliveries([gmailDelivery]);
    await useCase.handleGmailDeliveries([gmailDelivery]);

    expect(
      deps.gmailApi.getMessage.mock.calls.filter(
        ([messageId]) => messageId === 'gone',
      ),
    ).toHaveLength(1);
    expect(state.state).toEqual(
      expect.objectContaining({ gmailGoneMessageIds: ['gone'] }),
    );
    expect(
      logs.filter(
        (line) =>
          line === 'skipped Gmail message gone: no longer in the mailbox',
      ),
    ).toHaveLength(1);
  });

  it('never sends an empty ack id for idle pulls or sweeps', async () => {
    const { deps, acked } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h2', messageIds: [] }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([]);
    await useCase.handleChatDeliveries([]);
    await useCase.sweepGmail();
    expect(deps.pushSubscription.acknowledge).not.toHaveBeenCalled();
    expect(acked).toEqual([]);
  });

  it('processes a message listed by a sweep when its push arrives later, exactly once', async () => {
    const triageAvailability = jest.fn().mockReturnValue(true);
    const { deps, state, processMessages } = dependencies({
      triageAvailability,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockImplementation(async (start) =>
            start === 'h0'
              ? { kind: 'history', historyId: 'h1', messageIds: ['m1'] }
              : { kind: 'history', historyId: 'h2', messageIds: [] },
          ),
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.sweepGmail();
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h2' }),
    ]);

    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [message()] }),
    );
    expect(state.state.gmailHistoryId).toBe('h2');
  });

  it('does not process again a message already processed by a sweep when its push arrives later', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
        triageUsages: [],
      }),
    };
    const { deps, state } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockImplementation(async (start) =>
            start === 'h0'
              ? { kind: 'history', historyId: 'h1', messageIds: ['m1'] }
              : { kind: 'history', historyId: 'h2', messageIds: [] },
          ),
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.sweepGmail();
    expect(state.state.gmailHistoryId).toBe('h1');

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h2' }),
    ]);

    expect(deps.gmailApi.listHistoryMessageIds).toHaveBeenCalledTimes(2);
    expect(deps.gmailApi.listHistoryMessageIds).toHaveBeenNthCalledWith(
      2,
      'h1',
    );
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [message()] }),
    );
    expect(state.state.gmailHistoryId).toBe('h2');
  });

  it('keeps a sweep with a null Gmail history cursor returning early without listing', async () => {
    const { deps, state } = dependencies();
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.sweepGmail();

    expect(deps.gmailApi.listHistoryMessageIds).not.toHaveBeenCalled();
    expect(state.state.gmailHistoryId).toBeNull();
  });

  it('acks only the real ack ids of a notification batch', async () => {
    const { deps, acked } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h3', messageIds: [] }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: 'h2' }), ackId: 'a1' },
      { ...delivery({ emailAddress: 'u', historyId: 'h3' }), ackId: 'a2' },
    ]);
    expect(acked).toEqual(['a1', 'a2']);
  });

  it('records chat success when a pull returns no messages', async () => {
    const { deps, state } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleChatDeliveries([]);
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    expect(state.state.gmailHistoryId).toBe('h0');
  });

  it('reopens the Gmail commit gate after a failed sweep with no retry', async () => {
    const { deps, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockRejectedValueOnce(new Error('temporary Gmail failure'))
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [],
          }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(useCase.sweepGmail()).rejects.toThrow(
      'temporary Gmail failure',
    );
    await useCase.sweepGmail();

    expect(state.state.gmailHistoryId).toBe('h1');
    expect(state.state.gmailMessagesListedAtIso).toBe('2026-12-13T00:01:00Z');
    expect(state.state.lastSweepAtIso).toBe('2026-12-13T00:01:00Z');
  });

  it('recovers chat success and clears its error after a failed cycle', async () => {
    const { deps, state, processMessages } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    processMessages.execute.mockRejectedValueOnce(
      new Error('temporary chat failure'),
    );
    useCase.noteFailure('chat', new Error('temporary chat failure'));

    await expect(
      useCase.handleChatDeliveries([
        delivery({
          message: {
            name: 'spaces/example/messages/m1',
            sender: { name: 'users/example' },
            createTime: '2026-12-13T00:00:00Z',
            text: 'message',
          },
        }),
      ]),
    ).rejects.toThrow('temporary chat failure');
    await useCase.handleChatDeliveries([]);

    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    deps.clock.nowIso.mockReturnValue('2026-12-13T01:00:01Z');
    await useCase.checkStalls();
    const calls = deps.stallIssueRepository.createStallIssue.mock.calls;
    expect(JSON.stringify(calls)).not.toContain('temporary chat failure');
  });

  it('shows the current Gmail baseline and skipped pending notifications in dry run', async () => {
    const { deps, state, logs, acked } = dependencies({
      dryRun: true,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('100'),
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '120' }),
      delivery({ emailAddress: 'u', historyId: '100' }),
    ]);
    expect(deps.gmailApi.listHistoryMessageIds).toHaveBeenCalledWith('100');
    const output = logs.join('\n');
    expect(output).toContain('historyId=120');
    expect(output).toContain('historyId=100');
    expect(output).toContain('skipped 1');
    expect(acked).toEqual([]);
    expect(state.writes).toBe(0);
  });

  it('baselines live Gmail from the current mailbox history and skips pending notifications at or before it', async () => {
    const { deps, state, acked, processMessages, logs } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('100'),
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '50' }), ackId: 'old' },
      { ...delivery({ emailAddress: 'u', historyId: '100' }), ackId: 'same' },
      { ...delivery({ emailAddress: 'u', historyId: '101' }), ackId: 'new' },
    ]);
    expect(deps.gmailApi.currentHistoryId).toHaveBeenCalledTimes(1);
    expect(deps.gmailApi.listHistoryMessageIds).toHaveBeenCalledWith('100');
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(acked).toEqual(['old', 'same', 'new']);
    expect(state.state.gmailHistoryId).toBe('h1');
    expect(logs.join('\n')).toContain('skipped 2');
  });

  it('uses the stored Gmail position instead of a smaller pending notification history id', async () => {
    const { deps, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: '100', messageIds: [] }),
      },
    });
    state.state.gmailHistoryId = '100';
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '50' }),
    ]);
    expect(deps.gmailApi.currentHistoryId).not.toHaveBeenCalled();
    expect(deps.gmailApi.listHistoryMessageIds).toHaveBeenCalledWith('100');
    expect(state.state.gmailHistoryId).toBe('100');
  });

  it('leaves a rate-limited delivery pending and creates one deduplicated issue', async () => {
    const rateLimited = {
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'rateLimited' }],
      triageUsages: [],
    };
    const { deps, acked } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue(rateLimited),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();
    expect(acked).toEqual([]);
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'inbound-message ingest rate limit exceeded',
      }),
    );
    deps.stallIssueRepository.findOpenStallIssueUrl.mockResolvedValue(
      'https://github.com/example/tasks/issues/3',
    );
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalledTimes(1);
  });

  it('logs a dry-run rate limit without creating an issue or throwing', async () => {
    const { deps, logs } = dependencies({
      dryRun: true,
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'rateLimited' }],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();
    expect(deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('rate');
  });

  it('names the GitHub stall issue lookup when the cap-reached report cannot be checked', async () => {
    const rateLimited = {
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'rateLimited' }],
      triageUsages: [],
    };
    const { deps } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue(rateLimited),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    deps.stallIssueRepository.findOpenStallIssueUrl.mockRejectedValue(
      new Error('lookup unavailable'),
    );
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('GitHub stall issue lookup failed: lookup unavailable');
  });

  it('names the serve state read when the state cannot be loaded', async () => {
    const { deps, state } = dependencies();
    jest.spyOn(state, 'load').mockImplementation(() => {
      throw new Error('state unreadable');
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('Serve state read failed: state unreadable');
  });

  it('names the serve state write when a task reservation cannot be saved', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(async (input: { reserveNewTask: () => boolean }) => {
        input.reserveNewTask();
        return { outcomes: [], triageUsages: [] };
      }),
    };
    const { deps, state } = dependencies({ processMessages });
    jest.spyOn(state, 'update').mockImplementation(() => {
      throw new Error('disk full');
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('Serve state write failed: disk full');
  });

  it('names the GitHub stall issue create when the cap-reached report cannot be created', async () => {
    const rateLimited = {
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'rateLimited' }],
      triageUsages: [],
    };
    const { deps } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue(rateLimited),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    deps.stallIssueRepository.createStallIssue.mockRejectedValue(
      new Error('create refused'),
    );
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('GitHub stall issue create failed: create refused');
  });

  it('names the inbound message processing when the triage run throws', async () => {
    const { deps } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockRejectedValue(new Error('triage runner down')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('Inbound message processing failed: triage runner down');
  });

  it('names the Gmail push parse for a notification without a history id', async () => {
    const { deps } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([delivery({ emailAddress: 'u' })]),
    ).rejects.toThrow(/^Gmail push parse failed: /);
  });

  it('names the Chat event parse for a payload that is not JSON', async () => {
    const { deps } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleChatDeliveries([
        {
          ackId: 'ack-1',
          publishTimeIso: '2026-12-13T00:00:00Z',
          attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
          dataBase64: Buffer.from('not json').toString('base64'),
        },
      ]),
    ).rejects.toThrow(/^Chat event parse failed: /);
  });

  it('names the Gmail label ensure with the message id when the label cannot be ensured', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [
          {
            messageKey: 'gmail:m1',
            outcome: 'taskCreated',
            issueUrl: 'https://github.com/example/tasks/issues/9',
          },
        ],
        triageUsages: [],
      }),
    };
    const { deps } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
        ensureLabelIds: jest.fn().mockRejectedValue(new Error('label down')),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('Gmail label ensure (message m1) failed: label down');
  });

  it('retries Gmail result labeling after a labeling failure instead of treating the message as processed', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [
          {
            messageKey: 'gmail:m1',
            outcome: 'taskCreated',
            issueUrl: 'https://github.com/example/tasks/issues/9',
          },
        ],
        triageUsages: [],
      }),
    };
    const addLabel = jest
      .fn()
      .mockRejectedValueOnce(new Error('label write failed'))
      .mockResolvedValue(undefined);
    const { deps, acked } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
        ensureLabelIds: jest.fn().mockResolvedValue({ 'new-task': 'label-2' }),
        addLabel,
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('label write failed');
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(acked).toEqual([]);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: 'h1' }),
    ]);

    expect(addLabel).toHaveBeenCalledTimes(2);
    expect(processMessages.execute).toHaveBeenCalledTimes(2);
    expect(acked).toEqual(['ack-1']);
  });

  it('names the failing message and a redacted reason when triage fails', async () => {
    const { deps } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'failed',
              reason:
                'model timed out with token=abc123 and ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456',
            },
          ],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow(
      'triage failed for message gmail:m1: model timed out with token=<redacted> and <redacted>',
    );
  });

  it('keeps processing while the new-task cap is full and applies the outcomes that create no task', async () => {
    const addLabel = jest.fn(async () => undefined);
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [
          { messageKey: 'gmail:m1', outcome: 'recordedToDigest' },
          { messageKey: 'gmail:m2', outcome: 'rateLimited' },
        ],
        triageUsages: [],
      }),
    };
    const { deps, state, acked, logs } = dependencies({
      project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 2 },
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'history',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
          historyId: '200',
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) => ({
          ...gmailResource(),
          id,
          threadId: `thread-${id}`,
        })),
        addLabel,
      },
    });
    state.state.gmailHistoryId = '100';
    state.state.recentNewTaskCreatedAtIso = [
      '2026-12-12T23:59:00Z',
      '2026-12-13T00:00:30Z',
    ];
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '200' }),
    ]);
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(logs.some((line) => /serve holding/.test(line))).toBe(false);
    expect(addLabel).toHaveBeenCalledTimes(1);
    expect(addLabel).toHaveBeenCalledWith('m1', 'label-1');
    expect(state.state.gmailHistoryId).toBe('100');
    expect(acked).toEqual([]);
  });

  it('applies each triage batch before the next batch is processed', async () => {
    const events: string[] = [];
    const addLabel = jest.fn(async (messageId: string) => {
      events.push(`label ${messageId}`);
    });
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async (input: {
          onBatchOutcomes?: (batch: {
            messages: { messageId: string }[];
            outcomes: { messageKey: string; outcome: string }[];
            triageUsages: { inputTokens: number; outputTokens: number }[];
          }) => Promise<void>;
        }) => {
          await input.onBatchOutcomes?.({
            messages: [{ messageId: 'm1' }],
            outcomes: [{ messageKey: 'gmail:m1', outcome: 'recordedToDigest' }],
            triageUsages: [],
          });
          events.push('second batch processed');
          await input.onBatchOutcomes?.({
            messages: [{ messageId: 'm2' }],
            outcomes: [{ messageKey: 'gmail:m2', outcome: 'recordedToDigest' }],
            triageUsages: [],
          });
          return { outcomes: [], triageUsages: [] };
        },
      ),
    };
    const { deps, state } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'history',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
          historyId: '200',
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) => ({
          ...gmailResource(),
          id,
          threadId: `thread-${id}`,
        })),
        addLabel,
      },
    });
    state.state.gmailHistoryId = '100';
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '200' }),
    ]);
    expect(events).toEqual(['label m1', 'second batch processed', 'label m2']);
  });

  it('keeps the labels of applied batches when a later batch fails', async () => {
    const addLabel = jest.fn(async () => undefined);
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async (input: {
          onBatchOutcomes?: (batch: {
            messages: { messageId: string }[];
            outcomes: { messageKey: string; outcome: string }[];
            triageUsages: { inputTokens: number; outputTokens: number }[];
          }) => Promise<void>;
        }) => {
          await input.onBatchOutcomes?.({
            messages: [{ messageId: 'm1' }],
            outcomes: [{ messageKey: 'gmail:m1', outcome: 'recordedToDigest' }],
            triageUsages: [],
          });
          throw new Error('batch two failed');
        },
      ),
    };
    const { deps, state, acked } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'history',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
          historyId: '200',
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) => ({
          ...gmailResource(),
          id,
          threadId: `thread-${id}`,
        })),
        addLabel,
      },
    });
    state.state.gmailHistoryId = '100';
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: '200' }),
      ]),
    ).rejects.toThrow('batch two failed');
    expect(addLabel).toHaveBeenCalledTimes(1);
    expect(addLabel).toHaveBeenCalledWith('m1', 'label-1');
    expect(state.state.gmailHistoryId).toBe('100');
    expect(acked).toEqual([]);
  });

  it('does not retry or record a finished message after a later unit throws', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest
        .fn()
        .mockResolvedValueOnce({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'recordedToDigest',
              issueUrl: 'https://example.invalid/tasks/1',
            },
          ],
          triageUsages: [],
        })
        .mockRejectedValueOnce(new Error('second unit failed'))
        .mockImplementation(
          async ({ messages }: { messages: InboundMessage[] }) => ({
            outcomes: messages.map((currentMessage) => ({
              messageKey: `gmail:${currentMessage.messageId}`,
              outcome: 'recordedToDigest',
              issueUrl: 'https://example.invalid/tasks/1',
            })),
            triageUsages: [],
          }),
        ),
    };
    const { deps, state, recordIngestResult } = dependencies({
      processMessages,
      config: consumedCodeConfig(0),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1'],
            otherMessageIds: [],
          })
          .mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [],
            otherMessageIds: [],
          }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            id === 'm2'
              ? consumedCodeMessage(id)
              : gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';
    state.state.consumedCodeHolds = [
      { messageId: 'm2', dueAtIso: '2026-12-13T00:00:00Z' },
    ];
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('second unit failed');

    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm1' }),
    );
    expect(state.state.gmailPendingRetries).toContainEqual(
      expect.objectContaining({ messageId: 'm2' }),
    );
    state.state.consumedCodeHolds = [];
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const recordedMessageIds = recordIngestResult.mock.calls.flatMap(
      ([record]: [PendingRecord]) =>
        record.outcomes.map((outcome: InboundMessageOutcome) =>
          outcome.messageKey.slice('gmail:'.length),
        ),
    );
    expect(recordedMessageIds).toEqual(['m1', 'm2']);
    expect(processMessages.execute).toHaveBeenCalledTimes(3);
    expect(processMessages.execute).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        messages: [expect.objectContaining({ messageId: 'm2' })],
      }),
    );
  });

  it('does not retry or record a finished message after its batch callback throws', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async (input: {
          messages: InboundMessage[];
          onBatchOutcomes?: (batch: {
            messages: InboundMessage[];
            outcomes: InboundMessageOutcome[];
            triageUsages: { inputTokens: number; outputTokens: number }[];
          }) => Promise<void>;
        }) => {
          if (input.messages.some((current) => current.messageId === 'm1')) {
            await input.onBatchOutcomes?.({
              messages: input.messages,
              outcomes: [
                {
                  messageKey: 'gmail:m1',
                  outcome: 'recordedToDigest',
                  issueUrl: 'https://example.invalid/tasks/1',
                },
              ],
              triageUsages: [],
            });
            throw new Error('batch execution failed');
          }
          return {
            outcomes: input.messages.map((currentMessage) => ({
              messageKey: `gmail:${currentMessage.messageId}`,
              outcome: 'recordedToDigest',
              issueUrl: 'https://example.invalid/tasks/1',
            })),
            triageUsages: [],
          };
        },
      ),
    };
    const { deps, state, recordIngestResult } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1', 'm2'],
            otherMessageIds: [],
          })
          .mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [],
            otherMessageIds: [],
          }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('batch execution failed');

    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm1' }),
    );
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const recordedMessageIds = recordIngestResult.mock.calls.flatMap(
      ([record]: [PendingRecord]) =>
        record.outcomes.map((outcome: InboundMessageOutcome) =>
          outcome.messageKey.slice('gmail:'.length),
        ),
    );
    expect(recordedMessageIds).toEqual(['m1', 'm2']);
    expect(processMessages.execute).toHaveBeenCalledTimes(2);
    expect(processMessages.execute).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        messages: [expect.objectContaining({ messageId: 'm2' })],
      }),
    );
  });

  it('does not re-queue a recorded message when an outcome write fails after the batch is persisted', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async ({
          messages,
          onBatchOutcomes,
        }: {
          messages: InboundMessage[];
          onBatchOutcomes?: (batch: {
            messages: InboundMessage[];
            outcomes: InboundMessageOutcome[];
            triageUsages: { inputTokens: number; outputTokens: number }[];
          }) => Promise<void>;
        }) => {
          if (messages.some((current) => current.messageId === 'm1')) {
            await onBatchOutcomes?.({
              messages,
              outcomes: [
                {
                  messageKey: 'gmail:m1',
                  outcome: 'recordedToDigest',
                  issueUrl: 'https://example.invalid/tasks/1',
                },
                {
                  messageKey: 'gmail:m2',
                  outcome: 'recordedToDigest',
                  issueUrl: 'https://example.invalid/tasks/1',
                },
              ],
              triageUsages: [],
            });
          }
          return {
            outcomes: messages.map((currentMessage) => ({
              messageKey: `gmail:${currentMessage.messageId}`,
              outcome: 'recordedToDigest',
              issueUrl: 'https://example.invalid/tasks/1',
            })),
            triageUsages: [],
          };
        },
      ),
    };
    const { deps, state, recordIngestResult } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1', 'm2'],
            otherMessageIds: [],
          })
          .mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [],
            otherMessageIds: [],
          }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    const originalUpdate = state.update.bind(state);
    let throwOnFirstPendingRetryUpdate = true;
    state.update = (change) => {
      const next = change(state.state);
      if (
        throwOnFirstPendingRetryUpdate &&
        next.gmailPendingRetries !== undefined
      ) {
        throwOnFirstPendingRetryUpdate = false;
        throw new Error('first outcome state update failed');
      }
      return originalUpdate(change);
    };
    state.state.gmailHistoryId = 'h0';
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('first outcome state update failed');

    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm1' }),
    );
    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm2' }),
    );

    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const recordedMessageIds = recordIngestResult.mock.calls.flatMap(
      ([record]: [PendingRecord]) =>
        record.outcomes.map((outcome: InboundMessageOutcome) =>
          outcome.messageKey.slice('gmail:'.length),
        ),
    );
    expect(
      recordedMessageIds.filter((messageId) => messageId === 'm1'),
    ).toHaveLength(1);
    expect(
      recordedMessageIds.filter((messageId) => messageId === 'm2'),
    ).toHaveLength(1);
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('does not re-queue or record again a message whose log write fails after the batch is persisted', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(
        async ({
          messages,
          onBatchOutcomes,
        }: {
          messages: InboundMessage[];
          onBatchOutcomes?: (batch: {
            messages: InboundMessage[];
            outcomes: InboundMessageOutcome[];
            triageUsages: { inputTokens: number; outputTokens: number }[];
          }) => Promise<void>;
        }) => {
          if (messages.some((current) => current.messageId === 'm1')) {
            await onBatchOutcomes?.({
              messages,
              outcomes: [
                {
                  messageKey: 'gmail:m1',
                  outcome: 'recordedToDigest',
                  issueUrl: 'https://example.invalid/tasks/1',
                },
                {
                  messageKey: 'gmail:m2',
                  outcome: 'recordedToDigest',
                  issueUrl: 'https://example.invalid/tasks/1',
                },
              ],
              triageUsages: [],
            });
          }
          return {
            outcomes: messages.map((currentMessage) => ({
              messageKey: `gmail:${currentMessage.messageId}`,
              outcome: 'recordedToDigest',
              issueUrl: 'https://example.invalid/tasks/1',
            })),
            triageUsages: [],
          };
        },
      ),
    };
    let failedLogWrite = false;
    const { deps, state, recordIngestResult } = dependencies({
      processMessages,
      logWriter: {
        write: (line: string) => {
          if (!failedLogWrite && line.includes('m1')) {
            failedLogWrite = true;
            throw new Error('log write failed');
          }
        },
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1', 'm2'],
            otherMessageIds: [],
          })
          .mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [],
            otherMessageIds: [],
          }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';
    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('log write failed');

    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm1' }),
    );
    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm2' }),
    );
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const recordedMessageIds = recordIngestResult.mock.calls.flatMap(
      ([record]: [PendingRecord]) =>
        record.outcomes.map((outcome: InboundMessageOutcome) =>
          outcome.messageKey.slice('gmail:'.length),
        ),
    );
    expect(recordedMessageIds).toEqual(['m1', 'm2']);
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('does not judge again a pending message that the excepted cycle finished when its outcome state write fails', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [
          {
            messageKey: 'gmail:m1',
            outcome: 'recordedToDigest',
            issueUrl: 'https://example.invalid/tasks/1',
          },
        ],
        triageUsages: [],
      }),
    };
    const { deps, state, recordIngestResult } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: [],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';
    state.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-12T00:00:00Z' },
    ];
    const originalUpdate = state.update.bind(state);
    let throwOnFirstPendingRetryUpdate = true;
    state.update = (change) => {
      const next = change(state.state);
      if (
        throwOnFirstPendingRetryUpdate &&
        next.gmailPendingRetries !== undefined
      ) {
        throwOnFirstPendingRetryUpdate = false;
        throw new Error('outcome state update failed');
      }
      return originalUpdate(change);
    };
    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('outcome state update failed');

    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm1' }),
    );
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const recordedMessageIds = recordIngestResult.mock.calls.flatMap(
      ([record]: [PendingRecord]) =>
        record.outcomes.map((outcome: InboundMessageOutcome) =>
          outcome.messageKey.slice('gmail:'.length),
        ),
    );
    expect(recordedMessageIds).toEqual(['m1']);
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('keeps processing later chat deliveries after a new-task rate limit in an earlier one', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest
        .fn()
        .mockResolvedValueOnce({
          outcomes: [{ messageKey: 'chat:m1', outcome: 'rateLimited' }],
          triageUsages: [],
        })
        .mockResolvedValueOnce({
          outcomes: [{ messageKey: 'chat:m2', outcome: 'ignored' }],
          triageUsages: [],
        }),
    };
    const { deps, state, acked } = dependencies({ processMessages });
    const chatDelivery = (id: string): InboundPushDelivery => ({
      ...delivery({
        message: {
          name: id,
          sender: { name: 'users/2' },
          createTime: '2026-12-13T00:00:00Z',
          text: 'message',
        },
      }),
      ackId: `ack-${id}`,
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleChatDeliveries([
      chatDelivery('m1'),
      chatDelivery('m2'),
    ]);
    expect(processMessages.execute).toHaveBeenCalledTimes(2);
    expect(acked).toEqual(['ack-m2']);
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
  });

  it('does not re-triage a message already processed when the held Gmail cycle is listed again', async () => {
    const processed = new Set<string>();
    const createTask = jest.fn().mockResolvedValue({
      issueUrl: 'https://github.com/example/tasks/issues/9',
      title: 'new',
    });
    const runTriage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: async (
        input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
      ) =>
        new ProcessInboundMessagesUseCase({
          skippedMessageLog: { append: jest.fn(async () => undefined) },
          triageRepository: { runTriage },
          taskRepository: {
            searchOpenTasksMentioning: jest.fn().mockResolvedValue([]),
            searchOpenTasksRecordingConversation: jest
              .fn()
              .mockResolvedValue([]),
            findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
            commentOnTask: jest.fn().mockResolvedValue(undefined),
            createTask,
          },
          processedStateRepository: {
            isProcessed: async (key: string) => processed.has(key),
            markProcessed: async (keys: string[]) => {
              keys.forEach((key) => processed.add(key));
            },
          },
          threadIdOfRfcMessageId: jest.fn(async () => null),
        }).execute(input),
    };
    const { deps, state } = dependencies({
      project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 1 },
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        ensureLabelIds: jest.fn(async (names: string[]) =>
          Object.fromEntries(names.map((name) => [name, `label-${name}`])),
        ),
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'history',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
          historyId: '200',
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) => ({
          ...gmailResource(),
          id,
          threadId: `thread-${id}`,
          payload: {
            ...gmailResource().payload,
            body: { data: Buffer.from(`body ${id}`).toString('base64url') },
          },
        })),
      },
    });
    state.state.gmailHistoryId = '100';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '200' }),
    ]);
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(state.state.gmailHistoryId).toBe('100');

    deps.clock.nowIso.mockReturnValue('2026-12-13T00:11:00Z');
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '200' }),
    ]);

    expect(createTask).toHaveBeenCalledTimes(2);
    const triagedFirstMessageCount = runTriage.mock.calls.filter(([input]) =>
      input.prompt.includes('messageId: m1'),
    ).length;
    expect(triagedFirstMessageCount).toBe(1);
    expect(state.state.gmailHistoryId).toBe('200');
  });

  it('records live task creation time and prunes entries older than ten minutes', async () => {
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockImplementation(
            async (input: { reserveNewTask: () => boolean }) => {
              input.reserveNewTask();
              return {
                outcomes: [{ messageKey: 'gmail:m1', outcome: 'taskCreated' }],
                triageUsages: [],
              };
            },
          ),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    state.state.recentNewTaskCreatedAtIso = [
      '2026-12-12T23:00:00Z',
      '2026-12-13T00:00:30Z',
    ];
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: 'h1' }),
    ]);
    expect(state.state.recentNewTaskCreatedAtIso).toEqual([
      '2026-12-13T00:00:30Z',
      '2026-12-13T00:01:00Z',
    ]);
  });

  it('decides task reservation from the state passed to the update callback', async () => {
    let reserved = false;
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(async (input: { reserveNewTask: () => boolean }) => {
        reserved = input.reserveNewTask();
        return { outcomes: [], triageUsages: [] };
      }),
    };
    const { deps, state } = dependencies({ processMessages });
    const stateChangedByAnotherWriter = [
      '2026-12-13T00:00:01Z',
      '2026-12-13T00:00:02Z',
      '2026-12-13T00:00:03Z',
      '2026-12-13T00:00:04Z',
      '2026-12-13T00:00:05Z',
    ];
    jest.spyOn(state, 'load').mockReturnValue({
      ...state.state,
      recentNewTaskCreatedAtIso: [],
    });
    jest.spyOn(state, 'update').mockImplementation((change) => {
      state.state.recentNewTaskCreatedAtIso = stateChangedByAnotherWriter;
      state.state = {
        ...state.state,
        ...change(state.state),
      };
      return state.state;
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: 'h1' }),
    ]);

    expect(reserved).toBe(false);
    expect(state.state.recentNewTaskCreatedAtIso).toEqual(
      stateChangedByAnotherWriter,
    );
  });

  it('does not rate-limit the next creation after a creation failure', async () => {
    const processed = new Set<string>();
    const createTask = jest
      .fn()
      .mockRejectedValueOnce(new Error('creation failed'))
      .mockResolvedValue({
        issueUrl: 'https://github.com/example/tasks/issues/9',
        title: 'new',
      });
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: async (
        input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
      ) =>
        new ProcessInboundMessagesUseCase({
          skippedMessageLog: { append: jest.fn(async () => undefined) },
          triageRepository: {
            runTriage: jest.fn(async ({ prompt }: { prompt: string }) => ({
              rawText: JSON.stringify({
                judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
                  ([, messageId]) => ({
                    messageId,
                    category: 'action',
                    candidateIssueUrl: 'new',
                  }),
                ),
              }),
              inputTokens: 1,
              outputTokens: 1,
            })),
          },
          taskRepository: {
            searchOpenTasksMentioning: jest.fn().mockResolvedValue([]),
            searchOpenTasksRecordingConversation: jest
              .fn()
              .mockResolvedValue([]),
            findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
            commentOnTask: jest.fn().mockResolvedValue(undefined),
            createTask,
          },
          processedStateRepository: {
            isProcessed: async (key: string) => processed.has(key),
            markProcessed: async (keys: string[]) => {
              keys.forEach((key) => processed.add(key));
            },
          },
          threadIdOfRfcMessageId: jest.fn(async () => null),
        }).execute(input),
    };
    const { deps, state } = dependencies({
      project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 1 },
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('triage failed');
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: 'h1' }),
      ]),
    ).resolves.toBeUndefined();

    expect(createTask).toHaveBeenCalledTimes(2);
    expect(state.state.recentNewTaskCreatedAtIso).toEqual([
      '2026-12-13T00:01:00Z',
    ]);
    expect(deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
  });

  it('allows a successful creation after five consecutive creation failures', async () => {
    const processed = new Set<string>();
    let messageNumber = 0;
    const createTask = jest
      .fn()
      .mockRejectedValueOnce(new Error('creation failed'))
      .mockRejectedValueOnce(new Error('creation failed'))
      .mockRejectedValueOnce(new Error('creation failed'))
      .mockRejectedValueOnce(new Error('creation failed'))
      .mockRejectedValueOnce(new Error('creation failed'))
      .mockResolvedValue({
        issueUrl: 'https://github.com/example/tasks/issues/9',
        title: 'new',
      });
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: async (
        input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
      ) =>
        new ProcessInboundMessagesUseCase({
          skippedMessageLog: { append: jest.fn(async () => undefined) },
          triageRepository: {
            runTriage: jest.fn(async ({ prompt }: { prompt: string }) => ({
              rawText: JSON.stringify({
                judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
                  ([, messageId]) => ({
                    messageId,
                    category: 'action',
                    candidateIssueUrl: 'new',
                  }),
                ),
              }),
              inputTokens: 1,
              outputTokens: 1,
            })),
          },
          taskRepository: {
            searchOpenTasksMentioning: jest.fn().mockResolvedValue([]),
            searchOpenTasksRecordingConversation: jest
              .fn()
              .mockResolvedValue([]),
            findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
            commentOnTask: jest.fn().mockResolvedValue(undefined),
            createTask,
          },
          processedStateRepository: {
            isProcessed: async (key: string) => processed.has(key),
            markProcessed: async (keys: string[]) => {
              keys.forEach((key) => processed.add(key));
            },
          },
          threadIdOfRfcMessageId: jest.fn(async () => null),
        }).execute(input),
    };
    const { deps } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        ensureLabelIds: jest.fn(async (names: string[]) =>
          Object.fromEntries(names.map((name) => [name, `label-${name}`])),
        ),
        listHistoryMessageIds: jest.fn().mockImplementation(async () => {
          messageNumber += 1;
          return {
            kind: 'ok',
            historyId: `h${messageNumber}`,
            messageIds: [`m${messageNumber}`],
            otherMessageIds: [],
          };
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) => {
          const resource = gmailResource();
          return {
            ...resource,
            id,
            threadId: `t-${id}`,
            payload: {
              ...resource.payload,
              body: { data: Buffer.from(`body ${id}`).toString('base64url') },
            },
          };
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    const input = [delivery({ emailAddress: 'u', historyId: 'h1' })];

    const passResults: string[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1)
      passResults.push(
        await useCase.handleGmailDeliveries(input).then(
          () => 'resolved',
          (error: Error) => error.message,
        ),
      );
    expect(passResults).toEqual([
      'triage failed for message gmail:m1: creation failed',
      'triage failed for message gmail:m1: creation failed',
      'triage failed for message gmail:m1: creation failed',
      'resolved',
      'resolved',
      'resolved',
    ]);

    expect(createTask).toHaveBeenCalledTimes(10);
    const stallIssueTitles =
      deps.stallIssueRepository.createStallIssue.mock.calls.map(
        (call: unknown[]) => {
          const [issue] = call;
          return isRecord(issue) ? issue.title : undefined;
        },
      );
    expect(
      stallIssueTitles.every(
        (title) => title === 'inbound-message ingest rate limit exceeded',
      ),
    ).toBe(true);
  });

  it('persists the first Gmail baseline before a later triage failure', async () => {
    const { deps, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('100'),
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'failed',
              reason: 'triage down',
            },
          ],
          triageUsages: [],
        }),
      },
    });
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: '101' }),
      ]),
    ).rejects.toThrow('triage failed');
    expect(state.state.gmailHistoryId).toBe('h1');
  });

  it('dry-runs Gmail baseline and skip decisions without acknowledgements or state writes', async () => {
    const { deps, state, acked, processMessages, logs } = dependencies({
      dryRun: true,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('100'),
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '50' }), ackId: 'old' },
      { ...delivery({ emailAddress: 'u', historyId: '101' }), ackId: 'new' },
    ]);
    expect(acked).toEqual([]);
    expect(state.writes).toBe(0);
    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(logs.join('\n')).toEqual(expect.stringContaining('skipped 1'));
    expect(logs.join('\n')).toEqual(expect.stringContaining('100'));
  });

  it('starts Chat from the construction time and skips older deliveries', async () => {
    const { deps, state, acked, processMessages, logs } = dependencies({
      clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
    });
    state.state.chatBaselineAtIso = null;
    state.state.chatLastSuccessAtIso = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleChatDeliveries([
      {
        ...delivery({
          message: {
            name: 'spaces/s/messages/old',
            sender: { name: 'users/2' },
            createTime: '2026-12-12T23:59:00Z',
            text: 'old',
          },
        }),
        ackId: 'old',
      },
      {
        ...delivery({
          message: {
            name: 'spaces/s/messages/new',
            sender: { name: 'users/2' },
            createTime: '2026-12-13T00:02:00Z',
            text: 'new',
          },
        }),
        ackId: 'new',
      },
    ]);
    expect(state.state.chatBaselineAtIso).toBe('2026-12-13T00:01:00Z');
    expect(processMessages.execute).toHaveBeenCalledTimes(1);
    expect(acked).toEqual(['old', 'new']);
    expect(logs.join('\n')).toContain('skipped 1');
  });

  it('dry-runs Chat skip decisions without acknowledgement or state writes', async () => {
    const { deps, state, acked, processMessages, logs } = dependencies({
      dryRun: true,
      clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
    });
    state.state.chatBaselineAtIso = null;
    state.state.chatLastSuccessAtIso = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleChatDeliveries([
      {
        ...delivery({
          message: {
            name: 'spaces/s/messages/old',
            sender: { name: 'users/2' },
            createTime: '2026-12-12T23:59:00Z',
            text: 'old',
          },
        }),
        ackId: 'old',
      },
    ]);
    expect(acked).toEqual([]);
    expect(state.writes).toBe(0);
    expect(processMessages.execute).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('skipped 1');
  });

  it('seeds the cursor from the current mailbox when idle without a stored history id', async () => {
    const { deps, state } = dependencies();
    state.state.gmailHistoryId = null;
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.sweepGmail();
    expect(state.state.gmailHistoryId).toBeNull();
    await useCase.handleGmailDeliveries([]);
    expect(state.state.gmailHistoryId).toBe('h1');
  });

  it('does not roll back the history id when an older cycle finishes last', async () => {
    const { deps, state } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    let release: () => void = () => undefined;
    deps.gmailApi.listHistoryMessageIds.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ kind: 'ok', historyId: '5', messageIds: [] });
        }),
    );
    const slow = useCase.sweepGmail();
    await new Promise((resolve) => setImmediate(resolve));
    state.state = { ...state.state, gmailHistoryId: '9' };
    release();
    await slow;
    expect(state.state.gmailHistoryId).toBe('9');
  });

  it('keeps other state fields when a renewal finishes after a processing save', async () => {
    const { deps, state } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    let release: () => void = () => undefined;
    deps.chatSubscriptionApi.ensureSubscription.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              name: 'subscriptions/new',
              expireTimeIso: '2026-12-14T00:00:00Z',
            });
        }),
    );
    const renewal = useCase.ensureChatSubscription();
    await useCase.handleChatDeliveries([]);
    release();
    await renewal;
    expect(state.state.chatSubscriptionName).toBe('subscriptions/new');
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
  });

  it('renews the Gmail watch about once a day', async () => {
    const { deps, state } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    state.state.gmailWatchExpiresAtIso = '2026-12-19T00:30:00Z';
    await useCase.renewGmailWatchIfNeeded();
    expect(deps.gmailApi.renewWatch).not.toHaveBeenCalled();
    state.state.gmailWatchExpiresAtIso = '2026-12-19T23:00:00Z';
    await useCase.renewGmailWatchIfNeeded();
    expect(deps.gmailApi.renewWatch).not.toHaveBeenCalled();
    state.state.gmailWatchExpiresAtIso = '2026-12-18T23:00:00Z';
    await useCase.renewGmailWatchIfNeeded();
    expect(deps.gmailApi.renewWatch).toHaveBeenCalledTimes(1);
    expect(state.state.gmailWatchExpiresAtIso).toBe('2026-12-14T00:00:00Z');
  });

  it('opens one stall issue listing every stalled source and its error, deduplicated while open', async () => {
    const { deps } = dependencies({
      clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T01:00:01Z') },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    useCase.noteFailure('gmail', new Error('invalid_grant'));
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalledTimes(1);
    const bodies = deps.stallIssueRepository.createStallIssue.mock.calls.map(
      (call: unknown[]) => JSON.stringify(call),
    );
    expect(bodies.join('')).toContain('- gmail: invalid_grant');
    deps.stallIssueRepository.findOpenStallIssueUrl.mockResolvedValue(
      'https://github.com/example/tasks/issues/2',
    );
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalledTimes(1);
  });

  it('does not list Gmail history for an idle pull', async () => {
    const { deps } = dependencies();
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([]);
    expect(deps.gmailApi.listHistoryMessageIds).not.toHaveBeenCalled();
  });

  it('serializes a pull batch and an overlapping sweep so a message is triaged once', async () => {
    const { deps, processMessages } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const processed = new Set<string>();
    let active = 0;
    let maxActive = 0;
    processMessages.execute.mockImplementation(
      async (input: { messages: InboundMessage[] }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const fresh = input.messages.filter((m) => !processed.has(m.messageId));
        await new Promise((resolve) => setImmediate(resolve));
        fresh.forEach((m) => processed.add(m.messageId));
        active -= 1;
        return {
          outcomes: fresh.map((m) => ({
            messageKey: `gmail:${m.messageId}`,
            outcome: 'ignored',
          })),
          triageUsages: [],
        };
      },
    );
    const useCase = new ServeInboundMessagesUseCase(deps);
    await Promise.all([
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: '5' }),
      ]),
      useCase.sweepGmail(),
    ]);
    expect(maxActive).toBe(1);
    expect(processed.size).toBe(1);
  });

  describe('overlapping delivery cycles that list the same message', () => {
    const settleAsyncWork = async (): Promise<void> => {
      for (let index = 0; index < 20; index += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const deferredValue = <T>(): {
      promise: Promise<T>;
      resolve: (value: T) => void;
    } => {
      let resolve: (value: T) => void = () => undefined;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };

    it.each([
      { source: 'gmail' as const, failFirstProcessing: false },
      { source: 'gmail' as const, failFirstProcessing: true },
      { source: 'chat' as const, failFirstProcessing: false },
      { source: 'chat' as const, failFirstProcessing: true },
    ])(
      'processes the message once and acknowledges both deliveries only after success ($source, failFirstProcessing=$failFirstProcessing)',
      async ({ source, failFirstProcessing }) => {
        const notification = (
          historyId: string,
          ackId: string,
        ): InboundPushDelivery => ({
          ...delivery({ emailAddress: 'u', historyId }),
          ackId,
        });
        const chatNotification = (ackId: string): InboundPushDelivery => ({
          ...delivery({
            message: {
              name: 'm1',
              sender: { name: 'users/2' },
              createTime: '2026-12-13T00:00:00Z',
              text: 'message',
            },
          }),
          ackId,
        });
        const deliveryFor = (ackId: string): InboundPushDelivery =>
          source === 'gmail'
            ? notification(ackId === 'ack-d1' ? '5' : '6', ackId)
            : chatNotification(ackId);
        const processed: string[] = [];
        const processStarted = deferredValue<void>();
        const releaseProcessing = deferredValue<void>();
        let executeCalls = 0;
        const execute = jest.fn(
          async ({ messages }: { messages: InboundMessage[] }) => {
            executeCalls += 1;
            const callNumber = executeCalls;
            processStarted.resolve();
            await releaseProcessing.promise;
            if (failFirstProcessing && callNumber === 1)
              throw new Error('triage crashed');
            processed.push(...messages.map((m) => m.messageId));
            return {
              outcomes: messages.map((m) => ({
                messageKey: `${m.channel}:${m.messageId}`,
                outcome: 'ignored',
              })),
              triageUsages: [],
            };
          },
        );
        const { deps, acked } = dependencies({
          processMessages: {
            isProcessed: jest.fn().mockResolvedValue(false),
            execute,
          },
          gmailApi: {
            ...dependencies().deps.gmailApi,
            getMessage: jest.fn(async (messageId: string) =>
              gmailResource({ id: messageId }),
            ),
          },
        });
        const useCase = new ServeInboundMessagesUseCase(deps);
        const runDelivery = (d: InboundPushDelivery): Promise<void> =>
          source === 'gmail'
            ? useCase.handleGmailDeliveries([d])
            : useCase.handleChatDeliveries([d]);

        const first = runDelivery(deliveryFor('ack-d1'));
        await processStarted.promise;
        const second = runDelivery(deliveryFor('ack-d2'));
        await settleAsyncWork();
        expect(executeCalls).toBe(1);
        expect(acked).toEqual([]);

        releaseProcessing.resolve();
        if (failFirstProcessing) {
          await expect(first).rejects.toThrow('triage crashed');
          await second;
          expect(acked).toEqual([]);
          expect(processed).toEqual([]);

          const laterDelivery =
            source === 'gmail'
              ? notification('7', 'ack-later')
              : chatNotification('ack-later');
          await runDelivery(laterDelivery);
          expect(processed).toHaveLength(1);
          expect(acked).toEqual(['ack-later']);
          expect(executeCalls).toBe(2);
        } else {
          await Promise.all([first, second]);
          expect(processed).toHaveLength(1);
          expect(acked.slice().sort()).toEqual(['ack-d1', 'ack-d2']);
          expect(executeCalls).toBe(1);
        }
      },
    );
  });

  it('does not deadlock a waiting sweep with a later delivery cycle', async () => {
    let releaseFirstCycle: () => void = () => undefined;
    const firstCycleBlocked = new Promise<void>((resolve) => {
      releaseFirstCycle = resolve;
    });
    let firstCycleStarted: () => void = () => undefined;
    const firstCycleStartedPromise = new Promise<void>((resolve) => {
      firstCycleStarted = resolve;
    });
    let laterCycleStarted: () => void = () => undefined;
    const laterCycleStartedPromise = new Promise<void>((resolve) => {
      laterCycleStarted = resolve;
    });
    const fakes = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h2',
            messageIds: ['m2'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h-sweep',
            messageIds: [],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h3',
            messageIds: ['m3'],
            otherMessageIds: [],
          }),
        getMessage: jest.fn(async (messageId: string) =>
          gmailResource({ id: messageId }),
        ),
      },
    });
    fakes.processMessages.execute.mockImplementation(
      async ({ messages }: { messages: InboundMessage[] }) => {
        const messageId = messages[0]?.messageId;
        if (messageId === 'm1') {
          firstCycleStarted();
          await firstCycleBlocked;
        }
        if (messageId === 'm3') laterCycleStarted();
        return {
          outcomes: messages.map((currentMessage) => ({
            messageKey: `gmail:${currentMessage.messageId}`,
            outcome: 'ignored',
          })),
          triageUsages: [],
        };
      },
    );
    const useCase = new ServeInboundMessagesUseCase(fakes.deps);
    const firstCycle = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '1' }), ackId: 'ack-1' },
    ]);
    await Promise.race([
      firstCycleStartedPromise,
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(new Error('first delivery did not start within 10000 ms')),
          10000,
        ),
      ),
    ]);
    const sweep = useCase.sweepGmail();
    const secondCycle = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '2' }), ackId: 'ack-2' },
    ]);
    releaseFirstCycle();

    const cyclesResult = await Promise.race([
      Promise.all([firstCycle, sweep, secondCycle]).then(() => 'completed'),
      new Promise<string>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                'sweep and second delivery did not complete within 10000 ms',
              ),
            ),
          10000,
        ),
      ),
    ]);
    expect(cyclesResult).toBe('completed');

    const laterCycle = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '3' }), ackId: 'ack-3' },
    ]);
    await Promise.race([
      laterCycleStartedPromise,
      new Promise<void>((_, reject) =>
        setTimeout(
          () => reject(new Error('later cycle did not start within 10000 ms')),
          10000,
        ),
      ),
    ]);
    await Promise.race([
      laterCycle,
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error('later delivery did not complete within 10000 ms'),
            ),
          10000,
        ),
      ),
    ]);
  }, 30000);

  it('preserves the later delivery success timestamp after an earlier failure', async () => {
    let releaseEarlierCycle: () => void = () => undefined;
    const earlierCycleBlocked = new Promise<void>((resolve) => {
      releaseEarlierCycle = resolve;
    });
    let earlierCycleStarted: () => void = () => undefined;
    const earlierCycleStartedPromise = new Promise<void>((resolve) => {
      earlierCycleStarted = resolve;
    });
    const fakes = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h-a',
            messageIds: ['m-a'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h-b',
            messageIds: ['m-b'],
            otherMessageIds: [],
          }),
        getMessage: jest.fn(async (messageId: string) =>
          gmailResource({ id: messageId }),
        ),
      },
      clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T01:00:00Z') },
    });
    fakes.processMessages.execute
      .mockImplementationOnce(async () => {
        earlierCycleStarted();
        await earlierCycleBlocked;
        throw new Error('earlier delivery failed');
      })
      .mockResolvedValueOnce({
        outcomes: [{ messageKey: 'gmail:m-b', outcome: 'ignored' }],
        triageUsages: [],
      });
    const useCase = new ServeInboundMessagesUseCase(fakes.deps);
    const earlierCycle = useCase
      .handleGmailDeliveries([
        { ...delivery({ emailAddress: 'u', historyId: 'a' }), ackId: 'ack-a' },
      ])
      .catch(() => undefined);
    await Promise.race([
      earlierCycleStartedPromise,
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(new Error('earlier delivery did not start within 10000 ms')),
          10000,
        ),
      ),
    ]);
    fakes.deps.clock.nowIso.mockReturnValue('2026-12-13T02:00:00Z');
    const laterCycle = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: 'b' }), ackId: 'ack-b' },
    ]);
    const laterCycleResult = await Promise.race([
      laterCycle.then(() => 'completed'),
      new Promise<string>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error('later delivery did not complete within 10000 ms'),
            ),
          10000,
        ),
      ),
    ]);
    expect(laterCycleResult).toBe('completed');
    releaseEarlierCycle();
    await Promise.race([
      Promise.all([earlierCycle, laterCycle]),
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                'earlier and later deliveries did not complete within 10000 ms',
              ),
            ),
          10000,
        ),
      ),
    ]);

    expect(fakes.state.state.gmailLastSuccessAtIso).toBe(
      '2026-12-13T02:00:00Z',
    );
  }, 30000);

  it('holds a delivery batch whose messages an earlier batch is processing until that batch finishes', async () => {
    const releaseCycles: Array<() => void> = [];
    const listHistoryMessageIds = jest
      .fn()
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h-1',
        messageIds: ['m-1'],
        otherMessageIds: [],
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h-2',
        messageIds: ['m-1'],
        otherMessageIds: [],
      });
    const fakes = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds,
        getMessage: jest.fn(async (messageId: string) =>
          gmailResource({ id: messageId }),
        ),
      },
    });
    fakes.processMessages.execute.mockImplementation(
      async ({ messages }: { messages: InboundMessage[] }) => {
        await new Promise<void>((resolve) => {
          releaseCycles.push(resolve);
        });
        return {
          outcomes: messages.map((currentMessage) => ({
            messageKey: `gmail:${currentMessage.messageId}`,
            outcome: 'ignored',
          })),
          triageUsages: [],
        };
      },
    );
    const useCase = new ServeInboundMessagesUseCase(fakes.deps);
    const firstBatch = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '1' }), ackId: 'ack-1' },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    const secondBatch = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '2' }), ackId: 'ack-2' },
    ]);
    const secondBatchSettled = jest.fn();
    const secondBatchObserved = secondBatch.then(secondBatchSettled);
    for (let turn = 0; turn < 10; turn += 1)
      await new Promise((resolve) => setImmediate(resolve));
    expect(listHistoryMessageIds).toHaveBeenCalledTimes(2);
    expect(secondBatchSettled).not.toHaveBeenCalled();
    expect(fakes.processMessages.execute).toHaveBeenCalledTimes(1);
    releaseCycles.forEach((release) => release());
    await Promise.all([firstBatch, secondBatchObserved]);
    expect(secondBatchSettled).toHaveBeenCalledTimes(1);
    expect(fakes.processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('waits to start a third delivery batch until one of two batches finishes', async () => {
    const releaseCycles: Array<() => void> = [];
    const fakes = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h-1',
            messageIds: ['m-1'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h-2',
            messageIds: ['m-2'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h-3',
            messageIds: ['m-3'],
            otherMessageIds: [],
          }),
        getMessage: jest.fn(async (messageId: string) =>
          gmailResource({ id: messageId }),
        ),
      },
    });
    fakes.processMessages.execute.mockImplementation(
      async ({ messages }: { messages: InboundMessage[] }) => {
        const releaseCycle = new Promise<void>((resolve) => {
          releaseCycles.push(resolve);
        });
        await releaseCycle;
        return {
          outcomes: messages.map((currentMessage) => ({
            messageKey: `gmail:${currentMessage.messageId}`,
            outcome: 'ignored',
          })),
          triageUsages: [],
        };
      },
    );
    const useCase = new ServeInboundMessagesUseCase(fakes.deps);
    const firstCycle = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '1' }), ackId: 'ack-1' },
    ]);
    await Promise.race([
      new Promise((resolve) => setImmediate(resolve)),
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error('first delivery batch did not yield within 10000 ms'),
            ),
          10000,
        ),
      ),
    ]);
    const secondCycle = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '2' }), ackId: 'ack-2' },
    ]);
    await Promise.race([
      new Promise((resolve) => setImmediate(resolve)),
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error('second delivery batch did not yield within 10000 ms'),
            ),
          10000,
        ),
      ),
    ]);
    expect(fakes.processMessages.execute).toHaveBeenCalledTimes(2);
    const thirdCycle = useCase.handleGmailDeliveries([
      { ...delivery({ emailAddress: 'u', historyId: '3' }), ackId: 'ack-3' },
    ]);
    await Promise.race([
      new Promise((resolve) => setImmediate(resolve)),
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error('third delivery batch did not yield within 10000 ms'),
            ),
          10000,
        ),
      ),
    ]);
    expect(fakes.processMessages.execute).toHaveBeenCalledTimes(2);

    releaseCycles[0]?.();
    await Promise.race([
      new Promise<void>((resolve) => {
        const check = () =>
          fakes.processMessages.execute.mock.calls.length >= 3
            ? resolve()
            : setImmediate(check);
        check();
      }),
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(new Error('third delivery did not start within 10000 ms')),
          10000,
        ),
      ),
    ]);
    releaseCycles[1]?.();
    releaseCycles[2]?.();
    await Promise.race([
      Promise.all([firstCycle, secondCycle, thirdCycle]),
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                'three delivery batches did not complete within 10000 ms',
              ),
            ),
          10000,
        ),
      ),
    ]);
    expect(fakes.processMessages.execute).toHaveBeenCalledTimes(3);
  }, 30000);

  it('processes a later Gmail cycle while an earlier cycle is in candidate search', async () => {
    let releaseCandidateSearch: () => void = () => undefined;
    const candidateSearchBlocked = new Promise<void>((resolve) => {
      releaseCandidateSearch = resolve;
    });
    let candidateSearchStarted: () => void = () => undefined;
    const candidateSearchStartedPromise = new Promise<void>((resolve) => {
      candidateSearchStarted = resolve;
    });
    let laterCandidateSearchStarted: () => void = () => undefined;
    const laterCandidateSearchStartedPromise = new Promise<void>((resolve) => {
      laterCandidateSearchStarted = resolve;
    });
    const fakes = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: '5',
            messageIds: ['m1'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: '6',
            messageIds: ['m1', 'm2'],
            otherMessageIds: [],
          }),
        getMessage: jest.fn(async (messageId: string) =>
          gmailResource({ id: messageId }),
        ),
      },
    });
    const processedCalls: string[][] = [];
    const writtenMessages: string[] = [];
    fakes.processMessages.execute.mockImplementation(
      async ({ messages }: { messages: InboundMessage[] }) => {
        processedCalls.push(messages.map((message) => message.messageId));
        await Promise.all(
          messages.map(async (message) => {
            if (message.messageId === 'm1') {
              candidateSearchStarted();
              await candidateSearchBlocked;
            }
            if (message.messageId === 'm2') laterCandidateSearchStarted();
            writtenMessages.push(message.messageId);
          }),
        );
        const outcomes: InboundMessageOutcome[] = messages.map((message) => ({
          messageKey: `gmail:${message.messageId}`,
          outcome: 'taskCreated',
          issueUrl: 'https://github.com/example/tasks/issues/1',
        }));
        return {
          outcomes,
          triageUsages: [],
        };
      },
    );
    const useCase = new ServeInboundMessagesUseCase(fakes.deps);
    const firstCycle = useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '5' }),
    ]);
    await candidateSearchStartedPromise;
    const secondCycle = useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'u', historyId: '6' }),
    ]);
    const laterStartResult = await Promise.race([
      laterCandidateSearchStartedPromise.then(() => 'started'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('blocked'), 3000),
      ),
    ]);
    expect(laterStartResult).toBe('started');
    expect(writtenMessages).toEqual(['m2']);
    expect(fakes.state.state.gmailHistoryId).toBe('h0');
    expect(fakes.deps.pushSubscription.acknowledge).not.toHaveBeenCalled();
    releaseCandidateSearch();
    await Promise.all([firstCycle, secondCycle]);
    expect(writtenMessages).toEqual(['m2', 'm1']);
    expect(
      processedCalls.filter((messages) => messages.includes('m1')),
    ).toHaveLength(1);
    expect(fakes.deps.pushSubscription.acknowledge).toHaveBeenCalledTimes(2);
  });

  it('does not advance the Gmail cursor past a failed earlier cycle and retries that message', async () => {
    const fakes = dependencies({
      triageAvailability: jest.fn().mockReturnValue(true),
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h2',
            messageIds: ['m1', 'm2'],
            otherMessageIds: [],
          })
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1'],
            otherMessageIds: [],
          }),
        getMessage: jest.fn(async (messageId: string) =>
          gmailResource({ id: messageId }),
        ),
      },
    });
    let releaseCandidateSearch: () => void = () => undefined;
    const candidateSearchBlocked = new Promise<void>((resolve) => {
      releaseCandidateSearch = resolve;
    });
    let candidateSearchStarted: () => void = () => undefined;
    const candidateSearchStartedPromise = new Promise<void>((resolve) => {
      candidateSearchStarted = resolve;
    });
    let m2Written: () => void = () => undefined;
    const m2WrittenPromise = new Promise<void>((resolve) => {
      m2Written = resolve;
    });
    const processedCalls: string[][] = [];
    let m1Attempts = 0;
    fakes.processMessages.execute.mockImplementation(
      async ({ messages }: { messages: InboundMessage[] }) => {
        processedCalls.push(messages.map((message) => message.messageId));
        const m1Attempt = messages.some((message) => message.messageId === 'm1')
          ? ++m1Attempts
          : 0;
        await Promise.all(
          messages.map(async (message) => {
            if (message.messageId === 'm1') {
              candidateSearchStarted();
              await candidateSearchBlocked;
              if (m1Attempt === 1)
                throw new Error('first candidate search failed');
            }
            if (message.messageId === 'm2') m2Written();
          }),
        );
        const outcomes: InboundMessageOutcome[] = messages.map((message) => ({
          messageKey: `gmail:${message.messageId}`,
          outcome: 'taskCreated',
          issueUrl: 'https://github.com/example/tasks/issues/1',
        }));
        return {
          outcomes,
          triageUsages: [],
        };
      },
    );
    const useCase = new ServeInboundMessagesUseCase(fakes.deps);
    const firstCycle = useCase
      .handleGmailDeliveries([
        {
          ...delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
          ackId: 'ack-h1',
        },
      ])
      .catch(() => undefined);
    await candidateSearchStartedPromise;
    const secondCycle = useCase.handleGmailDeliveries([
      {
        ...delivery({ emailAddress: 'user@example.com', historyId: 'h2' }),
        ackId: 'ack-h2',
      },
    ]);
    await m2WrittenPromise;

    expect(fakes.state.state.gmailHistoryId).toBe('h0');
    expect(fakes.deps.pushSubscription.acknowledge).not.toHaveBeenCalled();
    releaseCandidateSearch();
    await Promise.all([firstCycle, secondCycle]);
    expect(fakes.state.state.gmailHistoryId).not.toBe('h2');
    expect(fakes.deps.pushSubscription.acknowledge).not.toHaveBeenCalledWith(
      expect.any(String),
      ['ack-h2'],
    );
    expect(fakes.deps.pushSubscription.acknowledge).not.toHaveBeenCalledWith(
      expect.any(String),
      ['ack-h1'],
    );

    await useCase.handleGmailDeliveries([
      {
        ...delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ackId: 'ack-h1-retry',
      },
    ]);
    expect(
      processedCalls.filter((messages) => messages.includes('m1')),
    ).toHaveLength(2);
    expect(fakes.deps.pushSubscription.acknowledge).toHaveBeenCalledWith(
      expect.any(String),
      ['ack-h1-retry'],
    );
  });

  it.each([
    { outcome: 'failed', reason: 'triage failed' },
    { outcome: 'unjudged', reason: undefined },
  ])(
    'retries $outcome messages beyond five attempts and acknowledges after success',
    async ({ outcome, reason }) => {
      const processMessagesExecute = jest.fn().mockResolvedValueOnce({
        outcomes: [
          {
            messageKey: 'gmail:m1',
            outcome,
            ...(reason ? { reason } : {}),
          },
        ],
        triageUsages: [],
      });
      for (let attempt = 1; attempt < 6; attempt += 1)
        processMessagesExecute.mockResolvedValueOnce({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome,
              ...(reason ? { reason } : {}),
            },
          ],
          triageUsages: [],
        });
      processMessagesExecute.mockResolvedValue({
        outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
        triageUsages: [],
      });
      const { deps, acked, state, logs } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: processMessagesExecute,
        },
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest.fn().mockResolvedValue(gmailResource()),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          await useCase.handleGmailDeliveries([
            delivery({ emailAddress: 'u', historyId: '5' }),
          ]);
        } catch {}
      }
      expect(deps.processMessages.execute).toHaveBeenCalledTimes(6);
      expect(acked).toEqual([]);
      expect(state.state.gmailHistoryId).toBe('h1');
      expect(logs.join('\n')).toContain(`"outcome":"${outcome}"`);
      if (reason !== undefined)
        expect(logs.join('\n')).toContain(`"reason":"${reason}"`);
      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: '5' }),
      ]);
      expect(deps.processMessages.execute).toHaveBeenCalledTimes(7);
      expect(acked).toEqual(['ack-1']);
      expect(state.state.gmailHistoryId).toBe('h1');
    },
  );

  it('reports unjudged messages in dry run without failing the command', async () => {
    const { deps, logs } = dependencies({
      dryRun: true,
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'unjudged' }],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'u', historyId: '5' }),
      ]),
    ).resolves.toBeUndefined();
    expect(logs.join('\n')).toContain('"outcome":"unjudged"');
  });
  describe('search rate limit', () => {
    const rateLimitedOutcome = (resetAtEpochSeconds: number | null) => ({
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn().mockResolvedValue({
        outcomes: [
          {
            messageKey: 'gmail:m1',
            outcome: 'searchRateLimited',
            reason:
              'gh search failed with exit code 1: API rate limit exceeded',
            resetAtEpochSeconds,
          },
        ],
        triageUsages: [],
      }),
    });
    const setup = (resetAtEpochSeconds: number | null) =>
      dependencies({
        processMessages: rateLimitedOutcome(resetAtEpochSeconds),
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest.fn().mockResolvedValue(gmailResource()),
        },
      });
    const deliver = (useCase: ServeInboundMessagesUseCase) =>
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]);

    it('never gives up on a message whose search is rate limited, however many times it is retried', async () => {
      const { deps, acked, state } = setup(null);
      const useCase = new ServeInboundMessagesUseCase(deps);
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await expect(deliver(useCase)).resolves.toBeUndefined();
      }
      expect(acked).toEqual([]);
      expect(state.state.gmailHistoryId).toBe('h0');
      expect(deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
      expect(
        deps.stallIssueRepository.findOpenStallIssueUrl,
      ).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('gave up'),
      );
    });

    it('keeps retrying plain triage failures without a give-up stall issue', async () => {
      const { deps, acked, logs } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [
              { messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' },
            ],
            triageUsages: [],
          }),
        },
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest.fn().mockResolvedValue(gmailResource()),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      for (let attempt = 0; attempt < 7; attempt += 1) {
        try {
          await deliver(useCase);
        } catch {}
      }
      expect(acked).toEqual([]);
      expect(deps.processMessages.execute).toHaveBeenCalledTimes(7);
      expect(
        deps.stallIssueRepository.createStallIssue,
      ).not.toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'inbound-message ingest gave up on messages',
        }),
      );
      expect(logs.join('\n')).toContain('"outcome":"failed"');
      expect(logs.join('\n')).toContain('boom');
    });

    it('asks to wait at least 60 seconds when the reset time is unknown', async () => {
      const { deps } = setup(null);
      const useCase = new ServeInboundMessagesUseCase(deps);
      expect(useCase.searchRateLimitWaitMilliseconds()).toBe(0);
      await deliver(useCase);
      expect(useCase.searchRateLimitWaitMilliseconds()).toBe(60000);
    });

    it.each([
      {
        name: 'ahead of the minimum backoff',
        reset: '2026-12-13T00:03:00Z',
        expected: 120000,
      },
      {
        name: 'sooner than the minimum backoff',
        reset: '2026-12-13T00:01:45Z',
        expected: 60000,
      },
      {
        name: 'already in the past',
        reset: '2026-12-13T00:00:30Z',
        expected: 60000,
      },
    ])(
      'waits for the later of the reset time and 60 seconds when the reset is $name',
      async ({ reset, expected }) => {
        const { deps } = setup(Date.parse(reset) / 1000);
        const useCase = new ServeInboundMessagesUseCase(deps);
        await deliver(useCase);
        expect(useCase.searchRateLimitWaitMilliseconds()).toBe(expected);
      },
    );

    it('holds deliveries without processing them while the search limit has not reset', async () => {
      const { deps, processMessages, logs } = setup(null);
      const useCase = new ServeInboundMessagesUseCase(deps);
      await deliver(useCase);
      processMessages.execute.mockClear();
      await deliver(useCase);
      expect(processMessages.execute).not.toHaveBeenCalled();
      expect(logs.join('\n')).toContain('search rate limit');
    });

    it('never gives up when a comment-step quota refusal repeats across reset times', async () => {
      let nowIso = '2026-12-17T02:00:00Z';
      const resetAtEpochSeconds = Date.parse('2026-12-17T02:30:21Z') / 1000;
      const { deps, acked } = setup(resetAtEpochSeconds);
      deps.clock.nowIso.mockImplementation(() => nowIso);
      const useCase = new ServeInboundMessagesUseCase(deps);
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await expect(deliver(useCase)).resolves.toBeUndefined();
        nowIso = new Date((resetAtEpochSeconds + 1) * 1000).toISOString();
      }
      expect(acked).toEqual([]);
      expect(
        deps.stallIssueRepository.createStallIssue,
      ).not.toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'inbound-message ingest gave up on messages',
        }),
      );
    });

    it('holds a comment-step quota refusal until reset and then acknowledges the message after reprocessing', async () => {
      let nowIso = '2026-12-17T02:00:00Z';
      const resetAtEpochSeconds = Date.parse('2026-12-17T02:30:21Z') / 1000;
      const { deps, acked } = setup(resetAtEpochSeconds);
      deps.processMessages.execute
        .mockResolvedValueOnce({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'searchRateLimited',
              reason: 'comment quota refused',
              resetAtEpochSeconds,
            },
          ],
          triageUsages: [],
        })
        .mockResolvedValueOnce({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
          triageUsages: [],
        });
      deps.clock.nowIso.mockImplementation(() => nowIso);
      const useCase = new ServeInboundMessagesUseCase(deps);
      await deliver(useCase);
      expect(acked).toEqual([]);
      deps.processMessages.execute.mockClear();
      await deliver(useCase);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      nowIso = new Date((resetAtEpochSeconds + 1) * 1000).toISOString();
      await deliver(useCase);
      expect(deps.processMessages.execute).toHaveBeenCalledTimes(1);
      expect(acked).toEqual(['ack-1']);
      expect(deps.logWriter.write).toHaveBeenCalledWith(
        expect.stringContaining('search rate limit'),
      );
    });

    it('never gives up on repeated plain comment failures', async () => {
      const { deps, acked } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [
              {
                messageKey: 'gmail:m1',
                outcome: 'failed',
                reason: 'comment failed',
              },
            ],
            triageUsages: [],
          }),
        },
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest.fn().mockResolvedValue(gmailResource()),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      for (let attempt = 0; attempt < 7; attempt += 1) {
        try {
          await deliver(useCase);
        } catch {}
      }
      expect(acked).toEqual([]);
      expect(
        deps.stallIssueRepository.createStallIssue,
      ).not.toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'inbound-message ingest gave up on messages',
        }),
      );
    });
  });
});

describe('ServeInboundMessagesUseCase messages skipped as already processed', () => {
  type ProcessInput = Parameters<ProcessInboundMessagesUseCase['execute']>[0];

  it('does not put a skipped already-processed message into pending retries, and the next cycle does not record it again', async () => {
    const processedKeys = new Set(['gmail:m1']);
    let failSecondMessage = true;
    const processMessages = {
      isProcessed: jest.fn(async (messageKey: string) =>
        processedKeys.has(messageKey),
      ),
      execute: jest.fn(async (input: ProcessInput) => {
        const outcomes: InboundMessageOutcome[] = [];
        for (const message of input.messages) {
          const messageKey = `gmail:${message.messageId}`;
          if (processedKeys.has(messageKey)) {
            await input.onAlreadyProcessed?.(messageKey);
            continue;
          }
          if (message.messageId === 'm2' && failSecondMessage)
            throw new Error('unit failed');
          processedKeys.add(messageKey);
          outcomes.push({
            messageKey,
            outcome: 'recordedToDigest',
            issueUrl: 'https://example.invalid/tasks/1',
          });
        }
        return { outcomes, triageUsages: [] };
      }),
    };
    const { deps, state, recordIngestResult } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1', 'm2'],
            otherMessageIds: [],
          })
          .mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [],
            otherMessageIds: [],
          }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('unit failed');

    expect(state.state.gmailPendingRetries).not.toContainEqual(
      expect.objectContaining({ messageId: 'm1' }),
    );
    expect(state.state.gmailPendingRetries).toContainEqual(
      expect.objectContaining({ messageId: 'm2' }),
    );

    failSecondMessage = false;
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const recordedMessageIds = recordIngestResult.mock.calls.flatMap(
      ([record]: [PendingRecord]) =>
        record.outcomes.map((outcome: InboundMessageOutcome) =>
          outcome.messageKey.slice('gmail:'.length),
        ),
    );
    expect(recordedMessageIds).toEqual(['m2']);
    expect(state.state.gmailPendingRetries ?? []).toEqual([]);
  });

  it('removes an existing pending-retry entry for a message skipped as already processed', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(async (input: ProcessInput) => {
        await input.onAlreadyProcessed?.('gmail:m1');
        if (input.messages.some((message) => message.messageId === 'm2'))
          throw new Error('unit failed');
        return { outcomes: [], triageUsages: [] };
      }),
    };
    const { deps, state } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';
    const existingRetry = {
      messageId: 'm1',
      firstFailedAtIso: '2026-12-12T00:00:00Z',
    };
    state.state.gmailPendingRetries = [existingRetry];

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('unit failed');

    expect(state.state.gmailPendingRetries).not.toContainEqual(existingRetry);
    expect(state.state.gmailPendingRetries).toContainEqual(
      expect.objectContaining({ messageId: 'm2' }),
    );
  });
});

describe('ServeInboundMessagesUseCase durable ingest records', () => {
  type ProcessInput = Parameters<ProcessInboundMessagesUseCase['execute']>[0];

  const outcome: InboundMessageOutcome = {
    messageKey: 'gmail:m1',
    outcome: 'recordedToDigest',
    issueUrl: 'https://example.invalid/tasks/1',
  };

  const setup = (processMessages: { execute: jest.Mock }) => {
    const { deps, state, recordIngestResult } = dependencies({
      processMessages,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'ok',
            historyId: 'h1',
            messageIds: ['m1'],
            otherMessageIds: [],
          })
          .mockResolvedValue({
            kind: 'ok',
            historyId: 'h1',
            messageIds: [],
            otherMessageIds: [],
          }),
        getMessage: jest
          .fn()
          .mockResolvedValue(
            gmailResource({ id: 'm1', threadId: 'thread-m1' }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';
    return {
      deps,
      state,
      recordIngestResult,
      delivery: delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    };
  };

  it('persists outcomes from a marked message after processing rejects before reporting them', async () => {
    const processedKeys = new Set<string>();
    const githubWrites: string[] = [];
    const processMessages = {
      isProcessed: jest.fn(async (messageKey: string) =>
        processedKeys.has(messageKey),
      ),
      execute: jest.fn(async (input: ProcessInput) => {
        if (processedKeys.has('gmail:m1')) {
          await input.onAlreadyProcessed?.('gmail:m1');
          return { outcomes: [], triageUsages: [] };
        }
        await input.onBeforeProcessedMark?.('gmail:m1', [outcome]);
        githubWrites.push('m1');
        processedKeys.add('gmail:m1');
        throw new Error('processing stopped after mark');
      }),
    };
    const { deps, delivery, recordIngestResult } = setup(processMessages);
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(useCase.handleGmailDeliveries([delivery])).rejects.toThrow(
      'processing stopped after mark',
    );
    await useCase.handleGmailDeliveries([delivery]);

    expect(githubWrites).toEqual(['m1']);
    expect(recordIngestResult).toHaveBeenCalledTimes(1);
    expect(recordIngestResult).toHaveBeenCalledWith(
      expect.objectContaining({ outcomes: [outcome] }),
    );
  });

  it('persists outcomes from a marked message after a new use case instance starts', async () => {
    const processedKeys = new Set<string>();
    const githubWrites: string[] = [];
    const processMessages = {
      isProcessed: jest.fn(async (messageKey: string) =>
        processedKeys.has(messageKey),
      ),
      execute: jest.fn(async (input: ProcessInput) => {
        if (processedKeys.has('gmail:m1')) {
          await input.onAlreadyProcessed?.('gmail:m1');
          return { outcomes: [], triageUsages: [] };
        }
        await input.onBeforeProcessedMark?.('gmail:m1', [outcome]);
        githubWrites.push('m1');
        processedKeys.add('gmail:m1');
        throw new Error('processing stopped after mark');
      }),
    };
    const { deps, delivery, recordIngestResult } = setup(processMessages);

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([delivery]),
    ).rejects.toThrow('processing stopped after mark');
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery,
    ]);

    expect(githubWrites).toEqual(['m1']);
    expect(recordIngestResult).toHaveBeenCalledTimes(1);
    expect(recordIngestResult).toHaveBeenCalledWith(
      expect.objectContaining({ outcomes: [outcome] }),
    );
  });

  it('does not persist an owed record when processing rejects before marking the message', async () => {
    let attempts = 0;
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(async (input: ProcessInput) => {
        attempts += 1;
        if (attempts > 1) return { outcomes: [], triageUsages: [] };
        await input.onBeforeProcessedMark?.('gmail:m1', [outcome]);
        throw new Error('processing stopped before mark');
      }),
    };
    const { deps, delivery, recordIngestResult } = setup(processMessages);

    await expect(
      new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([delivery]),
    ).rejects.toThrow('processing stopped before mark');
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery,
    ]);

    expect(recordIngestResult).not.toHaveBeenCalled();
  });

  it('persists a successful message record only once across two cycles', async () => {
    const processedKeys = new Set<string>();
    const processMessages = {
      isProcessed: jest.fn(async (messageKey: string) =>
        processedKeys.has(messageKey),
      ),
      execute: jest.fn(async (input: ProcessInput) => {
        if (processedKeys.has('gmail:m1')) {
          await input.onAlreadyProcessed?.('gmail:m1');
          return { outcomes: [], triageUsages: [] };
        }
        await input.onBeforeProcessedMark?.('gmail:m1', [outcome]);
        processedKeys.add('gmail:m1');
        return { outcomes: [outcome], triageUsages: [] };
      }),
    };
    const { deps, delivery, recordIngestResult } = setup(processMessages);
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([delivery]);
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery,
    ]);

    const recordedArguments: unknown[] = recordIngestResult.mock.calls.flat();
    expect(recordIngestResult).toHaveBeenCalledTimes(1);
    expect(recordIngestResult).toHaveBeenCalledWith(
      expect.objectContaining({ outcomes: [outcome] }),
    );
    expect(recordedArguments[0]).not.toHaveProperty('mayAlreadyBeRecorded');
  });

  it('does not retry a persisted record when removing its marked retry rejects', async () => {
    const processedKeys = new Set<string>();
    const processMessages = {
      isProcessed: jest.fn(async (messageKey: string) =>
        processedKeys.has(messageKey),
      ),
      execute: jest.fn(async (input: ProcessInput) => {
        if (processedKeys.has('gmail:m1')) {
          await input.onAlreadyProcessed?.('gmail:m1');
          return { outcomes: [], triageUsages: [] };
        }
        await input.onBeforeProcessedMark?.('gmail:m1', [outcome]);
        processedKeys.add('gmail:m1');
        return { outcomes: [outcome], triageUsages: [] };
      }),
    };
    const pendingIngestRecordRepository =
      dependencies().pendingIngestRecordRepository;
    let saveAttempts = 0;
    pendingIngestRecordRepository.save.mockImplementation(
      async (records: PendingRecord[]): Promise<void> => {
        saveAttempts += 1;
        if (saveAttempts === 2) throw new Error('queue save unavailable');
        pendingIngestRecordRepository.records.splice(
          0,
          pendingIngestRecordRepository.records.length,
          ...records,
        );
      },
    );
    const { deps, delivery, recordIngestResult } = setup(processMessages);
    deps.pendingIngestRecordRepository = pendingIngestRecordRepository;
    const useCase = new ServeInboundMessagesUseCase(deps);

    await expect(useCase.handleGmailDeliveries([delivery])).rejects.toThrow(
      'queue save unavailable',
    );
    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery,
    ]);

    const recordedArguments: unknown[] = recordIngestResult.mock.calls.flat();
    expect(recordIngestResult).toHaveBeenCalledTimes(2);
    expect(recordedArguments[0]).toEqual(
      expect.objectContaining({ outcomes: [outcome] }),
    );
    expect(recordedArguments[0]).not.toHaveProperty('mayAlreadyBeRecorded');
    expect(recordedArguments[1]).toEqual(
      expect.objectContaining({
        outcomes: [outcome],
        mayAlreadyBeRecorded: true,
      }),
    );
  });

  it('serializes concurrent pending ingest record saves for messages in one cycle', async () => {
    const pendingRecords: PendingRecord[] = [];
    const savedRecords: PendingRecord[][] = [];
    let saveInProgress = false;
    const pendingIngestRecordRepository = {
      records: pendingRecords,
      load: jest.fn(async (): Promise<PendingRecord[]> => pendingRecords),
      save: jest.fn(async (records: PendingRecord[]): Promise<void> => {
        if (saveInProgress) throw new Error('concurrent pending record save');
        saveInProgress = true;
        await new Promise<void>((resolve) => setImmediate(resolve));
        savedRecords.push(records);
        pendingRecords.splice(0, pendingRecords.length, ...records);
        saveInProgress = false;
      }),
    };
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(async (input: ProcessInput) => {
        await Promise.all(
          input.messages.map(async (currentMessage) => {
            const messageKey = `gmail:${currentMessage.messageId}`;
            await input.onBeforeProcessedMark?.(messageKey, [
              {
                messageKey,
                outcome: 'recordedToDigest',
                issueUrl: 'https://example.invalid/tasks/1',
              },
            ]);
          }),
        );
        return {
          outcomes: input.messages.map((currentMessage) => ({
            messageKey: `gmail:${currentMessage.messageId}`,
            outcome: 'recordedToDigest' as const,
            issueUrl: 'https://example.invalid/tasks/1',
          })),
          triageUsages: [],
        };
      }),
    };
    const { deps, state, acked } = dependencies({
      processMessages,
      pendingIngestRecordRepository,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        }),
        getMessage: jest
          .fn()
          .mockImplementation(async (id: string) =>
            gmailResource({ id, threadId: `thread-${id}` }),
          ),
      },
    });
    state.state.gmailHistoryId = 'h0';

    await new ServeInboundMessagesUseCase(deps).handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const savedMessageKeys = savedRecords
      .flatMap((records) => records)
      .map((record) => record.outcomes[0]?.messageKey);
    expect(savedMessageKeys).toEqual(
      expect.arrayContaining(['gmail:m1', 'gmail:m2']),
    );
    expect(pendingRecords).toEqual([]);
    expect(acked).toEqual(['ack-1']);
  });
});
