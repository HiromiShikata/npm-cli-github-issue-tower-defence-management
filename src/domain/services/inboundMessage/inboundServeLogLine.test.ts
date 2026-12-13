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
});
