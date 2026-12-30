import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
import { RunInboundTriageCheckUseCase } from './RunInboundTriageCheckUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-org/example-tasks',
  projectUrl: 'https://github.com/users/example-org/projects/7',
  criteriaFilePath: 'criteria.md',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
};

const record = (
  messageId: string,
  category: 'action' | 'record' | 'ignore',
): InboundTriageRecord => ({
  recordedAtIso: '2026-12-13T01:00:00.000Z',
  category,
  issueUrl: null,
  message: {
    messageId,
    channel: 'slack',
    conversationId: `conversation-${messageId}`,
    senderAddress: `slack:${messageId}`,
    senderDisplayName: null,
    sentAtIso: '2026-12-13T00:00:00.000Z',
    subject: 'subject',
    body: 'body',
    labelIds: [],
    isSentByMailbox: false,
  },
});

const state = (overrides: Partial<OpusCheckState> = {}): OpusCheckState => ({
  startedAtIso: '2026-12-13T00:00:00.000Z',
  checksCompleted: 0,
  lastCheckedAtIso: null,
  nextDueAtIso: '2026-12-13T01:00:00.000Z',
  stable: false,
  lastFailureAtIso: null,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  consumedRecordCount: 0,
  checkFingerprint: 'fingerprint',
  ...overrides,
});

const run = async (
  records: InboundTriageRecord[],
  output: unknown,
  initial = state(),
  createTaskError?: Error,
  digestIssueTitle?: string,
) => {
  let currentState = initial;
  const writes: OpusCheckState[] = [];
  const createTask = jest.fn(async () => {
    if (createTaskError !== undefined) throw createTaskError;
    return {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/9',
      title: 'rule fix',
    };
  });
  const commentOnTask = jest.fn(async () => undefined);
  const result = await new RunInboundTriageCheckUseCase({
    opusCheckStateRepository: {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
        writes.push(next);
      }),
    },
    triageLogRepository: { readAll: jest.fn(async () => records) },
    triageRepository: {
      runTriage: jest.fn(async () => ({
        rawText: JSON.stringify(output),
        inputTokens: 1,
        outputTokens: 1,
      })),
    },
    taskRepository: {
      ...(digestIssueTitle === undefined
        ? {}
        : {
            findTaskTextByIssueUrl: jest.fn(async (issueUrl: string) => ({
              issueUrl,
              title: digestIssueTitle,
              body: '',
              inboundWrittenComments: [],
              otherComments: [],
            })),
          }),
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask,
    },
  }).execute({
    nowIso: '2026-12-13T02:00:00.000Z',
    opusModel: 'opus',
    rulesText: 'rules',
    criteriaText: 'criteria',
    project,
    dryRun: false,
    checkFingerprint: 'fingerprint',
  });
  return { result, currentState, writes, createTask, commentOnTask };
};

const error = (
  messageId: string,
  correctCategory: string,
  correctIssueUrl: string | null = null,
) => ({
  messageId,
  correctCategory,
  correctIssueUrl,
  reason: 'wrong',
});

const isAsymmetricMatcher = (value: unknown): value is jest.AsymmetricMatcher =>
  typeof value === 'object' && value !== null && 'asymmetricMatch' in value;

const stringContainingMatcher = (value: string): jest.AsymmetricMatcher => {
  const matcher: unknown = expect.stringContaining(value);
  if (!isAsymmetricMatcher(matcher))
    throw new Error('Expected an asymmetric matcher');
  return matcher;
};

const notStringContainingMatcher = (value: string): jest.AsymmetricMatcher => {
  const matcher: unknown = expect.not.stringContaining(value);
  if (!isAsymmetricMatcher(matcher))
    throw new Error('Expected an asymmetric matcher');
  return matcher;
};

describe('RunInboundTriageCheckUseCase effect-gated rule fixes', () => {
  it.each([
    [
      'recorded ignore corrected to record without destination',
      'ignore',
      error('m1', 'record'),
    ],
    ['recorded ignore corrected to ignore', 'ignore', error('m1', 'ignore')],
  ] as const)(
    'returns %s as an error without a rule-fix task',
    async (_name, recordedCategory, correction) => {
      const outcome = await run([record('m1', recordedCategory)], [correction]);
      expect(outcome.result).toEqual(
        expect.objectContaining({
          kind: 'checked',
          errors: [correction],
          ruleFixTaskTitle: null,
        }),
      );
      expect(outcome.createTask).not.toHaveBeenCalled();
      const zeroErrorOutcome = await run([record('m1', recordedCategory)], []);
      expect(outcome.currentState).toEqual(zeroErrorOutcome.currentState);
    },
  );

  it.each([
    ['action corrected to ignore', 'action', error('m1', 'ignore')],
    [
      'record with destination corrected to ignore',
      'record',
      error('m1', 'ignore'),
    ],
  ] as const)(
    'creates a rule-fix task for %s',
    async (_name, recordedCategory, correction) => {
      const input = record('m1', recordedCategory);
      if (recordedCategory === 'record')
        input.issueUrl =
          'https://github.com/example-org/example-tasks/issues/1';
      const outcome = await run([input], [correction]);
      expect(outcome.result).toEqual(
        expect.objectContaining({
          kind: 'checked',
          errors: [correction],
        }),
      );
      expect(
        outcome.result.kind === 'checked'
          ? outcome.result.ruleFixTaskTitle
          : null,
      ).toEqual(expect.any(String));
      expect(outcome.createTask).toHaveBeenCalledTimes(1);
    },
  );

  it('lists only effectful errors in a mixed rule-fix task body', async () => {
    const effectful = error('effectful', 'ignore');
    const noEffect = error('no-effect', 'record');
    const outcome = await run(
      [record('effectful', 'action'), record('no-effect', 'ignore')],
      [effectful, noEffect],
    );
    expect(outcome.result).toEqual(
      expect.objectContaining({ errors: [effectful, noEffect] }),
    );
    expect(outcome.createTask).toHaveBeenCalledWith(
      expect.objectContaining<{ body: jest.AsymmetricMatcher }>({
        body: stringContainingMatcher('messageId: effectful'),
      }),
    );
    expect(outcome.createTask).toHaveBeenCalledWith(
      expect.objectContaining<{ body: jest.AsymmetricMatcher }>({
        body: notStringContainingMatcher('messageId: no-effect'),
      }),
    );
  });

  it('retries a pending rule-fix task even when the current check has only no-effect errors', async () => {
    const pending = { title: 'pending rule fix', body: 'pending body' };
    const outcome = await run(
      [record('m1', 'ignore')],
      [error('m1', 'record')],
      state({ pendingRuleFixTask: pending }),
    );
    expect(outcome.createTask).toHaveBeenCalledWith(
      expect.objectContaining(pending),
    );
    expect(outcome.createTask).toHaveBeenCalledTimes(1);
    expect(outcome.currentState.pendingRuleFixTask).toBeNull();
  });

  it('keeps a pending rule-fix task and records a failed follow-up when retry fails', async () => {
    const pending = { title: 'pending rule fix', body: 'pending body' };
    const outcome = await run(
      [record('m1', 'ignore')],
      [error('m1', 'record')],
      state({ pendingRuleFixTask: pending }),
      new Error('still unavailable'),
    );
    expect(outcome.result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        failedFollowUps: [{ messageId: '', reason: 'still unavailable' }],
      }),
    );
    expect(outcome.currentState.pendingRuleFixTask).toEqual(pending);
  });

  it('rejects a digest issue as a rule-check follow-up destination', async () => {
    const digestIssueUrl =
      'https://github.com/example-org/example-tasks/issues/10';
    const outcome = await run(
      [record('m1', 'action')],
      [error('m1', 'record', digestIssueUrl)],
      state(),
      undefined,
      '連絡の記録（宛先なし） 2026-12-13',
    );
    expect(outcome.commentOnTask).not.toHaveBeenCalled();
    expect(outcome.result).toEqual(
      expect.objectContaining({
        failedFollowUps: [
          {
            messageId: 'm1',
            reason: `destination ${digestIssueUrl} is not allowed`,
          },
        ],
      }),
    );
  });
});
