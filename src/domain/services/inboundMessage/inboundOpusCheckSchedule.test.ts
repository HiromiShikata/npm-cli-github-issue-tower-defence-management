import {
  initialOpusCheckState,
  isOpusCheckDue,
  opusCheckStateForFingerprint,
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

  it('keeps the count and schedules hourly when zero records were consumed', () => {
    const state = opusCheckStateAfter({
      state: {
        ...initialOpusCheckState('2026-12-13T00:00:00.000Z'),
        checksCompleted: 4,
      },
      checkedAtIso: '2026-12-13T05:00:00.000Z',
      outcome: { kind: 'zeroErrors' },
      usage: { inputTokens: 2, outputTokens: 3 },
      sentRecordCount: 0,
    });
    expect(state).toMatchObject({
      checksCompleted: 4,
      stable: false,
      lastCheckedAtIso: '2026-12-13T05:00:00.000Z',
      nextDueAtIso: '2026-12-13T06:00:00.000Z',
      consecutiveFailedChecks: 0,
      totalInputTokens: 2,
      totalOutputTokens: 3,
    });
  });

  it('does not become stable on the 13th check when zero records were consumed', () => {
    const state = opusCheckStateAfter({
      state: {
        ...initialOpusCheckState('2026-12-13T00:00:00.000Z'),
        checksCompleted: 12,
      },
      checkedAtIso: '2026-12-13T13:00:00.000Z',
      outcome: { kind: 'zeroErrors' },
      usage: { inputTokens: 2, outputTokens: 3 },
      sentRecordCount: 0,
    });
    expect(state).toMatchObject({
      checksCompleted: 12,
      stable: false,
      nextDueAtIso: '2026-12-13T14:00:00.000Z',
    });
  });

  it('increments the count when a zero-error check consumes a record', () => {
    const state = opusCheckStateAfter({
      state: initialOpusCheckState('2026-12-13T00:00:00.000Z'),
      checkedAtIso: '2026-12-13T01:00:00.000Z',
      outcome: { kind: 'zeroErrors' },
      usage: { inputTokens: 0, outputTokens: 0 },
      sentRecordCount: 1,
    });
    expect(state.checksCompleted).toBe(1);
  });

  it.each([
    { kind: 'errors' as const, errorCount: 1 },
    { kind: 'failed' as const, reason: 'parser' },
  ])(
    'keeps the fingerprint when a $kind outcome resets the count',
    (outcome) => {
      const state = opusCheckStateAfter({
        state: {
          ...initialOpusCheckState('2026-12-13T00:00:00.000Z'),
          checkFingerprint: 'current',
        },
        checkedAtIso: '2026-12-13T01:00:00.000Z',
        outcome,
        usage: { inputTokens: 0, outputTokens: 0 },
        sentRecordCount: 1,
      });
      expect(state).toMatchObject({
        checksCompleted: 0,
        checkFingerprint: 'current',
      });
    },
  );

  it.each([
    {
      name: 'matching fingerprint',
      fingerprint: 'same',
      state: {
        ...initialOpusCheckState('2026-12-13T00:00:00.000Z'),
        checkFingerprint: 'same',
      },
      reset: false,
    },
    {
      name: 'different fingerprint',
      fingerprint: 'new',
      state: {
        ...initialOpusCheckState('2026-12-13T00:00:00.000Z'),
        checksCompleted: 4,
        stable: true,
        checkFingerprint: 'old',
      },
      reset: true,
    },
    {
      name: 'legacy state',
      fingerprint: 'new',
      state: initialOpusCheckState('2026-12-13T00:00:00.000Z'),
      reset: true,
    },
  ])('$name fingerprint handling', ({ fingerprint, state, reset }) => {
    const result = opusCheckStateForFingerprint({
      state,
      checkFingerprint: fingerprint,
      nowIso: '2026-12-13T05:00:00.000Z',
    });
    expect(result.reset).toBe(reset);
    if (reset) {
      expect(result.state).toMatchObject({
        checksCompleted: 0,
        stable: false,
        nextDueAtIso: '2026-12-13T06:00:00.000Z',
        checkFingerprint: fingerprint,
      });
    } else {
      expect(result.state).toBe(state);
    }
  });
});
