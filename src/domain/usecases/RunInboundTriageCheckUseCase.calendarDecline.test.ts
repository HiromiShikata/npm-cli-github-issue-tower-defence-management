import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
import { buildInboundOpusCheckPrompt } from '../services/inboundMessage/inboundOpusCheck';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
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

const state = (consumedRecordCount = 0): OpusCheckState => ({
  startedAtIso: '2026-12-13T00:00:00.000Z',
  checksCompleted: 0,
  lastCheckedAtIso: null,
  nextDueAtIso: '2026-12-13T01:00:00.000Z',
  stable: false,
  lastFailureAtIso: null,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  consumedRecordCount,
  checkFingerprint: 'fictional-fingerprint',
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

const run = async (
  records: InboundTriageRecord[],
  options: { consumedRecordCount?: number; opusResult?: string } = {},
) => {
  const writes: OpusCheckState[] = [];
  const runTriage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: options.opusResult ?? '[]',
    inputTokens: 1,
    outputTokens: 1,
  }));
  const useCase = new RunInboundTriageCheckUseCase({
    opusCheckStateRepository: {
      read: jest.fn(async () => state(options.consumedRecordCount ?? 0)),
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

const promptOf = (runTriage: jest.Mock): string =>
  runTriage.mock.calls[0]?.[0].prompt;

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
});
