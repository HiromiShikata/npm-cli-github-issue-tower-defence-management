import { labelNameForOutcome } from './inboundOutcomeLabel';

describe('labelNameForOutcome', () => {
  it.each([
    { outcome: 'recorded', expected: 'recorded-label' }, { outcome: 'recordedWithoutTriage', expected: 'recorded-label' }, { outcome: 'actionOnExistingTask', expected: 'recorded-label' }, { outcome: 'taskCreated', expected: 'new-task-label' }, { outcome: 'ignored', expected: 'no-action-label' }, { outcome: 'skipped', expected: 'no-action-label' }, { outcome: 'unjudged', expected: null }, { outcome: 'failed', expected: null },
  ])('$outcome maps to $expected', ({ outcome, expected }) => {
    expect(labelNameForOutcome(outcome as never, { recorded: 'recorded-label', newTask: 'new-task-label', noAction: 'no-action-label' })).toBe(expected);
  });
});
