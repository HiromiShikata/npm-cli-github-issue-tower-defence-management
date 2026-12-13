import { RunInboundTriageCheckUseCase } from './RunInboundTriageCheckUseCase';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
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
  });
});
