import {
  initialOpusCheckState,
  isOpusCheckDue,
  opusCheckStateAfter,
} from './inboundOpusCheckSchedule';

describe('inbound Opus check schedule', () => {
  it('uses the approved offsets and becomes stable after thirteen zero-error checks', () => {
    let state = initialOpusCheckState('2026-12-13T00:00:00.000Z');
    expect(state.nextDueAtIso).toBe('2026-12-13T01:00:00.000Z');
    const offsets = [1, 2, 3, 4, 5, 7, 11, 19, 35, 67, 131, 259, 427];
    for (const offset of offsets) {
      const checkedAt = new Date(
        Date.parse('2026-12-13T00:00:00.000Z') + offset * 3600000,
      ).toISOString();
      expect(isOpusCheckDue(state, checkedAt)).toBe(true);
      state = opusCheckStateAfter({
        state,
        checkedAtIso: checkedAt,
        outcome: { kind: 'zeroErrors' },
        usage: { inputTokens: 2, outputTokens: 3 },
        sentRecordCount: 1,
      });
    }
    expect(state.stable).toBe(true);
    expect(state.nextDueAtIso).toBeNull();
    expect(isOpusCheckDue(state, '2030-01-01T00:00:00.000Z')).toBe(false);
    expect(state.totalInputTokens).toBe(26);
    expect(state.totalOutputTokens).toBe(39);
    expect(state.consumedRecordCount).toBe(13);
  });

  it('resets after errors and only records failure time for failed checks', () => {
    let state = initialOpusCheckState('2026-12-13T00:00:00.000Z');
    state = opusCheckStateAfter({
      state,
      checkedAtIso: '2026-12-13T01:00:00.000Z',
      outcome: { kind: 'zeroErrors' },
      usage: { inputTokens: 1, outputTokens: 1 },
      sentRecordCount: 2,
    });
    state = opusCheckStateAfter({
      state,
      checkedAtIso: '2026-12-13T02:00:00.000Z',
      outcome: { kind: 'zeroErrors' },
      usage: { inputTokens: 1, outputTokens: 1 },
      sentRecordCount: 3,
    });
    const failed = opusCheckStateAfter({
      state,
      checkedAtIso: '2026-12-13T03:00:00.000Z',
      outcome: { kind: 'failed', reason: 'parser' },
      usage: { inputTokens: 4, outputTokens: 5 },
      sentRecordCount: 7,
    });
    expect(failed.checksCompleted).toBe(0);
    expect(failed.lastCheckedAtIso).toBe('2026-12-13T02:00:00.000Z');
    expect(failed.lastFailureAtIso).toBe('2026-12-13T03:00:00.000Z');
    expect(failed.nextDueAtIso).toBe('2026-12-13T04:00:00.000Z');
    expect(failed.totalInputTokens).toBe(6);
    expect(failed.totalOutputTokens).toBe(7);
    expect(failed.consumedRecordCount).toBe(5);
    const reset = opusCheckStateAfter({
      state: failed,
      checkedAtIso: '2026-12-13T03:00:00.000Z',
      outcome: { kind: 'errors', errorCount: 1 },
      usage: { inputTokens: 1, outputTokens: 1 },
      sentRecordCount: 4,
    });
    expect(reset.checksCompleted).toBe(0);
    expect(reset.nextDueAtIso).toBe('2026-12-13T04:00:00.000Z');
    expect(reset.consumedRecordCount).toBe(9);
  });
});
