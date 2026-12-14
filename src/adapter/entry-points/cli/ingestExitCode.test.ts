import { ingestExitCodeOf } from './ingestInboundMessages';

describe('ingestExitCodeOf', () => {
  it.each([
    ['no outcomes', [], 0],
    ['task created', [{ outcome: 'taskCreated' }], 0],
    [
      'rate limited with task created',
      [{ outcome: 'rateLimited' }, { outcome: 'taskCreated' }],
      3,
    ],
    [
      'rate limited with failure',
      [{ outcome: 'rateLimited' }, { outcome: 'failed' }],
      1,
    ],
    ['failure', [{ outcome: 'failed' }], 1],
  ])('%s maps outcomes to exit code %i', (_name, outcomes, expected) => {
    expect(ingestExitCodeOf(outcomes)).toBe(expected);
  });
});
