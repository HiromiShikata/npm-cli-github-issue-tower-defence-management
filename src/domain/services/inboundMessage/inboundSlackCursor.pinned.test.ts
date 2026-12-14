import { slackCursorsAfter } from './inboundSlackCursor';
import {
  slackInboundMessageOf,
  type SlackPolledEntry,
} from './inboundSlackMessage';

const CHANNEL = 'C_TEST_1';

type Step = { ts: string; kind: 'processed' | 'failed' | 'system' };

const entryOf = (step: Step): SlackPolledEntry => ({
  channelId: CHANNEL,
  ts: step.ts,
  message:
    step.kind === 'system'
      ? null
      : slackInboundMessageOf({
          channelId: CHANNEL,
          raw: { ts: step.ts, user: 'U_USER_TEST', text: `TEXT ${step.ts}` },
          botUserId: 'U_BOT_TEST',
        }),
});

describe('slackCursorsAfter (pinned current cursor advance rules)', () => {
  it('advances the cursor only past consecutive processed entries, respects an existing cursor, and uses the initial baseline only when no cursor exists (table-driven)', () => {
    const rows: {
      name: string;
      previous: Record<string, string>;
      initial?: Record<string, string>;
      steps: Step[];
      expected: string;
    }[] = [
      {
        name: 'advances over consecutive processed entries',
        previous: { [CHANNEL]: '100' },
        steps: [
          { ts: '101', kind: 'processed' },
          { ts: '102', kind: 'processed' },
          { ts: '103', kind: 'processed' },
        ],
        expected: '103',
      },
      {
        name: 'stops at the first failed entry',
        previous: { [CHANNEL]: '100' },
        steps: [
          { ts: '101', kind: 'processed' },
          { ts: '102', kind: 'failed' },
          { ts: '103', kind: 'processed' },
        ],
        expected: '101',
      },
      {
        name: 'keeps the cursor when the first entry failed',
        previous: { [CHANNEL]: '100' },
        steps: [{ ts: '101', kind: 'failed' }],
        expected: '100',
      },
      {
        name: 'entries without a message (system or bot) count as processed',
        previous: { [CHANNEL]: '100' },
        steps: [{ ts: '101', kind: 'system' }],
        expected: '101',
      },
      {
        name: 'ignores entries at or before the existing cursor',
        previous: { [CHANNEL]: '100' },
        steps: [{ ts: '100', kind: 'processed' }],
        expected: '100',
      },
      {
        name: 'an existing cursor wins over the initial baseline',
        previous: { [CHANNEL]: '200' },
        initial: { [CHANNEL]: '500' },
        steps: [
          { ts: '150', kind: 'processed' },
          { ts: '201', kind: 'processed' },
        ],
        expected: '201',
      },
      {
        name: 'the initial baseline is used when no cursor exists',
        previous: {},
        initial: { [CHANNEL]: '500' },
        steps: [{ ts: '501', kind: 'processed' }],
        expected: '501',
      },
    ];
    for (const row of rows) {
      const failedMessageIds = new Set(
        row.steps
          .filter((step) => step.kind === 'failed')
          .map((step) => `${CHANNEL}/${step.ts}`),
      );
      const result = slackCursorsAfter({
        previous: row.previous,
        initial: row.initial,
        entries: row.steps.map(entryOf),
        isFullyProcessed: (message) => !failedMessageIds.has(message.messageId),
      });
      expect({ name: row.name, cursor: result[CHANNEL] }).toEqual({
        name: row.name,
        cursor: row.expected,
      });
    }
  });
});
