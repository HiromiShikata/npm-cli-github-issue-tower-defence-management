import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
import { buildInboundOpusCheckPrompt } from '../services/inboundMessage/inboundOpusCheck';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { RunInboundTriageCheckUseCase } from './RunInboundTriageCheckUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'fictional-project',
  taskRepository: 'fictional-owner/fictional-tasks',
  projectUrl: 'https://github.com/users/fictional-owner/projects/7',
  criteriaFilePath: 'fictional-criteria.md',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
};

const RULES_TEXT = 'fictional automation rules';
const CRITERIA_TEXT = 'fictional judgment criteria';
const NOW_ISO = '2026-12-13T01:00:00.000Z';

const state = (
  consumedRecordCount = 0,
  consecutiveFailedChecks?: number,
  checksCompleted = 0,
): OpusCheckState => ({
  startedAtIso: '2026-12-13T00:00:00.000Z',
  checksCompleted,
  lastCheckedAtIso: null,
  nextDueAtIso: '2026-12-13T01:00:00.000Z',
  stable: false,
  lastFailureAtIso: null,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  consumedRecordCount,
  checkFingerprint: 'fictional-fingerprint',
  ...(consecutiveFailedChecks === undefined ? {} : { consecutiveFailedChecks }),
});

const record = (
  messageId: string,
  origin?: 'calendarDecline',
): InboundTriageRecord => ({
  recordedAtIso: '2026-12-13T00:30:00.000Z',
  category: 'action',
  issueUrl: null,
  message: {
    messageId,
    channel: 'slack',
    conversationId: `fictional-conversation-${messageId}`,
    senderAddress: `slack:fictional-sender-${messageId}`,
    sentAtIso: '2026-12-13T00:29:00.000Z',
    subject: `fictional subject ${messageId}`,
    body: `fictional body ${messageId}`,
    labelIds: [],
    isSentByMailbox: false,
    senderDisplayName: null,
    ...(origin === undefined ? {} : { origin }),
  },
});

type RunTriageReply = Awaited<ReturnType<InboundTriageRepository['runTriage']>>;

const run = async (
  records: InboundTriageRecord[],
  options: {
    consumedRecordCount?: number;
    consecutiveFailedChecks?: number;
    checksCompleted?: number;
    opusResult?: string;
    runTriageReply?: (callIndex: number) => Promise<RunTriageReply>;
    issueCreatedFromInboundMessage?: InboundTaskRepository['issueCreatedFromInboundMessage'];
  } = {},
) => {
  const writes: OpusCheckState[] = [];
  let callIndex = 0;
  const runTriage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => {
    const index = callIndex;
    callIndex += 1;
    if (options.runTriageReply !== undefined)
      return options.runTriageReply(index);
    return {
      rawText: options.opusResult ?? '[]',
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const useCase = new RunInboundTriageCheckUseCase({
    opusCheckStateRepository: {
      read: jest.fn(async () =>
        state(
          options.consumedRecordCount ?? 0,
          options.consecutiveFailedChecks,
          options.checksCompleted,
        ),
      ),
      write: jest.fn(async (next: OpusCheckState) => {
        writes.push(next);
      }),
    },
    triageLogRepository: {
      readAll: jest.fn(async () => records),
    },
    triageRepository: { runTriage },
    taskRepository: {
      findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
      issueCreatedFromInboundMessage: options.issueCreatedFromInboundMessage,
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
      searchOpenTasksMentioning: jest.fn(),
      searchOpenTasksRecordingConversation: jest.fn(),
    },
  });
  const result = await useCase.execute({
    nowIso: NOW_ISO,
    opusModel: 'fictional-opus-model',
    rulesText: RULES_TEXT,
    criteriaText: CRITERIA_TEXT,
    project,
    dryRun: false,
    checkFingerprint: 'fictional-fingerprint',
  });
  return { result, runTriage, writes };
};

type RunTriageRequest = Parameters<InboundTriageRepository['runTriage']>[0];

const promptOf = (
  runTriage: jest.Mock<Promise<RunTriageReply>, [RunTriageRequest]>,
): string => {
  const firstCall = runTriage.mock.calls[0];
  if (firstCall === undefined) throw new Error('runTriage was not called');
  return firstCall[0].prompt;
};

describe('RunInboundTriageCheckUseCase calendar-decline filtering', () => {
  describe('criterion 1: calendar-decline records are removed from the Opus prompt', () => {
    it('sends only the non-decline records when the window mixes both kinds', async () => {
      const cases: {
        name: string;
        records: InboundTriageRecord[];
        declineIds: string[];
        ordinaryIds: string[];
      }[] = [
        {
          name: 'decline first',
          records: [
            record('fictional-decline-1', 'calendarDecline'),
            record('fictional-ordinary-1'),
          ],
          declineIds: ['fictional-decline-1'],
          ordinaryIds: ['fictional-ordinary-1'],
        },
        {
          name: 'decline last',
          records: [
            record('fictional-ordinary-1'),
            record('fictional-decline-1', 'calendarDecline'),
          ],
          declineIds: ['fictional-decline-1'],
          ordinaryIds: ['fictional-ordinary-1'],
        },
        {
          name: 'two declines around one ordinary record',
          records: [
            record('fictional-decline-1', 'calendarDecline'),
            record('fictional-ordinary-1'),
            record('fictional-decline-2', 'calendarDecline'),
          ],
          declineIds: ['fictional-decline-1', 'fictional-decline-2'],
          ordinaryIds: ['fictional-ordinary-1'],
        },
      ];
      for (const testCase of cases) {
        const { runTriage } = await run(testCase.records);
        expect({
          case: testCase.name,
          calls: runTriage.mock.calls.length,
        }).toEqual({ case: testCase.name, calls: 1 });
        const prompt = promptOf(runTriage);
        for (const declineId of testCase.declineIds)
          expect({
            case: testCase.name,
            declineIdInPrompt: prompt.includes(declineId),
          }).toEqual({ case: testCase.name, declineIdInPrompt: false });
        for (const ordinaryId of testCase.ordinaryIds)
          expect({
            case: testCase.name,
            ordinaryIdInPrompt: prompt.includes(ordinaryId),
          }).toEqual({ case: testCase.name, ordinaryIdInPrompt: true });
      }
    });
  });

  describe('criterion 2: calendar-decline records count as consumed', () => {
    it('advances consumedRecordCount past every record in the window, decline records included', async () => {
      const cases: {
        name: string;
        consumedBefore: number;
        records: InboundTriageRecord[];
        expectedConsumed: number;
      }[] = [
        {
          name: 'decline first, one ordinary',
          consumedBefore: 0,
          records: [
            record('fictional-decline-1', 'calendarDecline'),
            record('fictional-ordinary-1'),
          ],
          expectedConsumed: 2,
        },
        {
          name: 'decline last, one ordinary',
          consumedBefore: 0,
          records: [
            record('fictional-ordinary-1'),
            record('fictional-decline-1', 'calendarDecline'),
          ],
          expectedConsumed: 2,
        },
        {
          name: 'two declines and one ordinary',
          consumedBefore: 0,
          records: [
            record('fictional-decline-1', 'calendarDecline'),
            record('fictional-decline-2', 'calendarDecline'),
            record('fictional-ordinary-1'),
          ],
          expectedConsumed: 3,
        },
        {
          name: 'window starts after one already consumed record',
          consumedBefore: 1,
          records: [
            record('fictional-consumed-0'),
            record('fictional-decline-1', 'calendarDecline'),
            record('fictional-ordinary-1'),
          ],
          expectedConsumed: 3,
        },
      ];
      for (const testCase of cases) {
        const { writes } = await run(testCase.records, {
          consumedRecordCount: testCase.consumedBefore,
        });
        expect({
          case: testCase.name,
          consumedRecordCount: writes.at(-1)?.consumedRecordCount,
        }).toEqual({
          case: testCase.name,
          consumedRecordCount: testCase.expectedConsumed,
        });
      }
    });
  });

  describe('criterion 3: a window of only calendar-decline records completes without Opus', () => {
    it('returns a normal checked result, never calls Opus, and persists the advanced position', async () => {
      const { result, runTriage, writes } = await run([
        record('fictional-decline-a', 'calendarDecline'),
        record('fictional-decline-b', 'calendarDecline'),
      ]);

      expect({ kind: result.kind }).toEqual({ kind: 'checked' });
      expect(runTriage).not.toHaveBeenCalled();
      expect(writes.at(-1)).toEqual(
        expect.objectContaining({
          consumedRecordCount: 2,
          lastFailureAtIso: null,
        }),
      );
    });
  });

  describe('a decline-only window leaves the Opus check schedule unchanged', () => {
    it('advances the position, keeps checksCompleted and stable, and schedules the next check one hour after now', async () => {
      const cases = [
        { name: 'no checks completed yet', checksCompleted: 0 },
        { name: 'five checks already completed', checksCompleted: 5 },
      ];
      const observed = [];
      for (const testCase of cases) {
        const { result, runTriage, writes } = await run(
          [
            record('fictional-decline-a', 'calendarDecline'),
            record('fictional-decline-b', 'calendarDecline'),
          ],
          { checksCompleted: testCase.checksCompleted },
        );
        const last = writes.at(-1);
        observed.push({
          case: testCase.name,
          kind: result.kind,
          opusCalls: runTriage.mock.calls.length,
          consumedRecordCount: last?.consumedRecordCount,
          checksCompleted: last?.checksCompleted,
          stable: last?.stable,
          lastCheckedAtIso: last?.lastCheckedAtIso,
          nextDueAtIso: last?.nextDueAtIso,
        });
      }
      expect(observed).toEqual(
        cases.map((testCase) => ({
          case: testCase.name,
          kind: 'checked',
          opusCalls: 0,
          consumedRecordCount: 2,
          checksCompleted: testCase.checksCompleted,
          stable: false,
          lastCheckedAtIso: NOW_ISO,
          nextDueAtIso: '2026-12-13T02:00:00.000Z',
        })),
      );
    });
  });

  describe('criterion 4: windows without calendar-decline records behave as before', () => {
    it('sends the same prompt and persists the same state as the existing behaviour', async () => {
      const records = [
        record('fictional-ordinary-1'),
        record('fictional-ordinary-2'),
      ];
      const { result, runTriage, writes } = await run(records);

      expect({ kind: result.kind }).toEqual({ kind: 'checked' });
      expect(runTriage).toHaveBeenCalledTimes(1);
      expect(promptOf(runTriage)).toEqual(
        buildInboundOpusCheckPrompt({
          rulesText: RULES_TEXT,
          criteriaText: CRITERIA_TEXT,
          records,
        }),
      );
      expect(writes.at(-1)).toEqual(
        expect.objectContaining({
          consumedRecordCount: 2,
          checksCompleted: 1,
          lastCheckedAtIso: NOW_ISO,
          totalInputTokens: 1,
          totalOutputTokens: 1,
          lastFailureAtIso: null,
        }),
      );
    });
  });

  it('reports a lookup failure for a calendar-decline record', async () => {
    const decline = {
      ...record('fictional-decline-lookup-failure', 'calendarDecline'),
      issueUrl: 'https://github.com/fictional-owner/fictional-tasks/issues/1',
    };
    const { result } = await run([decline], {
      issueCreatedFromInboundMessage: async () => {
        throw new Error('fictional lookup outage');
      },
    });

    expect(result).toEqual(
      expect.objectContaining({
        failedFollowUps: [
          {
            messageId: 'fictional-decline-lookup-failure',
            reason: 'created-by-triage lookup failed: fictional lookup outage',
          },
        ],
      }),
    );
  });

  describe('criterion 2 on failed and cut-short checks: the position stays on the unread records', () => {
    it('keeps consumedRecordCount when the first batch Opus call fails', async () => {
      const { result, writes } = await run(
        [
          record('fictional-decline-1', 'calendarDecline'),
          record('fictional-ordinary-1'),
        ],
        {
          runTriageReply: async () => {
            throw new Error('fictional Opus outage');
          },
        },
      );

      expect({ kind: result.kind }).toEqual({ kind: 'failed' });
      expect(writes.at(-1)?.consumedRecordCount).toEqual(0);
    });

    it('advances past the trailing decline records when the batch is skipped after three unparseable checks', async () => {
      const { result, runTriage, writes } = await run(
        [
          record('fictional-decline-1', 'calendarDecline'),
          record('fictional-ordinary-1'),
          record('fictional-decline-2', 'calendarDecline'),
        ],
        {
          consecutiveFailedChecks: 2,
          runTriageReply: async () => ({
            rawText: 'fictional unparseable text',
            inputTokens: 1,
            outputTokens: 1,
          }),
        },
      );

      expect({ kind: result.kind, calls: runTriage.mock.calls.length }).toEqual(
        {
          kind: 'failed',
          calls: 1,
        },
      );
      expect(writes.at(-1)?.consumedRecordCount).toEqual(3);
    });

    it('resumes at the first unsent record after a batch cut short by a later failure', async () => {
      const longBody = 'fictional body '.repeat(3000);
      const largeRecord = (
        messageId: string,
        origin?: 'calendarDecline',
      ): InboundTriageRecord => {
        const base = record(messageId, origin);
        return { ...base, message: { ...base.message, body: longBody } };
      };
      const records = [
        largeRecord('fictional-ordinary-1'),
        record('fictional-decline-1', 'calendarDecline'),
        largeRecord('fictional-ordinary-2'),
        largeRecord('fictional-ordinary-3'),
      ];

      const first = await run(records, {
        runTriageReply: async (callIndex) => {
          if (callIndex === 0)
            return { rawText: '[]', inputTokens: 1, outputTokens: 1 };
          throw new Error('fictional Opus outage on the second batch');
        },
      });

      expect(first.writes.at(-1)?.consumedRecordCount).toEqual(3);

      const second = await run(records, { consumedRecordCount: 3 });
      const secondPrompt = promptOf(second.runTriage);

      expect(second.runTriage).toHaveBeenCalledTimes(1);
      expect(secondPrompt.includes('fictional-ordinary-3')).toBe(true);
      expect(secondPrompt.includes('fictional-ordinary-1')).toBe(false);
      expect(secondPrompt.includes('fictional-ordinary-2')).toBe(false);
      expect(secondPrompt.includes('fictional-decline-1')).toBe(false);
    });
  });
});
