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
    const leftoverRecordCountMatcher: unknown = expect.any(Number);
    expect(result).toEqual(
      expect.objectContaining({
        leftoverRecordCount: leftoverRecordCountMatcher,
      }),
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
      expect.objectContaining({
        checksCompleted: 1,
        lastCheckedAtIso: '2026-12-13T02:00:00.000Z',
      }),
    );
  });

  describe('keeps records sharing a recordedAt timestamp together', () => {
    const project: InboundIngestProjectConfig = {
      projectCode: 'example',
      taskRepository: 'example-org/example-tasks',
      criteriaFilePath: 'criteria.md',
      skipLabelIds: [],
      newTaskLabelNames: [],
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
      },
    });
    const initialState = (): OpusCheckState => ({
      startedAtIso: '2026-12-13T00:00:00.000Z',
      checksCompleted: 0,
      lastCheckedAtIso: null,
      nextDueAtIso: '2026-12-13T01:00:00.000Z',
      stable: false,
      lastFailureAtIso: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    });

    it('sends only complete timestamp groups when the prompt boundary splits a group', async () => {
      const t1Records = ['t1-message-1', 't1-message-2', 't1-message-3'].map(
        (messageId) => makeRecord(messageId, '2026-12-13T01:00:00.000Z'),
      );
      const t2Records = ['t2-message-1', 't2-message-2', 't2-message-3'].map(
        (messageId) => makeRecord(messageId, '2026-12-13T01:30:00.000Z'),
      );
      const state = {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      };
      const triage = {
        runTriage: jest.fn(
          async (_input: { model: string; prompt: string }) => ({
            rawText: '[]',
            inputTokens: 10,
            outputTokens: 5,
          }),
        ),
      };
      const result = await new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: state,
        triageLogRepository: {
          readAll: jest.fn(async () => [...t1Records, ...t2Records]),
        },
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
        criteriaText: 'c'.repeat(119250),
        project,
        dryRun: false,
      });

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'checked',
          recordsChecked: 3,
          leftoverRecordCount: 3,
          nextDueAtIso: '2026-12-13T03:00:00.000Z',
        }),
      );
      expect(triage.runTriage).toHaveBeenCalledTimes(1);
      const prompt = triage.runTriage.mock.calls[0][0].prompt;
      for (const record of t1Records)
        expect(prompt).toContain(`messageId: ${record.message.messageId}`);
      for (const record of t2Records)
        expect(prompt).not.toContain(`messageId: ${record.message.messageId}`);
      expect(state.write).toHaveBeenLastCalledWith(
        expect.objectContaining({
          checksCompleted: 0,
          lastCheckedAtIso: '2026-12-13T01:00:00.000Z',
          nextDueAtIso: '2026-12-13T03:00:00.000Z',
          stable: false,
        }),
      );
    });

    it('keeps the trailing complete timestamp group when the first batch splits the next group', async () => {
      const t1Records = ['g1-message-1', 'g1-message-2'].map((messageId) =>
        makeRecord(messageId, '2026-12-13T01:00:00.000Z'),
      );
      const t2Records = ['g2-message-1', 'g2-message-2'].map((messageId) =>
        makeRecord(messageId, '2026-12-13T01:30:00.000Z'),
      );
      const state = {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      };
      const triage = {
        runTriage: jest.fn(
          async (_input: { model: string; prompt: string }) => ({
            rawText: '[]',
            inputTokens: 10,
            outputTokens: 5,
          }),
        ),
      };
      const result = await new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: state,
        triageLogRepository: {
          readAll: jest.fn(async () => [...t1Records, ...t2Records]),
        },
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
        criteriaText: 'c'.repeat(119250),
        project,
        dryRun: false,
      });

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'checked',
          recordsChecked: 2,
          leftoverRecordCount: 2,
        }),
      );
      expect(triage.runTriage).toHaveBeenCalledTimes(1);
      const prompt = triage.runTriage.mock.calls[0][0].prompt;
      for (const record of t1Records)
        expect(prompt).toContain(`messageId: ${record.message.messageId}`);
      for (const record of t2Records)
        expect(prompt).not.toContain(`messageId: ${record.message.messageId}`);
      expect(state.write).toHaveBeenLastCalledWith(
        expect.objectContaining({
          checksCompleted: 0,
          lastCheckedAtIso: '2026-12-13T01:00:00.000Z',
          nextDueAtIso: '2026-12-13T03:00:00.000Z',
          stable: false,
        }),
      );
    });

    it('sends every complete timestamp group before the leftover group', async () => {
      const t1Records = ['g1-message-1', 'g1-message-2'].map((messageId) =>
        makeRecord(messageId, '2026-12-13T01:00:00.000Z'),
      );
      const t2Records = ['g2-message-1', 'g2-message-2'].map((messageId) =>
        makeRecord(messageId, '2026-12-13T01:30:00.000Z'),
      );
      const t3Record = makeRecord('g3-message-1', '2026-12-13T02:00:00.000Z');
      const state = {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      };
      const triage = {
        runTriage: jest.fn(
          async (_input: { model: string; prompt: string }) => ({
            rawText: '[]',
            inputTokens: 10,
            outputTokens: 5,
          }),
        ),
      };
      const result = await new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: state,
        triageLogRepository: {
          readAll: jest.fn(async () => [...t1Records, ...t2Records, t3Record]),
        },
        triageRepository: triage,
        taskRepository: {
          commentOnTask: jest.fn(),
          createTask: jest.fn(),
          searchOpenTasksMentioning: jest.fn(),
        },
      }).execute({
        nowIso: '2026-12-13T03:00:00.000Z',
        opusModel: 'opus',
        rulesText: 'rules',
        criteriaText: 'c'.repeat(119200),
        project,
        dryRun: false,
      });

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'checked',
          recordsChecked: 4,
          leftoverRecordCount: 1,
        }),
      );
      const prompt = triage.runTriage.mock.calls[0][0].prompt;
      for (const record of [...t1Records, ...t2Records])
        expect(prompt).toContain(`messageId: ${record.message.messageId}`);
      expect(prompt).not.toContain(`messageId: ${t3Record.message.messageId}`);
      expect(state.write).toHaveBeenLastCalledWith(
        expect.objectContaining({
          checksCompleted: 0,
          lastCheckedAtIso: '2026-12-13T01:30:00.000Z',
          nextDueAtIso: '2026-12-13T04:00:00.000Z',
          stable: false,
        }),
      );
    });

    it('fails without sending when one recordedAt group exceeds one prompt', async () => {
      const records = Array.from({ length: 40 }, (_, index) =>
        makeRecord(
          `oversized-group-message-${index}`,
          '2026-12-13T01:00:00.000Z',
          'x'.repeat(3900),
        ),
      );
      const state = {
        read: jest.fn(async () => initialState()),
        write: jest.fn(),
      };
      const triage = { runTriage: jest.fn() };
      const result = await new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: state,
        triageLogRepository: { readAll: jest.fn(async () => records) },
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

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'failed',
          nextDueAtIso: '2026-12-13T03:00:00.000Z',
        }),
      );
      if (result.kind !== 'failed') return;
      expect(result.reason).toContain('recordedAt');
      expect(triage.runTriage).not.toHaveBeenCalled();
      expect(state.write).toHaveBeenLastCalledWith(
        expect.objectContaining({
          checksCompleted: 0,
          lastCheckedAtIso: null,
          nextDueAtIso: '2026-12-13T03:00:00.000Z',
          stable: false,
        }),
      );
    });

    it('sends the leftover timestamp group on the next due check', async () => {
      const t1Records = [
        'boundary-t1-message-1',
        'boundary-t1-message-2',
        'boundary-t1-message-3',
      ].map((messageId) => makeRecord(messageId, '2026-12-13T01:00:00.000Z'));
      const t2Records = [
        'boundary-t2-message-1',
        'boundary-t2-message-2',
        'boundary-t2-message-3',
      ].map((messageId) => makeRecord(messageId, '2026-12-13T01:30:00.000Z'));
      let currentState = initialState();
      const state = {
        read: jest.fn(async () => currentState),
        write: jest.fn(async (next: OpusCheckState) => {
          currentState = next;
        }),
      };
      const triage = {
        runTriage: jest.fn(
          async (_input: { model: string; prompt: string }) => ({
            rawText: '[]',
            inputTokens: 10,
            outputTokens: 5,
          }),
        ),
      };
      const useCase = new RunInboundTriageCheckUseCase({
        opusCheckStateRepository: state,
        triageLogRepository: {
          readAll: jest.fn(async () => [...t1Records, ...t2Records]),
        },
        triageRepository: triage,
        taskRepository: {
          commentOnTask: jest.fn(),
          createTask: jest.fn(),
          searchOpenTasksMentioning: jest.fn(),
        },
      });
      await useCase.execute({
        nowIso: '2026-12-13T02:00:00.000Z',
        opusModel: 'opus',
        rulesText: 'rules',
        criteriaText: 'c'.repeat(119250),
        project,
        dryRun: false,
      });
      const result = await useCase.execute({
        nowIso: '2026-12-13T03:00:00.000Z',
        opusModel: 'opus',
        rulesText: 'rules',
        criteriaText: 'c'.repeat(119250),
        project,
        dryRun: false,
      });

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'checked',
          recordsChecked: 3,
          leftoverRecordCount: 0,
        }),
      );
      expect(triage.runTriage).toHaveBeenCalledTimes(2);
      const secondPrompt = triage.runTriage.mock.calls[1][0].prompt;
      for (const record of t2Records)
        expect(secondPrompt).toContain(
          `messageId: ${record.message.messageId}`,
        );
      for (const record of t1Records)
        expect(secondPrompt).not.toContain(
          `messageId: ${record.message.messageId}`,
        );
    });
  });
});
