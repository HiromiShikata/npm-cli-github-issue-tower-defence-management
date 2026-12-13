import {
  isSourceStalled,
  shouldOpenStallIssue,
  stallIssueBody,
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

  it('uses one title and lists each stalled source with its error', () => {
    expect(stallIssueTitle()).toBe('inbound-message ingest stalled');
    expect(
      stallIssueBody([
        { source: 'gmail', lastError: 'boom' },
        { source: 'chat', lastError: null },
      ]),
    ).toBe(
      'Inbound message processing has not completed successfully.\n- gmail: boom\n- chat: no error recorded',
    );
  });
});
