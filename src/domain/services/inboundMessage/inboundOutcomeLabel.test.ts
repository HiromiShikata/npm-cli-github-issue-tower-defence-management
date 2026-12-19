import { labelNameForOutcome } from './inboundOutcomeLabel';
import type { InboundOutcome } from '../../entities/inboundMessage/InboundOutcome';

describe('labelNameForOutcome', () => {
  const cases = [
    { outcome: 'recorded', expected: 'recorded-label' },
    {
      outcome: 'recordedWithoutDestination',
      expected: 'no-action-label',
    },
    { outcome: 'actionOnExistingTask', expected: 'recorded-label' },
    { outcome: 'taskCreated', expected: 'new-task-label' },
    { outcome: 'ignored', expected: 'no-action-label' },
    {
      outcome: 'consumedByAgent',
      expected: 'no-action-label',
    },
    {
      outcome: 'dmarcAggregateAllPass',
      expected: 'no-action-label',
    },
    {
      outcome: 'calendarNotificationExcluded',
      expected: 'no-action-label',
    },
    { outcome: 'skipped', expected: 'no-action-label' },
    { outcome: 'unjudged', expected: null },
    { outcome: 'failed', expected: null },
  ] satisfies { outcome: InboundOutcome; expected: string | null }[];
  it.each(cases)('$outcome maps to $expected', ({ outcome, expected }) => {
    expect(
      labelNameForOutcome(outcome, {
        recorded: 'recorded-label',
        newTask: 'new-task-label',
        noAction: 'no-action-label',
      }),
    ).toBe(expected);
  });
});
