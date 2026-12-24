import { inboundStageTimingLine } from './inboundStageTimingLine';
import type { InboundStageTimingInput } from './inboundStageTimingLine';

describe('inboundStageTimingLine', () => {
  it.each([
    {
      name: 'Gmail with every timestamp',
      input: {
        source: 'gmail',
        messageId: 'msg-1',
        publishTimeIso: '2026-12-24T02:59:00Z',
        receivedAtIso: '2026-12-24T03:00:01Z',
        historyFetchedAtIso: '2026-12-24T03:00:02Z',
        triageStartedAtIso: '2026-12-24T03:00:03Z',
        triageEndedAtIso: '2026-12-24T03:00:04Z',
        githubWrittenAtIso: '2026-12-24T03:00:05Z',
        outcome: 'taskCreated',
        dryRun: false,
      },
    },
    {
      name: 'chat without Gmail history timestamp',
      input: {
        source: 'chat',
        messageId: 'msg-2',
        publishTimeIso: '2026-12-24T02:59:00Z',
        receivedAtIso: '2026-12-24T03:00:01Z',
        historyFetchedAtIso: null,
        triageStartedAtIso: '2026-12-24T03:00:02Z',
        triageEndedAtIso: '2026-12-24T03:00:03Z',
        githubWrittenAtIso: null,
        outcome: 'ignored',
        dryRun: false,
      },
    },
    {
      name: 'message without triage or GitHub write',
      input: {
        source: 'gmail',
        messageId: 'msg-3',
        publishTimeIso: '2026-12-24T02:59:00Z',
        receivedAtIso: '2026-12-24T03:00:01Z',
        historyFetchedAtIso: '2026-12-24T03:00:02Z',
        triageStartedAtIso: null,
        triageEndedAtIso: null,
        githubWrittenAtIso: null,
        outcome: 'skipped',
        dryRun: false,
      },
    },
    {
      name: 'dry run',
      input: {
        source: 'chat',
        messageId: 'msg-4',
        publishTimeIso: '2026-12-24T02:59:00Z',
        receivedAtIso: '2026-12-24T03:00:01Z',
        historyFetchedAtIso: null,
        triageStartedAtIso: '2026-12-24T03:00:02Z',
        triageEndedAtIso: '2026-12-24T03:00:03Z',
        githubWrittenAtIso: null,
        outcome: 'taskCreated',
        dryRun: true,
      },
    },
    {
      name: 'empty publish time',
      input: {
        source: 'gmail',
        messageId: 'msg-5',
        publishTimeIso: '',
        receivedAtIso: '2026-12-24T03:00:01Z',
        historyFetchedAtIso: null,
        triageStartedAtIso: null,
        triageEndedAtIso: null,
        githubWrittenAtIso: null,
        outcome: 'failed',
        dryRun: false,
      },
    },
  ] satisfies Array<{ name: string; input: InboundStageTimingInput }>)(
    'serializes $name',
    ({ input }) => {
      expect(inboundStageTimingLine(input)).toBe(`${JSON.stringify(input)}\n`);
    },
  );
});
