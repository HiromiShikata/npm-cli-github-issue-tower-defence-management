import type {
  InboundStatusWakePendingRecord,
  InboundStatusWakePendingRepository,
} from './adapter-interfaces/InboundStatusWakePendingRepository';
import { UNANSWERED_EXPIRY_MILLISECONDS } from './InboundMessageStatusWakeUseCase';
import { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { Issue } from '../entities/Issue';
import { FieldOption, Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_QUALITY_CHECK_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { InboundMessageStatusWakeUseCase } from './InboundMessageStatusWakeUseCase';
import {
  AgentCommentWakeClaim,
  AgentCommentWakeLogRepository,
} from './adapter-interfaces/AgentCommentWakeLogRepository';
import {
  AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS,
  isAgentCommentWakeRateLimited,
} from './agentCommentWakeRateLimit';

const OWNER_ADDRESS = 'owner@owner-domain.test';
const FLEET_DOMAIN = 'fleet-domain.test';
const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const AWAITING_WORKSPACE_OPTION_ID = 'awaiting-workspace-option-id';
const STATUS_ENTERED_AT = new Date('2026-12-29T01:00:00Z');
const COMMENTED_AT = new Date('2026-12-29T02:00:00Z');

const option = (id: string, name: string): FieldOption => ({
  id,
  name,
  color: 'GRAY',
  description: '',
});

const projectOf = (): Project => ({
  id: 'project-1',
  url: 'https://github.com/users/example-org/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: [
      option(AWAITING_WORKSPACE_OPTION_ID, AWAITING_WORKSPACE_STATUS_NAME),
      option('todo-id', TODO_STATUS_NAME),
      option('awaiting-owner-id', AWAITING_OWNER_STATUS_NAME),
      option('quality-id', AWAITING_QUALITY_CHECK_STATUS_NAME),
      option('in-tmux-id', IN_TMUX_STATUS_NAME),
    ],
  },
  nextActionDate: { name: 'Next Action Date', fieldId: 'date-field-id' },
  nextActionHour: {
    name: 'Next Action Hour',
    fieldId: 'hour-field-id',
    options: [],
  },
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});

const issueOf = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'example-org/example-repo',
  number: 1,
  title: 'Ordinary task',
  state: 'OPEN',
  status: AWAITING_OWNER_STATUS_NAME,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: ISSUE_URL,
  assignees: [],
  labels: [],
  org: 'example-org',
  repo: 'example-repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-28T00:00:00Z'),
  author: 'agent-bot',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  statusEnteredAt: STATUS_ENTERED_AT,
  ...overrides,
});

const messageOf = (
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'counterparty@client-domain.test',
  senderDisplayName: 'Counterparty Person',
  sentAtIso: '2026-12-29T02:00:00.000Z',
  subject: 'Reminder',
  body: 'Please reply.',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

type FakeIssueRepository = {
  issue: Issue | null;
  updateStatusCalls: string[];
  clearedFieldIds: string[];
  updateStatusError: Error | null;
  getIssueByUrl: jest.Mock;
  updateStatus: jest.Mock;
  clearProjectField: jest.Mock;
  removeIssueFromProjectCache: jest.Mock;
};

type FakeAgentCommentWakeLogRepository = AgentCommentWakeLogRepository & {
  recordedKeys: string[];
};

const fakeAgentCommentWakeLogRepositoryOf =
  (): FakeAgentCommentWakeLogRepository => {
    const wakes = new Map<string, { commentKey: string; atMs: number }[]>();
    const fake: FakeAgentCommentWakeLogRepository = {
      recordedKeys: [],
      claimWake: jest.fn(
        async ({
          issueUrl,
          commentKey,
          atMs,
        }): Promise<AgentCommentWakeClaim> => {
          const issueWakes = wakes.get(issueUrl) ?? [];
          const recentWakes = issueWakes.filter(
            (wake) =>
              wake.atMs >= atMs - AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS,
          );
          wakes.set(issueUrl, recentWakes);
          if (recentWakes.some((wake) => wake.commentKey === commentKey))
            return { kind: 'alreadyClaimed' };
          if (
            isAgentCommentWakeRateLimited(
              recentWakes.map((wake) => wake.atMs),
              atMs,
            )
          )
            return {
              kind: 'rateLimited',
              retryAtMs:
                Math.min(...recentWakes.map((wake) => wake.atMs)) +
                AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS +
                1,
            };
          recentWakes.push({ commentKey, atMs });
          fake.recordedKeys.push(commentKey);
          return { kind: 'claimed' };
        },
      ),
      releaseWake: jest.fn(async ({ issueUrl, commentKey }) => {
        const issueWakes = wakes.get(issueUrl) ?? [];
        wakes.set(
          issueUrl,
          issueWakes.filter((wake) => wake.commentKey !== commentKey),
        );
        fake.recordedKeys = fake.recordedKeys.filter(
          (recordedKey) => recordedKey !== commentKey,
        );
      }),
    };
    return fake;
  };

const fakeIssueRepositoryOf = (issue: Issue | null): FakeIssueRepository => {
  const fake: FakeIssueRepository = {
    issue,
    updateStatusCalls: [],
    clearedFieldIds: [],
    updateStatusError: null,
    getIssueByUrl: jest.fn(async () => fake.issue),
    updateStatus: jest.fn(async (_project, target: Issue, statusId: string) => {
      if (fake.updateStatusError !== null) throw fake.updateStatusError;
      fake.updateStatusCalls.push(statusId);
      fake.issue = issueOf({
        ...target,
        status: AWAITING_WORKSPACE_STATUS_NAME,
        statusEnteredAt: new Date('2026-12-29T02:00:01Z'),
      });
    }),
    clearProjectField: jest.fn(async (_project, fieldId: string) => {
      fake.clearedFieldIds.push(fieldId);
    }),
    removeIssueFromProjectCache: jest.fn(async () => undefined),
  };
  return fake;
};

const useCaseOf = (
  fake: FakeIssueRepository,
  wakeLog?: AgentCommentWakeLogRepository,
  nowMs?: () => number,
) =>
  (() => {
    const dependencies = {
      issueRepository: fake,
      projectOf: async () => projectOf(),
      ownerSenderIds: [OWNER_ADDRESS],
      ownMailboxDomains: [FLEET_DOMAIN],
      wakeLog,
      nowMs,
    };
    return new InboundMessageStatusWakeUseCase(dependencies);
  })();

describe('InboundMessageStatusWakeUseCase', () => {
  test.each([
    { status: TODO_STATUS_NAME },
    { status: AWAITING_OWNER_STATUS_NAME },
    { status: AWAITING_QUALITY_CHECK_STATUS_NAME },
  ])(
    'moves a $status item to Awaiting Workspace on a counterparty message',
    async ({ status }) => {
      const fake = fakeIssueRepositoryOf(issueOf({ status }));
      const result = await useCaseOf(fake).run({
        issueUrl: ISSUE_URL,
        message: messageOf(),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      });
      expect(result).toEqual({ kind: 'woken' });
      expect(fake.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
    },
  );

  test('moves a meeting-titled item on a counterparty message', async () => {
    const fake = fakeIssueRepositoryOf(
      issueOf({ title: '相手との面談の準備と記録: 初回' }),
    );
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'woken' });
    expect(fake.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
  });

  test('clears the Next Action Date and Hour when moving', async () => {
    const fake = fakeIssueRepositoryOf(
      issueOf({
        nextActionDate: new Date('2027-01-05T00:00:00Z'),
        nextActionHour: 9,
      }),
    );
    await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(fake.clearedFieldIds).toEqual(['date-field-id', 'hour-field-id']);
  });

  test('leaves an In Tmux by human item as it is', async () => {
    const fake = fakeIssueRepositoryOf(
      issueOf({ status: IN_TMUX_STATUS_NAME }),
    );
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({
      kind: 'skipped',
      reason: 'statusNotTarget',
    });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('does not move an item with a Depended Issue URL', async () => {
    const fake = fakeIssueRepositoryOf(
      issueOf({ dependedIssueUrls: ['https://github.com/o/r/issues/9'] }),
    );
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'skipped', reason: 'dependedIssueUrlSet' });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('does not move an item without a model answer when no exclusion matches', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'unanswered' });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('does not move an item without a model answer when a list header matches', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf({
        hasSenderUnsubscribeHeader: true,
      }),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'skipped', reason: 'notHumanCounterparty' });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('reads the item live, bypassing the cache', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(fake.getIssueByUrl).toHaveBeenCalledWith(ISSUE_URL, {
      bypassCache: true,
    });
  });

  test('keeps a failed Status write pending and retries it on the next tick', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    fake.updateStatusError = new Error('GitHub refused the Status write');
    const useCase = useCaseOf(fake);
    const first = await useCase.run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(first).toEqual({ kind: 'pending' });
    fake.updateStatusError = null;
    await useCase.retryPending();
    expect(fake.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
    await useCase.retryPending();
    expect(fake.updateStatusCalls).toHaveLength(1);
  });

  test('does not move an item for an owner message', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf({ senderAddress: OWNER_ADDRESS }),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({
      kind: 'skipped',
      reason: 'notHumanCounterparty',
    });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('does not move an item for a comment written before the Status entry', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf({ sentAtIso: '2026-12-29T00:30:00.000Z' }),
      personToUs: true,
      commentedAt: new Date('2026-12-29T00:30:00Z'),
    });
    expect(result).toEqual({
      kind: 'skipped',
      reason: 'statusEnteredAfterComment',
    });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('moves an item for a message sent before the Status entry and commented after it', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf({ sentAtIso: '2026-12-29T00:30:00.000Z' }),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'woken' });
    expect(fake.updateStatus).toHaveBeenCalledTimes(1);
  });

  test('drops a pending move when the item re-entered a waiting Status after the comment', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    fake.updateStatusError = new Error('GitHub refused the Status write');
    const useCase = useCaseOf(fake);
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf(),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending' });
    fake.updateStatusError = null;
    fake.issue = issueOf({
      status: AWAITING_OWNER_STATUS_NAME,
      statusEnteredAt: new Date('2026-12-29T03:00:00Z'),
    });
    await useCase.retryPending();
    fake.issue = issueOf({ statusEnteredAt: STATUS_ENTERED_AT });
    await useCase.retryPending();
    expect(fake.updateStatus).toHaveBeenCalledTimes(1);
  });

  test('an automatic notice for the same item keeps a pending person message', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    fake.updateStatusError = new Error('GitHub refused the Status write');
    const useCase = useCaseOf(fake);
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf(),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending' });
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf({
          senderAddress: 'notices@partner-domain.test',
          subject: 'Your monthly statement',
        }),
        personToUs: false,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'skipped', reason: 'notHumanCounterparty' });
    fake.updateStatusError = null;
    await useCase.retryPending();
    expect(fake.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
  });

  test('a repeated evaluation of the same message does not write again', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const useCase = useCaseOf(fake);
    const message = messageOf();
    await useCase.run({
      issueUrl: ISSUE_URL,
      message,
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    const second = await useCase.run({
      issueUrl: ISSUE_URL,
      message,
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(second).toEqual({ kind: 'skipped', reason: 'statusNotTarget' });
    expect(fake.updateStatus).toHaveBeenCalledTimes(1);
  });

  test('a failing Status write stays pending and does not reject', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    fake.updateStatusError = new Error('GitHub refused the Status write');
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'pending' });
    expect(fake.updateStatus).toHaveBeenCalledTimes(1);
  });

  test('an automatic notice judged ignore with no model answer does not move an item', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf({
        senderAddress: 'notices@partner-domain.test',
        subject: 'Your monthly statement',
      }),
      personToUs: false,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'skipped', reason: 'notHumanCounterparty' });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('keeps a person message without a model answer unmoved until it is answered', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'unanswered' });
    expect(fake.updateStatus).not.toHaveBeenCalled();
  });

  test('an issue missing from the project is skipped', async () => {
    const fake = fakeIssueRepositoryOf(null);
    const result = await useCaseOf(fake).run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'skipped', reason: 'issueNotFound' });
  });

  test('stops a third counterparty wake within 60 minutes of two wakes on the same issue', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const wakeLog = fakeAgentCommentWakeLogRepositoryOf();
    let nowMs = 1_000_000;
    const useCase = useCaseOf(fake, wakeLog, () => nowMs);
    for (const messageId of ['message-1', 'message-2']) {
      fake.issue = issueOf();
      expect(
        await useCase.run({
          issueUrl: ISSUE_URL,
          message: messageOf({ messageId }),
          personToUs: true,
          commentedAt: COMMENTED_AT,
        }),
      ).toEqual({ kind: 'woken' });
      nowMs += 1;
    }
    fake.issue = issueOf();
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf({ messageId: 'message-3' }),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending', notBeforeMs: 4_600_001 });
    expect(fake.updateStatus).toHaveBeenCalledTimes(2);
  });

  test('counts an agent-comment wake and a counterparty wake together for one issue', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const wakeLog = fakeAgentCommentWakeLogRepositoryOf();
    let nowMs = 1_000_000;
    await wakeLog.claimWake({
      issueUrl: ISSUE_URL,
      commentKey: `${ISSUE_URL}#issuecomment-1`,
      atMs: nowMs,
    });
    const useCase = useCaseOf(fake, wakeLog, () => nowMs);
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf({ messageId: 'message-2' }),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'woken' });
    fake.issue = issueOf();
    nowMs += 1;
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf({ messageId: 'message-3' }),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending', notBeforeMs: 4_600_001 });
  });

  test('wakes a stopped counterparty message after the window passes', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const wakeLog = fakeAgentCommentWakeLogRepositoryOf();
    let nowMs = 1_000_000;
    const useCase = useCaseOf(fake, wakeLog, () => nowMs);
    for (const messageId of ['message-1', 'message-2']) {
      fake.issue = issueOf();
      expect(
        await useCase.run({
          issueUrl: ISSUE_URL,
          message: messageOf({ messageId }),
          personToUs: true,
          commentedAt: COMMENTED_AT,
        }),
      ).toEqual({ kind: 'woken' });
      nowMs += 1;
    }
    fake.issue = issueOf();
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf({ messageId: 'message-3' }),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending', notBeforeMs: 4_600_001 });
    nowMs = 1_000_000 + AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS + 1;
    fake.issue = issueOf();
    await useCase.retryPending();
    expect(fake.updateStatus).toHaveBeenCalledTimes(3);
    await useCase.retryPending();
    expect(fake.updateStatus).toHaveBeenCalledTimes(3);
  });

  test('does not read the issue again before the rate-limit retry time', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const wakeLog = fakeAgentCommentWakeLogRepositoryOf();
    let nowMs = 1_000_000;
    const useCase = useCaseOf(fake, wakeLog, () => nowMs);
    for (const messageId of ['message-1', 'message-2']) {
      fake.issue = issueOf();
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf({ messageId }),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      });
      nowMs += 1;
    }
    fake.issue = issueOf();
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf({ messageId: 'message-3' }),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending', notBeforeMs: 4_600_001 });
    const readsBeforeRetry = fake.getIssueByUrl.mock.calls.length;
    nowMs = 4_600_000;
    fake.issue = issueOf();
    await useCase.retryPending();
    expect(fake.getIssueByUrl).toHaveBeenCalledTimes(readsBeforeRetry);
    expect(fake.updateStatus).toHaveBeenCalledTimes(2);
    nowMs = 4_600_001;
    await useCase.retryPending();
    expect(fake.getIssueByUrl.mock.calls.length).toBeGreaterThan(
      readsBeforeRetry,
    );
  });

  test('releases the claim when the Status write fails', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const wakeLog = fakeAgentCommentWakeLogRepositoryOf();
    const nowMs = 1_000_000;
    const useCase = useCaseOf(fake, wakeLog, () => nowMs);
    const message = messageOf({ messageId: 'message-1' });
    fake.updateStatusError = new Error('GitHub refused the Status write');
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message,
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending' });
    expect(wakeLog.recordedKeys).toEqual([]);
    fake.updateStatusError = null;
    await useCase.retryPending();
    expect(fake.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
  });

  test('never wakes the same message twice', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const wakeLog = fakeAgentCommentWakeLogRepositoryOf();
    let nowMs = 1_000_000;
    const useCase = useCaseOf(fake, wakeLog, () => nowMs);
    const message = messageOf({ messageId: 'message-1' });
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message,
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'woken' });
    fake.issue = issueOf({
      status: AWAITING_OWNER_STATUS_NAME,
      statusEnteredAt: new Date('2026-12-29T03:00:00Z'),
    });
    nowMs += 1;
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message,
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'skipped', reason: 'alreadyWoken' });
    expect(fake.updateStatus).toHaveBeenCalledTimes(1);
  });
});

describe('InboundMessageStatusWakeUseCase pending store', () => {
  test('keeps a pending move in the store so a later process retries it', async () => {
    const saved: InboundStatusWakePendingRecord[] = [];
    const pendingRepository: InboundStatusWakePendingRepository = {
      load: async () => [...saved],
      update: async (change) => {
        saved.splice(0, saved.length, ...change([...saved]));
      },
    };
    const failing = fakeIssueRepositoryOf(issueOf());
    failing.updateStatusError = new Error('GitHub refused the Status write');
    const first = new InboundMessageStatusWakeUseCase({
      issueRepository: failing,
      projectOf: async () => projectOf(),
      ownerSenderIds: [OWNER_ADDRESS],
      ownMailboxDomains: [FLEET_DOMAIN],
      pendingRepository,
    });
    expect(
      await first.run({
        issueUrl: ISSUE_URL,
        message: messageOf(),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'pending' });
    expect(saved.map((record) => record.issueUrl)).toEqual([ISSUE_URL]);

    const healthy = fakeIssueRepositoryOf(issueOf());
    const later = new InboundMessageStatusWakeUseCase({
      issueRepository: healthy,
      projectOf: async () => projectOf(),
      ownerSenderIds: [OWNER_ADDRESS],
      ownMailboxDomains: [FLEET_DOMAIN],
      pendingRepository,
    });
    await later.retryPending();
    expect(healthy.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
    expect(saved).toEqual([]);
  });

  test('keeps the pending moves of other issues when a run saves the store', async () => {
    const otherRecord: InboundStatusWakePendingRecord = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/9',
      message: messageOf({ messageId: 'other-message' }),
      personToUs: true,
      commentedAtIso: COMMENTED_AT.toISOString(),
      askCount: 0,
      notBeforeIso: null,
    };
    const saved: InboundStatusWakePendingRecord[] = [otherRecord];
    const pendingRepository: InboundStatusWakePendingRepository = {
      load: async () => [...saved],
      update: async (change) => {
        saved.splice(0, saved.length, ...change([...saved]));
      },
    };
    const useCase = new InboundMessageStatusWakeUseCase({
      issueRepository: fakeIssueRepositoryOf(issueOf()),
      projectOf: async () => projectOf(),
      ownerSenderIds: [OWNER_ADDRESS],
      ownMailboxDomains: [FLEET_DOMAIN],
      pendingRepository,
    });
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf(),
        personToUs: true,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'woken' });
    expect(saved).toEqual([otherRecord]);
  });
});

describe('InboundMessageStatusWakeUseCase unanswered messages', () => {
  const storeOf = (initial: InboundStatusWakePendingRecord[] = []) => {
    const saved = [...initial];
    const repository: InboundStatusWakePendingRepository = {
      load: async () => [...saved],
      update: async (change) => {
        saved.splice(0, saved.length, ...change([...saved]));
      },
    };
    return { saved, repository };
  };
  const unansweredUseCaseOf = (
    fake: FakeIssueRepository,
    store: ReturnType<typeof storeOf>,
    askWrittenByPerson: (message: InboundMessage) => Promise<boolean | null>,
    clock: { nowMs: number } = { nowMs: COMMENTED_AT.getTime() + 60_000 },
  ) =>
    new InboundMessageStatusWakeUseCase({
      issueRepository: fake,
      projectOf: async () => projectOf(),
      ownerSenderIds: [OWNER_ADDRESS],
      ownMailboxDomains: [FLEET_DOMAIN],
      pendingRepository: store.repository,
      askWrittenByPerson,
      nowMs: () => clock.nowMs,
    });

  test('does not move an automatic notice that has no model answer', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const store = storeOf();
    const askWrittenByPerson = jest.fn(async () => true);
    const result = await unansweredUseCaseOf(
      fake,
      store,
      askWrittenByPerson,
    ).run({
      issueUrl: ISSUE_URL,
      message: messageOf({ hasSenderUnsubscribeHeader: true }),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    expect(result).toEqual({ kind: 'skipped', reason: 'notHumanCounterparty' });
    expect(fake.updateStatus).not.toHaveBeenCalled();
    expect(store.saved).toEqual([]);
  });

  test('moves a person message once a later answer says a person wrote it', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const store = storeOf();
    const clock = { nowMs: COMMENTED_AT.getTime() + 60_000 };
    const useCase = unansweredUseCaseOf(fake, store, async () => true, clock);
    expect(
      await useCase.run({
        issueUrl: ISSUE_URL,
        message: messageOf(),
        personToUs: null,
        commentedAt: COMMENTED_AT,
      }),
    ).toEqual({ kind: 'unanswered' });
    expect(store.saved.map((record) => record.personToUs)).toEqual([null]);
    expect(fake.updateStatus).not.toHaveBeenCalled();
    clock.nowMs += 60 * 60 * 1000;
    await useCase.retryPending();
    expect(fake.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
    expect(store.saved).toEqual([]);
  });

  test('drops an unanswered message without moving the item when a later answer says no person wrote it', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const store = storeOf();
    const clock = { nowMs: COMMENTED_AT.getTime() + 60_000 };
    const useCase = unansweredUseCaseOf(fake, store, async () => false, clock);
    await useCase.run({
      issueUrl: ISSUE_URL,
      message: messageOf(),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    clock.nowMs += 60 * 60 * 1000;
    await useCase.retryPending();
    expect(fake.updateStatus).not.toHaveBeenCalled();
    expect(store.saved).toEqual([]);
  });

  test('keeps two pending moves of one issue apart', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    fake.updateStatusError = new Error('GitHub refused the Status write');
    const store = storeOf();
    const useCase = unansweredUseCaseOf(fake, store, async () => null);
    await useCase.run({
      issueUrl: ISSUE_URL,
      message: messageOf({ messageId: 'message-1' }),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    await useCase.run({
      issueUrl: ISSUE_URL,
      message: messageOf({ messageId: 'message-2' }),
      personToUs: true,
      commentedAt: COMMENTED_AT,
    });
    expect(store.saved.map((record) => record.message.messageId)).toEqual([
      'message-1',
      'message-2',
    ]);
  });

  test('drops an unanswered message after 24 hours and logs the issue and message id', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const fake = fakeIssueRepositoryOf(issueOf());
    const store = storeOf();
    const useCase = unansweredUseCaseOf(fake, store, async () => null, {
      nowMs: COMMENTED_AT.getTime() + UNANSWERED_EXPIRY_MILLISECONDS,
    });
    await useCase.run({
      issueUrl: ISSUE_URL,
      message: messageOf({ messageId: 'message-1' }),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    await useCase.retryPending();
    expect(fake.updateStatus).not.toHaveBeenCalled();
    expect(store.saved).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(ISSUE_URL));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('message-1'));
    errorSpy.mockRestore();
  });

  test('keeps an unanswered message pending when asking again fails and asks again on the next retry', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const fake = fakeIssueRepositoryOf(issueOf());
    const store = storeOf();
    const ask = jest
      .fn<Promise<boolean | null>, [InboundMessage]>()
      .mockRejectedValueOnce(new Error('rate limited'))
      .mockResolvedValueOnce(true);
    const clock = { nowMs: COMMENTED_AT.getTime() + 60_000 };
    const useCase = unansweredUseCaseOf(fake, store, ask, clock);
    await useCase.run({
      issueUrl: ISSUE_URL,
      message: messageOf({ messageId: 'message-1' }),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    clock.nowMs += 60 * 60 * 1000;
    await useCase.retryPending();
    expect(fake.updateStatus).not.toHaveBeenCalled();
    expect(store.saved.map((record) => record.message.messageId)).toEqual([
      'message-1',
    ]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('message-1'));
    clock.nowMs += 60 * 60 * 1000;
    await useCase.retryPending();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(fake.updateStatusCalls).toEqual([AWAITING_WORKSPACE_OPTION_ID]);
    expect(store.saved).toEqual([]);
    errorSpy.mockRestore();
  });

  test('asks at most 30 times in 24 hours and drops the message at expiry', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const fake = fakeIssueRepositoryOf(issueOf());
    const store = storeOf();
    const ask = jest.fn(async (): Promise<boolean | null> => null);
    const clock = { nowMs: COMMENTED_AT.getTime() + 60_000 };
    const useCase = unansweredUseCaseOf(fake, store, ask, clock);
    await useCase.run({
      issueUrl: ISSUE_URL,
      message: messageOf({ messageId: 'message-1' }),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    const tickMs = 30 * 1000;
    while (
      clock.nowMs - COMMENTED_AT.getTime() <
      UNANSWERED_EXPIRY_MILLISECONDS + tickMs
    ) {
      clock.nowMs += tickMs;
      await useCase.retryPending();
    }
    expect(ask.mock.calls.length).toBeGreaterThan(0);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(30);
    expect(fake.updateStatus).not.toHaveBeenCalled();
    expect(store.saved).toEqual([]);
    errorSpy.mockRestore();
  });

  test('after a restart does not ask again before the stored next-ask time', async () => {
    const fake = fakeIssueRepositoryOf(issueOf());
    const store = storeOf();
    const ask = jest.fn(async (): Promise<boolean | null> => null);
    const clock = { nowMs: COMMENTED_AT.getTime() + 60_000 };
    await unansweredUseCaseOf(fake, store, ask, clock).run({
      issueUrl: ISSUE_URL,
      message: messageOf({ messageId: 'message-1' }),
      personToUs: null,
      commentedAt: COMMENTED_AT,
    });
    clock.nowMs += 60_000;
    await unansweredUseCaseOf(fake, store, ask, clock).retryPending();
    expect(ask).toHaveBeenCalledTimes(1);
    const nextAskMs = new Date(store.saved[0]?.notBeforeIso ?? '').getTime();
    expect(nextAskMs).toBe(clock.nowMs + 2 * 60 * 1000);
    clock.nowMs = nextAskMs - 1;
    await unansweredUseCaseOf(fake, store, ask, clock).retryPending();
    expect(ask).toHaveBeenCalledTimes(1);
    clock.nowMs = nextAskMs;
    await unansweredUseCaseOf(fake, store, ask, clock).retryPending();
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
