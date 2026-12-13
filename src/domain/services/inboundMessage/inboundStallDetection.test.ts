import {
  isSourceStalled,
  shouldOpenStallIssue,
  stallIssueTitle,
} from './inboundStallDetection';

describe('isSourceStalled', () => {
  it.each([
    {
      name: 'below threshold',
      lastSuccessAtIso: '2026-12-13T00:00:00Z',
      nowIso: '2026-12-13T00:14:59Z',
      thresholdMinutes: 15,
      expected: false,
    },
    {
      name: 'at threshold',
      lastSuccessAtIso: '2026-12-13T00:00:00Z',
      nowIso: '2026-12-13T00:15:00Z',
      thresholdMinutes: 15,
      expected: false,
    },
    {
      name: 'over threshold',
      lastSuccessAtIso: '2026-12-13T00:00:00Z',
      nowIso: '2026-12-13T00:15:01Z',
      thresholdMinutes: 15,
      expected: true,
    },
    {
      name: 'null start fallback below threshold',
      lastSuccessAtIso: null,
      nowIso: '2026-12-13T00:14:59Z',
      thresholdMinutes: 15,
      expected: false,
    },
    {
      name: 'null start fallback over threshold',
      lastSuccessAtIso: null,
      nowIso: '2026-12-13T00:15:01Z',
      thresholdMinutes: 15,
      expected: true,
    },
  ])('$name', ({ lastSuccessAtIso, nowIso, thresholdMinutes, expected }) => {
    expect(
      isSourceStalled({ lastSuccessAtIso, nowIso, thresholdMinutes }),
    ).toBe(expected);
  });
});

describe('stall issue decisions', () => {
  it.each([
    { stalled: false, openStallIssueUrl: null, expected: false },
    {
      stalled: true,
      openStallIssueUrl: 'https://github.com/example/repo/issues/1',
      expected: false,
    },
    { stalled: true, openStallIssueUrl: null, expected: true },
  ])(
    'returns $expected for stalled=$stalled and open=$openStallIssueUrl',
    ({ stalled, openStallIssueUrl, expected }) => {
      expect(shouldOpenStallIssue({ stalled, openStallIssueUrl })).toBe(
        expected,
      );
    },
  );

  it.each(['gmail', 'chat'] as const)('names the stalled source', (source) => {
    expect(stallIssueTitle(source)).toBe(
      `inbound-message ingest stalled: ${source}`,
    );
  });
});
