import { inboundServeLogLine } from './inboundServeLogLine';

describe('inboundServeLogLine', () => {
  it('writes one JSON line with processing metadata and no message content', () => {
    const line = inboundServeLogLine({
      source: 'gmail',
      messageId: 'm1',
      receivedAtIso: '2026-12-13T00:00:00Z',
      publishTimeIso: '2026-12-13T00:00:01Z',
      processedAtIso: '2026-12-13T00:00:02Z',
      outcome: 'taskCreated',
      triageInputTokens: 10,
      triageOutputTokens: 4,
      dryRun: true,
    });
    expect(line.endsWith('\n')).toBe(true);
    const parsed: unknown = JSON.parse(line);
    expect(parsed).toEqual({
      source: 'gmail',
      messageId: 'm1',
      receivedAtIso: '2026-12-13T00:00:00Z',
      publishTimeIso: '2026-12-13T00:00:01Z',
      processedAtIso: '2026-12-13T00:00:02Z',
      outcome: 'taskCreated',
      triageInputTokens: 10,
      triageOutputTokens: 4,
      dryRun: true,
    });
    expect(line).not.toMatch(/body|subject|sender/);
  });

  it.each([
    {
      name: 'keeps a plain reason',
      reason: 'triage returned no judgement for this message',
      expected: 'triage returned no judgement for this message',
    },
    {
      name: 'redacts bearer and assignment secrets',
      reason: 'Bearer abc123 and token=xyz789',
      expected: 'Bearer <redacted> and token=<redacted>',
    },
  ])('$name', ({ reason, expected }) => {
    const parsed = JSON.parse(
      inboundServeLogLine({
        source: 'gmail',
        messageId: 'm1',
        receivedAtIso: '2026-12-13T00:00:00Z',
        publishTimeIso: '2026-12-13T00:00:01Z',
        processedAtIso: '2026-12-13T00:00:02Z',
        outcome: 'unjudged',
        triageInputTokens: 0,
        triageOutputTokens: 0,
        dryRun: false,
        reason,
      }),
    ) as { reason: string };
    expect(parsed.reason).toBe(expected);
  });
});
