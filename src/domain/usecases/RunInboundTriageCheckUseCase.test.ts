import { RunInboundTriageCheckUseCase } from './RunInboundTriageCheckUseCase';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
import { inboundNewTaskTitleOf } from '../services/inboundMessage/inboundTaskComment';
import {
  inboundRuleFixTaskTitleOf,
  packInboundOpusCheckBatches,
} from '../services/inboundMessage/inboundOpusCheck';

const stringContainingMatcher = (value: string): unknown =>
  expect.stringContaining(value);
const objectContainingMatcher = (value: object): unknown =>
  expect.objectContaining(value);

describe('RunInboundTriageCheckUseCase', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const project: InboundIngestProjectConfig = {
    projectCode: 'example',
    taskRepository: 'example-org/example-tasks',
    criteriaFilePath: 'criteria.md',
    skipLabelIds: [],
    newTaskLabelNames: [],
    newTaskLabelRules: [],
  };
  const makeRecord = (
    messageId: string,
    recordedAtIso: string,
    body = 'body',
  ): InboundTriageRecord => ({
    recordedAtIso,
    category: 'action',
    issueUrl: null,
    message: {
      messageId,
      channel: 'slack',
      conversationId: `conversation-${messageId}`,
      senderAddress: `slack:${messageId}`,
      sentAtIso: '2026-12-13T00:00:00.000Z',
      subject: 'subject',
      body,
      labelIds: [],
      isSentByMailbox: false,
      senderDisplayName: null,
    },
  });
  const initialState = (consumedRecordCount = 0): OpusCheckState => ({
    startedAtIso: '2026-12-13T00:00:00.000Z',
    checksCompleted: 0,
    lastCheckedAtIso: null,
    nextDueAtIso: '2026-12-13T01:00:00.000Z',
    stable: false,
    lastFailureAtIso: null,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    consumedRecordCount,
    checkFingerprint: 'test-fingerprint',
  });
  const errorOutput = (messageId: string, correctIssueUrl: string | null) =>
    JSON.stringify([
      {
        messageId,
        correctCategory: 'action',
        correctIssueUrl,
        reason: 'category was judged incorrectly',
      },
    ]);
  const commentBodyOf = (record: InboundTriageRecord): string =>
    [
      `Sender: ${record.message.senderAddress}`,
      `Sent at (UTC): ${record.message.sentAtIso}`,
      `Channel: ${record.message.channel}`,
      `Conversation id: ${record.message.conversationId}`,
      `Subject: ${record.message.subject}`,
      '',
      record.message.body,
    ].join('\n');
  const tasks = {
    findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
    commentOnTask: jest.fn(),
    createTask: jest.fn(),
    searchOpenTasksMentioning: jest.fn(),
    searchOpenTasksRecordingConversation: jest.fn(),
  };

  it('initializes and persists schedule state without calling Opus when no records are due', async () => {
    const state = { read: jest.fn(async () => null), write: jest.fn() };
    const log = { readAll: jest.fn(async () => []) };
    const triage = { runTriage: jest.fn() };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: log,
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T00:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result.kind).toBe('notDue');
    expect(state.write).toHaveBeenCalledTimes(1);
    expect(triage.runTriage).not.toHaveBeenCalled();
  });

  it('uses append order after consumedRecordCount, including records with earlier timestamps', async () => {
    const records = [
      makeRecord('already-consumed', '2026-12-13T03:00:00.000Z'),
      makeRecord('also-consumed', '2026-12-13T04:00:00.000Z'),
      makeRecord('appended-earlier', '2026-12-13T01:00:00.000Z'),
    ];
    const state = {
      read: jest.fn(async () => initialState(2)),
      write: jest.fn(),
    };
    const triage = {
      runTriage: jest.fn(async (_input: { model: string; prompt: string }) => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T05:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(
      expect.objectContaining({ kind: 'checked', recordsChecked: 1 }),
    );
    expect(triage.runTriage).toHaveBeenCalledTimes(1);
    expect(triage.runTriage.mock.calls[0][0].prompt).toContain(
      'messageId: appended-earlier',
    );
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        consumedRecordCount: 3,
        lastCheckedAtIso: '2026-12-13T05:00:00.000Z',
      }),
    );
  });

  it('sends every unchecked record exactly once across all prompt batches', async () => {
    const records = Array.from({ length: 40 }, (_, index) =>
      makeRecord(
        `message-${index}`,
        `2026-12-13T01:${String(index + 1).padStart(2, '0')}:00.000Z`,
        'x'.repeat(3900),
      ),
    );
    let currentState = initialState();
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const prompts: string[] = [];
    const triage = {
      runTriage: jest.fn(async ({ prompt }: { prompt: string }) => {
        prompts.push(prompt);
        return {
          rawText: '[]',
          inputTokens: 10,
          outputTokens: 5,
        };
      }),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository: tasks,
    });
    const first = await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(first.kind).toBe('checked');
    if (first.kind !== 'checked') return;
    expect(first).toEqual(
      expect.objectContaining({
        kind: 'checked',
        leftoverRecordCount: 0,
        recordsChecked: records.length,
        batchFailureReason: null,
      }),
    );
    expect(prompts.length).toBeGreaterThan(1);
    const sentMessageIds = prompts.flatMap((prompt) => {
      return [...prompt.matchAll(/messageId: (message-\d+)/g)].map(
        ([, messageId]) => messageId,
      );
    });
    expect(sentMessageIds).toHaveLength(records.length);
    expect(new Set(sentMessageIds)).toEqual(
      new Set(records.map((record) => record.message.messageId)),
    );
    expect(currentState).toEqual(
      expect.objectContaining({
        consumedRecordCount: records.length,
        checksCompleted: 1,
        nextDueAtIso: '2026-12-13T03:00:00.000Z',
        lastCheckedAtIso: '2026-12-13T02:00:00.000Z',
      }),
    );
  });

  it('reports a later batch throw after consuming only successful batches', async () => {
    const records = Array.from({ length: 40 }, (_, index) =>
      makeRecord(
        `later-failure-${index}`,
        '2026-12-13T01:00:00.000Z',
        'x'.repeat(3900),
      ),
    );
    let currentState = initialState();
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const prompts: string[] = [];
    let batchCalls = 0;
    const triage = {
      runTriage: jest.fn(async ({ prompt }: { prompt: string }) => {
        prompts.push(prompt);
        batchCalls += 1;
        if (batchCalls === 2) throw new Error('second batch unavailable');
        return { rawText: '[]', inputTokens: 1, outputTokens: 1 };
      }),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository: tasks,
    });

    const first = await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    const firstBatchSize = [
      ...prompts[0].matchAll(/messageId: (later-failure-\d+)/g),
    ].length;
    expect(first).toEqual(
      expect.objectContaining({
        kind: 'checked',
        leftoverRecordCount: records.length - firstBatchSize,
        recordsChecked: firstBatchSize,
        batchFailureReason: 'second batch unavailable',
        nextDueAtIso: '2026-12-13T03:00:00.000Z',
      }),
    );
    expect(currentState.consumedRecordCount).toBe(firstBatchSize);

    triage.runTriage.mockResolvedValue({
      rawText: '[]',
      inputTokens: 1,
      outputTokens: 1,
    });
    const second = await useCase.execute({
      nowIso: '2026-12-13T03:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(second).toEqual(
      expect.objectContaining({
        kind: 'checked',
        recordsChecked: records.length - firstBatchSize,
        leftoverRecordCount: 0,
      }),
    );
    expect(prompts.at(-1)).toContain(
      `messageId: later-failure-${firstBatchSize}`,
    );
  });

  it('reports errors from every batch and creates one rule-fix task', async () => {
    const records = Array.from({ length: 40 }, (_, index) =>
      makeRecord(
        `batch-error-${index}`,
        '2026-12-13T01:00:00.000Z',
        'x'.repeat(3900),
      ),
    );
    const state = {
      read: jest.fn(async () => initialState()),
      write: jest.fn(),
    };
    const taskRepository = { ...tasks, createTask: jest.fn() };
    const triage = {
      runTriage: jest.fn(async ({ prompt }: { prompt: string }) => {
        const messageId = prompt.match(/messageId: (batch-error-\d+)/)?.[1];
        return {
          rawText: JSON.stringify([
            {
              messageId,
              correctCategory: 'action',
              correctIssueUrl: null,
              reason: 'wrong category',
            },
          ]),
          inputTokens: 1,
          outputTokens: 1,
        };
      }),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result.kind).toBe('checked');
    if (result.kind !== 'checked') return;
    expect(result.errors).toHaveLength(2);
    expect(
      taskRepository.createTask.mock.calls.filter(
        ([task]: [{ title: string }]) =>
          task.title === inboundRuleFixTaskTitleOf('2026-12-13T02:00:00.000Z'),
      ),
    ).toHaveLength(1);
  });

  it('splits records with one recordedAtIso across checks without failing', async () => {
    const records = Array.from({ length: 40 }, (_, index) =>
      makeRecord(
        `same-time-${index}`,
        '2026-12-13T01:00:00.000Z',
        'x'.repeat(3900),
      ),
    );
    let currentState = initialState();
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository: tasks,
    });
    const result = await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result.kind).toBe('checked');
    if (result.kind !== 'checked') return;
    const expectedBatchCount = packInboundOpusCheckBatches({
      rulesText: 'rules',
      criteriaText: 'criteria',
      records,
    }).length;
    expect(triage.runTriage).toHaveBeenCalledTimes(expectedBatchCount);
    expect(state.write).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ consumedRecordCount: records.length }),
    );
    const next = await useCase.execute({
      nowIso: '2026-12-13T03:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(next).toEqual(
      expect.objectContaining({ kind: 'checked', leftoverRecordCount: 0 }),
    );
  });

  it('judges other records and reports an oversized record as unjudged', async () => {
    const state = {
      read: jest.fn(async () => initialState()),
      write: jest.fn(),
    };
    const triage = {
      runTriage: jest.fn(async (_input: { model: string; prompt: string }) => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: {
        readAll: jest.fn(async () => [
          makeRecord(
            'too-large',
            '2026-12-13T01:00:00.000Z',
            'x'.repeat(200000),
          ),
          makeRecord('small', '2026-12-13T01:01:00.000Z', 'small'),
        ]),
      },
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        recordsChecked: 1,
        leftoverRecordCount: 1,
        failedFollowUps: [
          {
            messageId: 'too-large',
            reason: 'Opus check prompt exceeds the byte limit',
          },
        ],
      }),
    );
    expect(triage.runTriage).toHaveBeenCalledTimes(1);
    expect(triage.runTriage.mock.calls[0][0].prompt).toContain(
      'messageId: small',
    );
    expect(triage.runTriage.mock.calls[0][0].prompt).not.toContain(
      'messageId: too-large',
    );
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ consumedRecordCount: 2, checksCompleted: 0 }),
    );
  });

  it('continues checking other records when one record cannot fit in a prompt batch', async () => {
    const records = [
      makeRecord('oversized', '2026-12-13T01:00:00.000Z', 'x'.repeat(100000)),
      makeRecord('small', '2026-12-13T01:01:00.000Z', 'small'),
    ];
    const state = {
      read: jest.fn(async () => initialState()),
      write: jest.fn(),
    };
    const triage = {
      runTriage: jest.fn(async (_input: { model: string; prompt: string }) => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };

    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(result).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(triage.runTriage).toHaveBeenCalled();
    expect(triage.runTriage.mock.calls[0][0].prompt).toContain(
      'messageId: small',
    );
  });

  it('leaves the consumed count unchanged when Claude throws', async () => {
    const state = {
      read: jest.fn(async () => initialState()),
      write: jest.fn(),
    };
    const triage = {
      runTriage: jest.fn(async () => {
        throw new Error('opus unavailable');
      }),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: {
        readAll: jest.fn(async () => [
          makeRecord('message', '2026-12-13T01:00:00.000Z'),
        ]),
      },
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'failed',
        reason: 'opus unavailable',
      }),
    );
    expect(triage.runTriage).toHaveBeenCalledTimes(1);
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ consumedRecordCount: 0, checksCompleted: 0 }),
    );
  });

  it('skips Opus for a due check with zero records', async () => {
    const state = {
      read: jest.fn(async () => initialState()),
      write: jest.fn(),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        recordsChecked: 0,
        leftoverRecordCount: 0,
      }),
    );
    expect(triage.runTriage).not.toHaveBeenCalled();
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        consumedRecordCount: 0,
        checksCompleted: 0,
        stable: false,
        lastCheckedAtIso: '2026-12-13T01:00:00.000Z',
        nextDueAtIso: '2026-12-13T02:00:00.000Z',
        totalInputTokens: 0,
        totalOutputTokens: 0,
      }),
    );
  });

  it('does not call Opus during a quiet period of successive due checks', async () => {
    let currentState: OpusCheckState = {
      ...initialState(),
      checksCompleted: 2,
    };
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (nextState: OpusCheckState) => {
        currentState = nextState;
      }),
    };
    const triage = { runTriage: jest.fn() };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: triage,
      taskRepository: tasks,
    });

    await useCase.execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    await useCase.execute({
      nowIso: '2026-12-13T03:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(triage.runTriage).not.toHaveBeenCalled();
    expect(currentState).toEqual(
      expect.objectContaining({
        checksCompleted: 2,
        nextDueAtIso: '2026-12-13T04:00:00.000Z',
      }),
    );
  });

  it('stores a failed correction comment as a pending follow-up while consuming the record', async () => {
    const record = makeRecord('message', '2026-12-13T01:00:00.000Z');
    const state = {
      read: jest.fn(async () => initialState()),
      write: jest.fn(),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: errorOutput(
          record.message.messageId,
          'https://github.com/example-org/example-tasks/issues/1',
        ),
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {
        throw new Error('comment unavailable');
      }),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: triage,
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        failedFollowUps: [
          { messageId: 'message', reason: 'comment unavailable' },
        ],
      }),
    );
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        consumedRecordCount: 1,
        pendingFollowUps: [
          {
            message: record.message,
            correctCategory: 'action',
            correctIssueUrl:
              'https://github.com/example-org/example-tasks/issues/1',
            reason: 'category was judged incorrectly',
          },
        ],
      }),
    );
  });

  it('retries a failed follow-up after the final check without calling Opus', async () => {
    const record = makeRecord('stable-retry', '2026-12-13T01:00:00.000Z');
    const pendingFollowUp = {
      message: record.message,
      correctCategory: 'action' as const,
      correctIssueUrl: 'https://github.com/example-org/example-tasks/issues/1',
      reason: 'correction required',
    };
    let currentState: OpusCheckState = {
      ...initialState(),
      checksCompleted: 12,
      nextDueAtIso: '2026-12-13T13:00:00.000Z',
      pendingFollowUps: [pendingFollowUp],
    };
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest
        .fn()
        .mockRejectedValueOnce(new Error('comment unavailable'))
        .mockResolvedValue(undefined),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: triage,
      taskRepository,
    });

    const finalCheck = await useCase.execute({
      nowIso: '2026-12-13T13:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(finalCheck).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(currentState).toEqual(
      expect.objectContaining({
        stable: true,
        nextDueAtIso: '2026-12-13T14:00:00.000Z',
        pendingFollowUps: [pendingFollowUp],
      }),
    );

    const beforeDue = await useCase.execute({
      nowIso: '2026-12-13T13:59:59.999Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(beforeDue).toEqual(expect.objectContaining({ kind: 'notDue' }));
    expect(triage.runTriage).toHaveBeenCalledTimes(1);

    const retry = await useCase.execute({
      nowIso: '2026-12-13T14:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(retry).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(taskRepository.commentOnTask).toHaveBeenCalledTimes(2);
    expect(triage.runTriage).toHaveBeenCalledTimes(1);
    expect(currentState).toEqual(
      expect.objectContaining({
        stable: true,
        nextDueAtIso: null,
        pendingFollowUps: [],
      }),
    );
  });

  it('retries a pending comment before judging the next window and removes it after success', async () => {
    const firstRecord = makeRecord('first', '2026-12-13T01:00:00.000Z');
    const secondRecord = makeRecord('second', '2026-12-13T02:00:00.000Z');
    let currentState: OpusCheckState = {
      ...initialState(),
      pendingFollowUps: [
        {
          message: firstRecord.message,
          correctCategory: 'action',
          correctIssueUrl:
            'https://github.com/example-org/example-tasks/issues/1',
          reason: 'category was judged incorrectly',
        },
      ],
    };
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const taskRepository = { ...tasks, commentOnTask: jest.fn(async () => {}) };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: {
        readAll: jest.fn(async () => [firstRecord, secondRecord]),
      },
      triageRepository: triage,
      taskRepository,
    });
    const result = await useCase.execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(taskRepository.commentOnTask).toHaveBeenCalledTimes(1);
    expect(result).toEqual(
      expect.objectContaining({ kind: 'checked', recordsChecked: 2 }),
    );
    expect(currentState).toEqual(
      expect.objectContaining({ consumedRecordCount: 2, pendingFollowUps: [] }),
    );
    expect(triage.runTriage).toHaveBeenCalledTimes(1);
  });

  it('keeps a pending comment and reports the retry failure', async () => {
    const record = makeRecord('message', '2026-12-13T01:00:00.000Z');
    const state = {
      read: jest.fn(async () => ({
        ...initialState(),
        pendingFollowUps: [
          {
            message: record.message,
            correctCategory: 'action',
            correctIssueUrl:
              'https://github.com/example-org/example-tasks/issues/1',
            reason: 'category was judged incorrectly',
          },
        ],
      })),
      write: jest.fn(),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {
        throw new Error('still unavailable');
      }),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: triage,
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(
      expect.objectContaining({
        failedFollowUps: [
          { messageId: 'message', reason: 'still unavailable' },
        ],
      }),
    );
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pendingFollowUps: [
          expect.objectContaining({
            reason: 'category was judged incorrectly',
          }),
        ],
      }),
    );
  });

  it('stores a failed rule-fix task and retries it on a later check', async () => {
    const record = makeRecord('message', '2026-12-13T01:00:00.000Z');
    let currentState = initialState();
    let createTaskCalls = 0;
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest
        .fn()
        .mockResolvedValueOnce({
          rawText: errorOutput(
            record.message.messageId,
            'https://github.com/example-org/example-tasks/issues/1',
          ),
          inputTokens: 1,
          outputTokens: 1,
        })
        .mockResolvedValueOnce({
          rawText: '[]',
          inputTokens: 1,
          outputTokens: 1,
        }),
    };
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {}),
      createTask: jest.fn(async () => {
        createTaskCalls += 1;
        if (createTaskCalls === 1) throw new Error('rule fix unavailable');
        return {
          issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
          title: 'rule fix',
        };
      }),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: triage,
      taskRepository,
    });
    const first = await useCase.execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(first).toEqual(expect.objectContaining({ kind: 'checked' }));
    if (first.kind !== 'checked') return;
    if (typeof first.ruleFixTaskTitle !== 'string')
      throw new Error('expected a rule fix task title');
    const expectedPendingRuleFixTask: { title: string; body: unknown } = {
      title: first.ruleFixTaskTitle,
      body: stringContainingMatcher('messageId: message'),
    };
    expect(currentState).toEqual(
      expect.objectContaining({
        pendingRuleFixTask: objectContainingMatcher(expectedPendingRuleFixTask),
      }),
    );
    const second = await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(taskRepository.createTask).toHaveBeenCalledTimes(2);
    expect(second).toEqual(
      expect.objectContaining({ kind: 'checked', failedFollowUps: [] }),
    );
    expect(currentState).toEqual(
      expect.objectContaining({ pendingRuleFixTask: null }),
    );
  });

  it('does not restore successful follow-ups when Opus fails after retrying them', async () => {
    const failedComment = makeRecord(
      'failed-comment',
      '2026-12-13T01:00:00.000Z',
    );
    const successfulComment = makeRecord(
      'successful-comment',
      '2026-12-13T02:00:00.000Z',
    );
    let currentState: OpusCheckState = {
      ...initialState(),
      pendingFollowUps: [
        {
          message: failedComment.message,
          correctCategory: 'action',
          correctIssueUrl:
            'https://github.com/example-org/example-tasks/issues/1',
          reason: 'failed pending comment',
        },
        {
          message: successfulComment.message,
          correctCategory: 'action',
          correctIssueUrl:
            'https://github.com/example-org/example-tasks/issues/2',
          reason: 'successful pending comment',
        },
      ],
      pendingRuleFixTask: { title: 'pending rule fix', body: 'rule fix body' },
    };
    const triageRecord = makeRecord(
      'opus-check-record',
      '2026-12-13T01:00:00.000Z',
    );
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest
        .fn()
        .mockRejectedValueOnce(new Error('opus unavailable'))
        .mockResolvedValueOnce({
          rawText: '[]',
          inputTokens: 1,
          outputTokens: 1,
        }),
    };
    const taskRepository = {
      ...tasks,
      createTask: jest.fn(async () => ({
        issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
        title: 'pending rule fix',
      })),
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest
        .fn()
        .mockRejectedValueOnce(new Error('comment unavailable'))
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [triageRecord]) },
      triageRepository: triage,
      taskRepository,
    });
    const first = await useCase.execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(first).toEqual(
      expect.objectContaining({ kind: 'failed', reason: 'opus unavailable' }),
    );
    expect(taskRepository.createTask).toHaveBeenCalledTimes(1);
    expect(taskRepository.createTask).toHaveBeenCalledWith({
      taskRepository: project.taskRepository,
      title: 'pending rule fix',
      body: 'rule fix body',
      labelNames: project.newTaskLabelNames,
    });
    expect(taskRepository.commentOnTask).toHaveBeenCalledTimes(2);
    expect(taskRepository.commentOnTask).toHaveBeenNthCalledWith(
      1,
      'https://github.com/example-org/example-tasks/issues/1',
      commentBodyOf(failedComment),
    );
    expect(taskRepository.commentOnTask).toHaveBeenNthCalledWith(
      2,
      'https://github.com/example-org/example-tasks/issues/2',
      commentBodyOf(successfulComment),
    );
    expect(currentState.pendingRuleFixTask).toBeNull();
    expect(currentState.pendingFollowUps).toEqual([
      expect.objectContaining({ message: failedComment.message }),
    ]);
    await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(taskRepository.createTask).toHaveBeenCalledTimes(1);
    expect(taskRepository.commentOnTask).toHaveBeenCalledTimes(3);
    expect(taskRepository.commentOnTask).toHaveBeenNthCalledWith(
      3,
      'https://github.com/example-org/example-tasks/issues/1',
      commentBodyOf(failedComment),
    );
    expect(currentState.pendingRuleFixTask).toBeNull();
    expect(currentState.pendingFollowUps).toEqual([]);
  });

  it('retries every pending follow-up with a pending rule-fix task and keeps only failed follow-ups', async () => {
    const firstComment = makeRecord(
      'first-comment',
      '2026-12-13T01:00:00.000Z',
    );
    const secondComment = makeRecord(
      'second-comment',
      '2026-12-13T02:00:00.000Z',
    );
    let currentState: OpusCheckState = {
      ...initialState(),
      pendingFollowUps: [
        {
          message: firstComment.message,
          correctCategory: 'action',
          correctIssueUrl:
            'https://github.com/example-org/example-tasks/issues/1',
          reason: 'first comment',
        },
        {
          message: secondComment.message,
          correctCategory: 'action',
          correctIssueUrl:
            'https://github.com/example-org/example-tasks/issues/2',
          reason: 'second comment',
        },
      ],
      pendingRuleFixTask: { title: 'pending rule fix', body: 'rule fix body' },
    };
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest
        .fn()
        .mockRejectedValueOnce(new Error('opus unavailable'))
        .mockResolvedValueOnce({
          rawText: '[]',
          inputTokens: 1,
          outputTokens: 1,
        }),
    };
    const taskRepository = {
      ...tasks,
      createTask: jest.fn(async () => ({
        issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
        title: 'pending rule fix',
      })),
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {}),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: triage,
      taskRepository,
    });

    await useCase.execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(taskRepository.createTask).toHaveBeenCalledTimes(1);
    expect(taskRepository.createTask).toHaveBeenCalledWith({
      taskRepository: project.taskRepository,
      title: 'pending rule fix',
      body: 'rule fix body',
      labelNames: project.newTaskLabelNames,
    });
    expect(taskRepository.commentOnTask).toHaveBeenCalledTimes(2);
    expect(taskRepository.commentOnTask).toHaveBeenNthCalledWith(
      1,
      'https://github.com/example-org/example-tasks/issues/1',
      commentBodyOf(firstComment),
    );
    expect(taskRepository.commentOnTask).toHaveBeenNthCalledWith(
      2,
      'https://github.com/example-org/example-tasks/issues/2',
      commentBodyOf(secondComment),
    );
    expect(currentState.pendingRuleFixTask).toBeNull();
    expect(currentState.pendingFollowUps).toEqual([]);

    await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(taskRepository.createTask).toHaveBeenCalledTimes(1);
    expect(taskRepository.commentOnTask).toHaveBeenCalledTimes(2);
    expect(taskRepository.commentOnTask).toHaveBeenNthCalledWith(
      1,
      'https://github.com/example-org/example-tasks/issues/1',
      commentBodyOf(firstComment),
    );
    expect(taskRepository.commentOnTask).toHaveBeenNthCalledWith(
      2,
      'https://github.com/example-org/example-tasks/issues/2',
      commentBodyOf(secondComment),
    );
  });

  it('appends new rule-fix errors to a pending task when its retry fails', async () => {
    const record = makeRecord('new-error', '2026-12-13T01:00:00.000Z');
    let currentState: OpusCheckState = {
      ...initialState(),
      pendingRuleFixTask: { title: 'original rule fix', body: 'original body' },
    };
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: errorOutput(
          record.message.messageId,
          'https://github.com/example-org/example-tasks/issues/1',
        ),
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const taskRepository = {
      ...tasks,
      createTask: jest.fn(async () => {
        throw new Error('rule fix unavailable');
      }),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: triage,
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(result).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(taskRepository.createTask).toHaveBeenCalledTimes(1);
    expect(taskRepository.createTask).toHaveBeenCalledWith({
      taskRepository: project.taskRepository,
      title: 'original rule fix',
      body: 'original body',
      labelNames: project.newTaskLabelNames,
    });
    expect(currentState.pendingRuleFixTask).toEqual({
      title: 'original rule fix',
      body: stringContainingMatcher('messageId: new-error'),
    });
    expect(currentState.pendingRuleFixTask?.body).toEqual(
      stringContainingMatcher('original body'),
    );
  });

  it('creates a new rule-fix task after a pending rule-fix retry succeeds', async () => {
    const record = makeRecord('new-error', '2026-12-13T01:00:00.000Z');
    let currentState: OpusCheckState = {
      ...initialState(),
      pendingRuleFixTask: { title: 'original rule fix', body: 'original body' },
    };
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: errorOutput(
          record.message.messageId,
          'https://github.com/example-org/example-tasks/issues/1',
        ),
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const taskRepository = {
      ...tasks,
      createTask: jest.fn(async () => ({
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        title: 'created rule fix',
      })),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: triage,
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(result).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(taskRepository.createTask).toHaveBeenCalledTimes(2);
    expect(taskRepository.createTask).toHaveBeenNthCalledWith(1, {
      taskRepository: project.taskRepository,
      title: 'original rule fix',
      body: 'original body',
      labelNames: project.newTaskLabelNames,
    });
    expect(taskRepository.createTask).toHaveBeenNthCalledWith(2, {
      taskRepository: project.taskRepository,
      title: stringContainingMatcher('2026-12-13'),
      body: stringContainingMatcher('messageId: new-error'),
      labelNames: project.newTaskLabelNames,
    });
    expect(currentState.pendingRuleFixTask).toBeNull();
  });

  it('skips an unparsable batch after three consecutive failures and resets the streak after success', async () => {
    const records = [
      makeRecord('first', '2026-12-13T01:00:00.000Z'),
      makeRecord('second', '2026-12-13T02:00:00.000Z'),
    ];
    let currentState = initialState();
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest
        .fn()
        .mockResolvedValueOnce({
          rawText: '{"messageId":"unknown"}',
          inputTokens: 1,
          outputTokens: 1,
        })
        .mockResolvedValueOnce({
          rawText: '{"messageId":"unknown"}',
          inputTokens: 1,
          outputTokens: 1,
        })
        .mockResolvedValueOnce({
          rawText: '[]',
          inputTokens: 1,
          outputTokens: 1,
        })
        .mockResolvedValueOnce({
          rawText: '{"messageId":"unknown"}',
          inputTokens: 1,
          outputTokens: 1,
        })
        .mockResolvedValueOnce({
          rawText: '{"messageId":"unknown"}',
          inputTokens: 1,
          outputTokens: 1,
        })
        .mockResolvedValueOnce({
          rawText: '{"messageId":"unknown"}',
          inputTokens: 1,
          outputTokens: 1,
        }),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository: tasks,
    });
    const outcomes = [];
    for (const nowIso of [
      '2026-12-13T01:00:00.000Z',
      '2026-12-13T02:00:00.000Z',
      '2026-12-13T03:00:00.000Z',
      '2026-12-13T04:00:00.000Z',
      '2026-12-13T05:00:00.000Z',
      '2026-12-13T06:00:00.000Z',
    ]) {
      outcomes.push(
        await useCase.execute({
          nowIso,
          opusModel: 'opus',
          rulesText: 'rules',
          criteriaText: 'criteria',
          project,
          dryRun: false,
          checkFingerprint: 'test-fingerprint',
        }),
      );
    }
    expect(outcomes.slice(0, 2)).toEqual([
      expect.objectContaining({ kind: 'failed' }),
      expect.objectContaining({ kind: 'failed' }),
    ]);
    expect(outcomes[2]).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(outcomes.slice(3, 5)).toEqual([
      expect.objectContaining({ kind: 'failed' }),
      expect.objectContaining({ kind: 'failed' }),
    ]);
    expect(outcomes[5]).toEqual(
      expect.objectContaining({ kind: 'failed', skippedRecordCount: 1 }),
    );
    expect(state.write).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ consumedRecordCount: 0 }),
    );
    expect(state.write).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ consumedRecordCount: 0 }),
    );
    expect(state.write).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ consumedRecordCount: 1 }),
    );
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ consumedRecordCount: 2 }),
    );
  });
  const correctionOutput = (
    messageId: string,
    correctCategory: string,
    correctIssueUrl: string | null,
  ) =>
    JSON.stringify([
      {
        messageId,
        correctCategory,
        correctIssueUrl,
        reason: 'judgement was wrong',
      },
    ]);
  const checkWithCorrection = (
    rawText: string,
    taskRepository: typeof tasks,
    projectOverride: InboundIngestProjectConfig = project,
  ) =>
    new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      },
      triageLogRepository: {
        readAll: jest.fn(async () => [
          makeRecord('message', '2026-12-13T01:00:00.000Z'),
        ]),
      },
      triageRepository: {
        runTriage: jest.fn(async () => ({
          rawText,
          inputTokens: 1,
          outputTokens: 1,
        })),
      },
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project: projectOverride,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

  it.each([
    {
      name: 'drops a correction for the task created by action triage',
      issueCreatedByTriage: true,
      recordIssueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      correctCategory: 'record' as const,
      correctIssueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      expectedErrors: 0,
      expectedFollowUps: [],
      expectedCommentCalls: 0,
      expectedCreateCalls: 0,
      expectedRuleFixTaskTitle: null,
    },
    {
      name: 'keeps a correction for a different pre-existing task',
      issueCreatedByTriage: true,
      recordIssueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      correctCategory: 'record' as const,
      correctIssueUrl: 'https://github.com/example-org/example-tasks/issues/12',
      expectedErrors: 1,
      expectedFollowUps: [
        {
          messageId: 'message',
          kind: 'commentOnTask' as const,
          issueUrl: 'https://github.com/example-org/example-tasks/issues/12',
        },
      ],
      expectedCommentCalls: 1,
      expectedCreateCalls: 1,
      expectedRuleFixTaskTitle: '2026-12-13',
    },
    {
      name: 'keeps a correction for an unmarked existing-task record',
      issueCreatedByTriage: false,
      recordIssueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      correctCategory: 'record' as const,
      correctIssueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      expectedErrors: 1,
      expectedFollowUps: [
        {
          messageId: 'message',
          kind: 'commentOnTask' as const,
          issueUrl: 'https://github.com/example-org/example-tasks/issues/11',
        },
      ],
      expectedCommentCalls: 1,
      expectedCreateCalls: 1,
      expectedRuleFixTaskTitle: '2026-12-13',
    },
    {
      name: 'keeps an ignore correction for a created task',
      issueCreatedByTriage: true,
      recordIssueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      correctCategory: 'ignore' as const,
      correctIssueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      expectedErrors: 1,
      expectedFollowUps: [{ messageId: 'message', kind: 'none' as const }],
      expectedCommentCalls: 0,
      expectedCreateCalls: 1,
      expectedRuleFixTaskTitle: '2026-12-13',
    },
  ])('$name', async (testCase) => {
    const record = {
      ...makeRecord('message', '2026-12-13T01:00:00.000Z'),
      issueUrl: testCase.recordIssueUrl,
      ...(testCase.issueCreatedByTriage
        ? { issueCreatedByTriage: true as const }
        : {}),
    };
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/13',
      title: 'rule fix',
    }));
    const taskRepository = { ...tasks, commentOnTask, createTask };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      },
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: {
        runTriage: jest.fn(async () => ({
          rawText: correctionOutput(
            'message',
            testCase.correctCategory,
            testCase.correctIssueUrl,
          ),
          inputTokens: 1,
          outputTokens: 1,
        })),
      },
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        followUps: testCase.expectedFollowUps,
        ruleFixTaskTitle:
          testCase.expectedRuleFixTaskTitle === null
            ? null
            : expect.stringContaining(testCase.expectedRuleFixTaskTitle),
      }),
    );
    if (result.kind !== 'checked') return;
    expect(result.errors).toHaveLength(testCase.expectedErrors);
    expect(result.failedFollowUps).toEqual([]);
    expect(commentOnTask).toHaveBeenCalledTimes(testCase.expectedCommentCalls);
    expect(createTask).toHaveBeenCalledTimes(testCase.expectedCreateCalls);
  });

  it.each([
    {
      name: 'derives the marker when the linked task body proves triage creation',
      lookupResult: true,
      expectedErrorCount: 0,
      expectedFollowUps: [],
      expectedCommentCalls: 0,
      expectedCreateCalls: 0,
      expectedRuleFixTaskTitle: null,
      expectedPromptIssue: 'https://github.com/example-org/example-tasks/issues/11 (created by the Haiku action triage of this message; it did not exist when this message was triaged, so it is not a candidate task)',
    },
    {
      name: 'keeps the existing correction when the linked task body does not prove triage creation',
      lookupResult: false,
      expectedErrorCount: 1,
      expectedFollowUps: [
        {
          messageId: 'stored-action',
          kind: 'commentOnTask' as const,
          issueUrl: 'https://github.com/example-org/example-tasks/issues/11',
        },
      ],
      expectedCommentCalls: 1,
      expectedCreateCalls: 1,
      expectedRuleFixTaskTitle: '2026-12-13',
      expectedPromptIssue:
        'https://github.com/example-org/example-tasks/issues/11',
    },
  ])('$name', async (testCase) => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/11';
    const record = {
      ...makeRecord('stored-action', '2026-12-13T01:00:00.000Z'),
      issueUrl,
    };
    const issueCreatedFromInboundMessage = jest.fn(
      async () => testCase.lookupResult,
    );
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/13',
      title: 'rule fix',
    }));
    const taskRepository = {
      ...tasks,
      issueCreatedFromInboundMessage,
      commentOnTask,
      createTask,
    };
    const prompts: string[] = [];
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      },
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: {
        runTriage: jest.fn(async ({ prompt }: { prompt: string }) => {
          prompts.push(prompt);
          return {
            rawText: correctionOutput('stored-action', 'record', issueUrl),
            inputTokens: 1,
            outputTokens: 1,
          };
        }),
      },
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        followUps: testCase.expectedFollowUps,
        ruleFixTaskTitle:
          testCase.expectedRuleFixTaskTitle === null
            ? null
            : expect.stringContaining(testCase.expectedRuleFixTaskTitle),
      }),
    );
    if (result.kind !== 'checked') return;
    expect(result.errors).toHaveLength(testCase.expectedErrorCount);
    expect(commentOnTask).toHaveBeenCalledTimes(testCase.expectedCommentCalls);
    expect(createTask).toHaveBeenCalledTimes(testCase.expectedCreateCalls);
    expect(prompts[0]).toContain(`linked issue: ${testCase.expectedPromptIssue}`);
    expect(issueCreatedFromInboundMessage).toHaveBeenCalledWith(
      issueUrl,
      record.message,
    );
  });

  it('only looks up linked issue bodies for action records with an issue URL', async () => {
    const issueCreatedFromInboundMessage = jest.fn(async () => false);
    const records = [
      {
        ...makeRecord('action-with-issue', '2026-12-13T01:00:00.000Z'),
        issueUrl: 'https://github.com/example-org/example-tasks/issues/11',
      },
      {
        ...makeRecord('ignore-with-issue', '2026-12-13T01:01:00.000Z'),
        category: 'ignore' as const,
        issueUrl: 'https://github.com/example-org/example-tasks/issues/12',
      },
      {
        ...makeRecord('record-with-issue', '2026-12-13T01:02:00.000Z'),
        category: 'record' as const,
        issueUrl: 'https://github.com/example-org/example-tasks/issues/13',
      },
      makeRecord('action-without-issue', '2026-12-13T01:03:00.000Z'),
    ];
    await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      },
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: {
        runTriage: jest.fn(async () => ({
          rawText: '[]',
          inputTokens: 1,
          outputTokens: 1,
        })),
      },
      taskRepository: { ...tasks, issueCreatedFromInboundMessage },
    }).execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(issueCreatedFromInboundMessage).toHaveBeenCalledTimes(1);
    expect(issueCreatedFromInboundMessage).toHaveBeenCalledWith(
      records[0].issueUrl,
      records[0].message,
    );
  });

  it('continues checking after a created-by-triage lookup fails', async () => {
    const issueX = 'https://github.com/example-org/example-tasks/issues/21';
    const issueY = 'https://github.com/example-org/example-tasks/issues/22';
    const recordA = {
      ...makeRecord('record-a', '2026-12-13T01:00:00.000Z'),
      issueUrl: issueX,
    };
    const recordB = {
      ...makeRecord('record-b', '2026-12-13T01:01:00.000Z'),
      issueUrl: issueY,
    };
    const issueCreatedFromInboundMessage = jest.fn(
      async (issueUrl: string) => {
        if (issueUrl === issueX) throw new Error('issue X is gone');
        return true;
      },
    );
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => ({ issueUrl: issueY, title: 'rule fix' }));
    const prompts: string[] = [];
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      },
      triageLogRepository: { readAll: jest.fn(async () => [recordA, recordB]) },
      triageRepository: {
        runTriage: jest.fn(async ({ prompt }: { prompt: string }) => {
          prompts.push(prompt);
          return {
            rawText: correctionOutput('record-b', 'record', issueY),
            inputTokens: 1,
            outputTokens: 1,
          };
        }),
      },
      taskRepository: {
        ...tasks,
        issueCreatedFromInboundMessage,
        commentOnTask,
        createTask,
      },
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });

    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        failedFollowUps: [
          { messageId: 'record-a', reason: 'created-by-triage lookup failed: issue X is gone' },
        ],
        ruleFixTaskTitle: null,
      }),
    );
    expect(commentOnTask).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(`linked issue: ${issueX}`);
    expect(prompts[0]).not.toContain(
      `linked issue: ${issueX} (created by the Haiku action triage`,
    );
  });

  it.each([
    { name: 'a string', thrownValue: 'issue X is gone' },
  ])(
    'reports a created-by-triage lookup failure thrown as $name',
    async ({ thrownValue }) => {
      const issueUrl = 'https://github.com/example-org/example-tasks/issues/21';
      const record = {
        ...makeRecord('record-a', '2026-12-13T01:00:00.000Z'),
        issueUrl,
      };
      const issueCreatedFromInboundMessage = jest.fn(async () => {
        throw thrownValue;
      });
      const result = await new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: {
          read: jest.fn(async () => initialState()),
          write: jest.fn(),
        },
        triageLogRepository: { readAll: jest.fn(async () => [record]) },
        triageRepository: {
          runTriage: jest.fn(async () => ({
            rawText: '[]',
            inputTokens: 1,
            outputTokens: 1,
          })),
        },
        taskRepository: { ...tasks, issueCreatedFromInboundMessage },
      }).execute({
        nowIso: '2026-12-13T01:00:00.000Z',
        opusModel: 'opus',
        rulesText: 'rules',
        criteriaText: 'criteria',
        project,
        dryRun: false,
        checkFingerprint: 'test-fingerprint',
      });

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'checked',
          failedFollowUps: [
            { messageId: 'record-a', reason: 'created-by-triage lookup failed: issue X is gone' },
          ],
        }),
      );
    },
  );

  it('propagates a created-task lookup failure before sending a batch', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/11';
    const issueCreatedFromInboundMessage = jest.fn(async () => {
      throw new Error('created-task lookup unavailable');
    });
    const record = {
      ...makeRecord('lookup-error', '2026-12-13T01:00:00.000Z'),
      issueUrl,
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };

    await expect(
      new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: {
          read: jest.fn(async () => initialState()),
          write: jest.fn(),
        },
        triageLogRepository: { readAll: jest.fn(async () => [record]) },
        triageRepository: triage,
        taskRepository: { ...tasks, issueCreatedFromInboundMessage },
      }).execute({
        nowIso: '2026-12-13T01:00:00.000Z',
        opusModel: 'opus',
        rulesText: 'rules',
        criteriaText: 'criteria',
        project,
        dryRun: false,
        checkFingerprint: 'test-fingerprint',
      }),
    ).rejects.toThrow('created-task lookup unavailable');
    expect(triage.runTriage).not.toHaveBeenCalled();
  });

  it('creates no message task and posts no comment for a record correction with no issue URL', async () => {
    const record = makeRecord('message', '2026-12-13T01:00:00.000Z');
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {}),
      createTask: jest.fn(async () => ({
        issueUrl: 'https://github.com/example-org/example-tasks/issues/9',
        title: 'rule fix',
      })),
    };
    const result = await checkWithCorrection(
      correctionOutput('message', 'record', null),
      taskRepository,
    );
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        followUps: [{ messageId: 'message', kind: 'none' }],
      }),
    );
    expect(taskRepository.createTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        title: inboundNewTaskTitleOf(record.message),
      }),
    );
    expect(taskRepository.commentOnTask).not.toHaveBeenCalled();
  });

  it('creates a task for an action correction with no issue URL', async () => {
    const record = makeRecord('message', '2026-12-13T01:00:00.000Z');
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {}),
      createTask: jest.fn(async () => ({
        issueUrl: 'https://github.com/example-org/example-tasks/issues/9',
        title: 'new task',
      })),
    };
    const result = await checkWithCorrection(
      correctionOutput('message', 'action', null),
      taskRepository,
    );
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        followUps: [{ messageId: 'message', kind: 'createTask' }],
      }),
    );
    expect(taskRepository.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: inboundNewTaskTitleOf(record.message),
      }),
    );
  });

  it('applies title-based labels when an action correction creates a task', async () => {
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {}),
      createTask: jest.fn(async () => ({
        issueUrl: 'https://github.com/example-org/example-tasks/issues/9',
        title: 'new task',
      })),
    };
    await checkWithCorrection(
      correctionOutput('message', 'action', null),
      taskRepository,
      {
        ...project,
        newTaskLabelNames: ['inbound-message'],
        newTaskLabelRules: [
          { titleIncludesAny: ['subject'], labelNames: ['subject-label'] },
        ],
      },
    );

    expect(taskRepository.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        labelNames: ['inbound-message', 'subject-label'],
      }),
    );
  });

  it('comments on the linked issue for a record correction with an issue URL', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const taskRepository = {
      ...tasks,
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      commentOnTask: jest.fn(async () => {}),
      createTask: jest.fn(async () => ({ issueUrl, title: 'rule fix' })),
    };
    const result = await checkWithCorrection(
      correctionOutput('message', 'record', issueUrl),
      taskRepository,
    );
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'checked',
        followUps: [{ messageId: 'message', kind: 'commentOnTask', issueUrl }],
      }),
    );
    expect(taskRepository.commentOnTask).toHaveBeenCalledWith(
      issueUrl,
      stringContainingMatcher('Conversation id: conversation-message'),
    );
  });

  it.each([
    {
      name: 'the linked candidate issue',
      recordIssueUrl: 'https://github.com/example-org/example-tasks/issues/2',
      correctionIssueUrl:
        'https://github.com/example-org/example-tasks/issues/2',
    },
    {
      name: 'an issue in the configured task repository',
      recordIssueUrl: null,
      correctionIssueUrl:
        'https://github.com/example-org/example-tasks/issues/3',
    },
  ])(
    'pins posting to $name in a new follow-up',
    async ({ recordIssueUrl, correctionIssueUrl }) => {
      const record = {
        ...makeRecord('message', '2026-12-13T01:00:00.000Z'),
        issueUrl: recordIssueUrl,
      };
      const commentOnTask = jest.fn(async () => {});
      const taskRepository = { ...tasks, commentOnTask };
      const result = await new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: {
          read: jest.fn(async () => initialState()),
          write: jest.fn(),
        },
        triageLogRepository: { readAll: jest.fn(async () => [record]) },
        triageRepository: {
          runTriage: jest.fn(async () => ({
            rawText: errorOutput('message', correctionIssueUrl),
            inputTokens: 1,
            outputTokens: 1,
          })),
        },
        taskRepository,
      }).execute({
        nowIso: '2026-12-13T01:00:00.000Z',
        opusModel: 'opus',
        rulesText: 'rules',
        criteriaText: 'criteria',
        project,
        dryRun: false,
        checkFingerprint: 'test-fingerprint',
      });
      expect(commentOnTask).toHaveBeenCalledWith(
        correctionIssueUrl,
        expect.any(String),
      );
      expect(result).toEqual(expect.objectContaining({ failedFollowUps: [] }));
    },
  );

  it('records and does not post an unauthorized destination in a new follow-up', async () => {
    const unauthorizedIssueUrl =
      'https://github.com/other-org/other-tasks/issues/9';
    const commentOnTask = jest.fn(async () => {});
    const state = {
      read: jest.fn(async () => initialState()),
      write: jest.fn(),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: {
        readAll: jest.fn(async () => [
          makeRecord('message', '2026-12-13T01:00:00.000Z'),
        ]),
      },
      triageRepository: {
        runTriage: jest.fn(async () => ({
          rawText: errorOutput('message', unauthorizedIssueUrl),
          inputTokens: 1,
          outputTokens: 1,
        })),
      },
      taskRepository: { ...tasks, commentOnTask },
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(commentOnTask).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      failedFollowUps: [
        {
          messageId: 'message',
          reason: `destination ${unauthorizedIssueUrl} is not allowed`,
        },
      ],
    });
  });

  it.each([
    {
      name: 'the configured repository issue',
      issueUrl: 'https://github.com/example-org/example-tasks/issues/4',
      allowed: true,
    },
    {
      name: 'an issue outside the configured repository',
      issueUrl: 'https://github.com/other-org/other-tasks/issues/10',
      allowed: false,
    },
  ])('validates $name in a pending retry', async ({ issueUrl, allowed }) => {
    const record = makeRecord('pending-message', '2026-12-13T01:00:00.000Z');
    const state = {
      read: jest.fn(async () => ({
        ...initialState(),
        stable: true,
        pendingFollowUps: [
          {
            message: record.message,
            correctCategory: 'action' as const,
            correctIssueUrl: issueUrl,
            reason: 'correction required',
          },
        ],
      })),
      write: jest.fn(),
    };
    const commentOnTask = jest.fn(async () => {});
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: { runTriage: jest.fn() },
      taskRepository: { ...tasks, commentOnTask },
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    if (allowed)
      expect(commentOnTask).toHaveBeenCalledWith(issueUrl, expect.any(String));
    else {
      expect(commentOnTask).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        failedFollowUps: [
          {
            messageId: 'pending-message',
            reason: `destination ${issueUrl} is not allowed`,
          },
        ],
      });
    }
  });

  it('resets a changed fingerprint before due checks and does not call Opus', async () => {
    const state = {
      read: jest.fn(async () => ({
        ...initialState(),
        checkFingerprint: 'old',
      })),
      write: jest.fn(),
    };
    const triage = { runTriage: jest.fn() };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'new',
    });
    expect(result).toEqual({
      kind: 'notDue',
      nextDueAtIso: '2026-12-13T02:00:00.000Z',
    });
    expect(state.write).toHaveBeenCalledWith(
      expect.objectContaining({
        checksCompleted: 0,
        stable: false,
        nextDueAtIso: '2026-12-13T02:00:00.000Z',
        checkFingerprint: 'new',
      }),
    );
    expect(triage.runTriage).not.toHaveBeenCalled();
  });

  it('resets legacy state once and proceeds on the next matching run', async () => {
    const legacyState = { ...initialState() };
    delete legacyState.checkFingerprint;
    const records = [
      makeRecord('legacy-state-record', '2026-12-13T01:00:00.000Z'),
    ];
    let currentState: OpusCheckState | null = legacyState;
    const state = {
      read: jest.fn(async () => currentState),
      write: jest.fn(async (next: OpusCheckState) => {
        currentState = next;
      }),
    };
    const triage = {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const useCase = new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => records) },
      triageRepository: triage,
      taskRepository: tasks,
    });
    const first = await useCase.execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'new',
    });
    const second = await useCase.execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'new',
    });
    expect(first).toEqual({
      kind: 'notDue',
      nextDueAtIso: '2026-12-13T02:00:00.000Z',
    });
    expect(second).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(triage.runTriage).toHaveBeenCalledTimes(1);
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ checkFingerprint: 'new' }),
    );
  });

  it('does not write a changed fingerprint during a dry run', async () => {
    const state = {
      read: jest.fn(async () => ({
        ...initialState(),
        checkFingerprint: 'old',
      })),
      write: jest.fn(),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: { runTriage: jest.fn() },
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: true,
      checkFingerprint: 'new',
    });
    expect(result).toEqual({
      kind: 'notDue',
      nextDueAtIso: '2026-12-13T02:00:00.000Z',
    });
    expect(state.write).not.toHaveBeenCalled();
  });

  it('applies duplicate record and duplicate task decisions on immediate paths', async () => {
    const cases = [
      {
        name: 'skips an already recorded comment',
        judgement: errorOutput(
          'message',
          'https://github.com/example-org/example-tasks/issues/1',
        ),
        recorded: true,
        existingTask: null,
        expectedCommentCalls: 0,
        expectedCreateCalls: 0,
      },
      {
        name: 'posts a comment when no record exists',
        judgement: errorOutput(
          'message',
          'https://github.com/example-org/example-tasks/issues/1',
        ),
        recorded: false,
        existingTask: null,
        expectedCommentCalls: 1,
        expectedCreateCalls: 0,
      },
      {
        name: 'skips creating a task when a matching task exists',
        judgement: correctionOutput('message', 'action', null),
        recorded: false,
        existingTask: {
          issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
          title: 'existing',
        },
        expectedCommentCalls: 0,
        expectedCreateCalls: 0,
      },
      {
        name: 'creates a task when no matching task exists',
        judgement: correctionOutput('message', 'action', null),
        recorded: false,
        existingTask: null,
        expectedCommentCalls: 0,
        expectedCreateCalls: 1,
      },
    ];
    for (const testCase of cases) {
      const commentOnTask = jest.fn(async () => undefined);
      const createTask = jest.fn(
        async (_request: { title: string; body: string }) => ({
          issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
          title: 'created',
        }),
      );
      const inboundMessageRecordedOn = jest.fn(async () => testCase.recorded);
      const findTaskCreatedFromInboundMessage = jest.fn(
        async () => testCase.existingTask,
      );
      const taskRepository = {
        ...tasks,
        commentOnTask,
        createTask,
        inboundMessageRecordedOn,
        findTaskCreatedFromInboundMessage,
      };
      await checkWithCorrection(testCase.judgement, taskRepository);
      expect(commentOnTask).toHaveBeenCalledTimes(
        testCase.expectedCommentCalls,
      );
      expect(
        createTask.mock.calls.filter(([request]) =>
          request.body.startsWith('Created from an inbound message'),
        ),
      ).toHaveLength(testCase.expectedCreateCalls);
    }
  });

  it('skips duplicate comments and tasks during pending follow-up retries', async () => {
    const record = makeRecord('retry-message', '2026-12-13T01:00:00.000Z');
    const pendingFollowUps = [
      {
        message: record.message,
        correctCategory: 'record' as const,
        correctIssueUrl:
          'https://github.com/example-org/example-tasks/issues/1',
        reason: 'retry comment',
      },
      {
        message: { ...record.message, messageId: 'retry-create' },
        correctCategory: 'action' as const,
        correctIssueUrl: null,
        reason: 'retry create',
      },
    ];
    const state = {
      read: jest.fn(async () => ({ ...initialState(), pendingFollowUps })),
      write: jest.fn(),
    };
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/3',
      title: 'created',
    }));
    const taskRepository = {
      ...tasks,
      commentOnTask,
      createTask,
      inboundMessageRecordedOn: jest.fn(async () => true),
      findTaskCreatedFromInboundMessage: jest.fn(async () => ({
        issueUrl: 'https://github.com/example-org/example-tasks/issues/4',
        title: 'existing',
      })),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: { runTriage: jest.fn() },
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(expect.objectContaining({ kind: 'checked' }));
    expect(commentOnTask).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
  });

  it('does not call duplicate lookup methods or writes during a dry run', async () => {
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
      title: 'created',
    }));
    const inboundMessageRecordedOn = jest.fn(async () => false);
    const findTaskCreatedFromInboundMessage = jest.fn(async () => null);
    const taskRepository = {
      ...tasks,
      commentOnTask,
      createTask,
      inboundMessageRecordedOn,
      findTaskCreatedFromInboundMessage,
    };
    await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      },
      triageLogRepository: {
        readAll: jest.fn(async () => [
          makeRecord('message', '2026-12-13T01:00:00.000Z'),
        ]),
      },
      triageRepository: {
        runTriage: jest.fn(async () => ({
          rawText: correctionOutput('message', 'action', null),
          inputTokens: 1,
          outputTokens: 1,
        })),
      },
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: true,
      checkFingerprint: 'test-fingerprint',
    });
    expect(inboundMessageRecordedOn).not.toHaveBeenCalled();
    expect(findTaskCreatedFromInboundMessage).not.toHaveBeenCalled();
    expect(commentOnTask).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
  });

  it('keeps a pending follow-up and reports a duplicate lookup failure', async () => {
    const record = makeRecord('lookup-error', '2026-12-13T01:00:00.000Z');
    const pendingFollowUp = {
      message: record.message,
      correctCategory: 'record' as const,
      correctIssueUrl: 'https://github.com/example-org/example-tasks/issues/1',
      reason: 'retry comment',
    };
    const state = {
      read: jest.fn(async () => ({
        ...initialState(),
        pendingFollowUps: [pendingFollowUp],
      })),
      write: jest.fn(),
    };
    const taskRepository = {
      ...tasks,
      commentOnTask: jest.fn(async () => undefined),
      inboundMessageRecordedOn: jest.fn(async () => {
        throw new Error('record lookup unavailable');
      }),
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => []) },
      triageRepository: { runTriage: jest.fn() },
      taskRepository,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
      checkFingerprint: 'test-fingerprint',
    });
    expect(result).toEqual(
      expect.objectContaining({
        failedFollowUps: [
          { messageId: 'lookup-error', reason: 'record lookup unavailable' },
        ],
      }),
    );
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ pendingFollowUps: [pendingFollowUp] }),
    );
  });
});
