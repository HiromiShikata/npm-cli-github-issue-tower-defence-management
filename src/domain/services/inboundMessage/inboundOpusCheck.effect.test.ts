import { inboundTriageDecisionHasEffect } from './inboundOpusCheck';

describe('inboundTriageDecisionHasEffect', () => {
  it.each([
    ['action without destination', 'action', null, true],
    [
      'action with destination',
      'action',
      'https://github.com/example-org/example-tasks/issues/1',
      true,
    ],
    ['record without destination', 'record', null, false],
    [
      'record with destination',
      'record',
      'https://github.com/example-org/example-tasks/issues/1',
      true,
    ],
    ['ignore without destination', 'ignore', null, false],
    [
      'ignore with destination',
      'ignore',
      'https://github.com/example-org/example-tasks/issues/1',
      false,
    ],
  ] as const)('%s', (_name, category, issueUrl, expected) => {
    expect(inboundTriageDecisionHasEffect(category, issueUrl)).toBe(expected);
  });
});
