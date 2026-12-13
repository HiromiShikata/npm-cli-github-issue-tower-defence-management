import { RunInboundTriageCheckUseCase } from './RunInboundTriageCheckUseCase';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
describe('RunInboundTriageCheckUseCase', () => {
  it('initializes and persists schedule state without calling Opus when no records are due', async () => {
    const state = { read: jest.fn(async () => null), write: jest.fn() };
    const log = { readAll: jest.fn(async () => []) };
    const triage = { runTriage: jest.fn() };
    const tasks = {
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
      searchOpenTasksMentioning: jest.fn(),
    };
    const project: InboundIngestProjectConfig = {
      projectCode: 'example',
      taskRepository: 'example-org/example-tasks',
      criteriaFilePath: 'criteria.md',
      skipLabelIds: [],
      newTaskLabelNames: ['inbound-message'],
    };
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
    });
    expect(result.kind).toBe('notDue');
    expect(state.write).toHaveBeenCalledTimes(1);
    expect(triage.runTriage).not.toHaveBeenCalled();
  });
  it('returns failed and schedules one-hour retry when triage or strict parsing throws', async () => {
    const stateValue: OpusCheckState = {
      startedAtIso: '2026-12-13T00:00:00.000Z',
      checksCompleted: 0,
      lastCheckedAtIso: null,
      nextDueAtIso: '2026-12-13T01:00:00.000Z',
      stable: false,
      lastFailureAtIso: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    };
    const state = { read: jest.fn(async () => stateValue), write: jest.fn() };
    const log = { readAll: jest.fn(async () => []) };
    const triage = {
      runTriage: jest.fn(async () => {
        throw new Error('opus unavailable');
      }),
    };
    const tasks = {
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
      searchOpenTasksMentioning: jest.fn(),
    };
    const project: InboundIngestProjectConfig = {
      projectCode: 'example',
      taskRepository: 'example-org/example-tasks',
      criteriaFilePath: 'criteria.md',
      skipLabelIds: [],
      newTaskLabelNames: [],
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: log,
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T01:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
    });
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'failed',
        reason: 'opus unavailable',
        nextDueAtIso: '2026-12-13T02:00:00.000Z',
        dryRun: false,
      }),
    );
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        checksCompleted: 0,
        lastFailureAtIso: '2026-12-13T01:00:00.000Z',
      }),
    );
  });

  it('sends one prompt-sized batch and leaves overflow for the next check', async () => {
    const stateValue: OpusCheckState = {
      startedAtIso: '2026-12-13T00:00:00.000Z',
      checksCompleted: 0,
      lastCheckedAtIso: null,
      nextDueAtIso: '2026-12-13T01:00:00.000Z',
      stable: false,
      lastFailureAtIso: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    };
    const records: InboundTriageRecord[] = Array.from(
      { length: 40 },
      (_, index): InboundTriageRecord => ({
        recordedAtIso: `2026-12-13T01:${String(index + 1).padStart(2, '0')}:00.000Z`,
        category: 'action',
        issueUrl: null,
        message: {
          messageId: `message-${index}`,
          channel: 'slack',
          conversationId: `conversation-${index}`,
          senderAddress: `slack:U${index}`,
          sentAtIso: '2026-12-13T00:00:00.000Z',
          subject: 'subject',
          body: 'x'.repeat(3900),
          labelIds: [],
          isSentByMailbox: false,
        },
      }),
    );
    const state = { read: jest.fn(async () => stateValue), write: jest.fn() };
    const log = { readAll: jest.fn(async () => records) };
    const triage = {
      runTriage: jest.fn(async (_input: { model: string; prompt: string }) => ({
        rawText: '[]',
        inputTokens: 10,
        outputTokens: 5,
      })),
    };
    const tasks = {
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
      searchOpenTasksMentioning: jest.fn(),
    };
    const project: InboundIngestProjectConfig = {
      projectCode: 'example',
      taskRepository: 'example-org/example-tasks',
      criteriaFilePath: 'criteria.md',
      skipLabelIds: [],
      newTaskLabelNames: [],
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: log,
      triageRepository: triage,
      taskRepository: tasks,
    }).execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
    });
    expect(triage.runTriage).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe('checked');
    if (result.kind !== 'checked') return;
    expect(result).toEqual(
      expect.objectContaining({ leftoverRecordCount: expect.any(Number) }),
    );
    const sentMessageIds =
      String(triage.runTriage.mock.calls[0][0].prompt).match(
        /messageId: (message-\d+)/g,
      ) ?? [];
    const lastSentMessageId = sentMessageIds.at(-1)?.replace('messageId: ', '');
    const lastSentRecord = records.find(
      (record) => record.message.messageId === lastSentMessageId,
    );
    expect(lastSentRecord).toBeDefined();
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        lastCheckedAtIso: lastSentRecord?.recordedAtIso,
        nextDueAtIso: '2026-12-13T03:00:00.000Z',
        stable: false,
      }),
    );
  });

  it('reports no leftovers and records the check time when all records fit', async () => {
    const stateValue: OpusCheckState = {
      startedAtIso: '2026-12-13T00:00:00.000Z',
      checksCompleted: 0,
      lastCheckedAtIso: null,
      nextDueAtIso: '2026-12-13T01:00:00.000Z',
      stable: false,
      lastFailureAtIso: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    };
    const record: InboundTriageRecord = {
      recordedAtIso: '2026-12-13T01:30:00.000Z',
      category: 'action',
      issueUrl: null,
      message: {
        messageId: 'message-fit',
        channel: 'slack',
        conversationId: 'conversation-fit',
        senderAddress: 'slack:U-fit',
        sentAtIso: '2026-12-13T01:00:00.000Z',
        subject: 'subject',
        body: 'body',
        labelIds: [],
        isSentByMailbox: false,
      },
    };
    const state = { read: jest.fn(async () => stateValue), write: jest.fn() };
    const triage = {
      runTriage: jest.fn(async (_input: { model: string; prompt: string }) => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    };
    const project: InboundIngestProjectConfig = {
      projectCode: 'example',
      taskRepository: 'example-org/example-tasks',
      criteriaFilePath: 'criteria.md',
      skipLabelIds: [],
      newTaskLabelNames: [],
    };
    const result = await new RunInboundTriageCheckUseCase({
      opusCheckStateRepository: state,
      triageLogRepository: { readAll: jest.fn(async () => [record]) },
      triageRepository: triage,
      taskRepository: {
        commentOnTask: jest.fn(),
        createTask: jest.fn(),
        searchOpenTasksMentioning: jest.fn(),
      },
    }).execute({
      nowIso: '2026-12-13T02:00:00.000Z',
      opusModel: 'opus',
      rulesText: 'rules',
      criteriaText: 'criteria',
      project,
      dryRun: false,
    });
    expect(result.kind).toBe('checked');
    if (result.kind !== 'checked') return;
    expect(result).toEqual(expect.objectContaining({ leftoverRecordCount: 0 }));
    expect(state.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ lastCheckedAtIso: '2026-12-13T02:00:00.000Z' }),
    );
  });
});
