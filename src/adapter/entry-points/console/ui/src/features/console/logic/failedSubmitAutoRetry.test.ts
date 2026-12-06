import {
  FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
  type FailedSubmitAutoRetryState,
  failedSubmitAutoRetryDelayMs,
  isDefinitiveRefusalStatus,
  nextAutoRetryAt,
  recordAutoRetryAttempt,
  resetAutoRetryAttempts,
  selectAutoRetryableSubmits,
} from './failedSubmitAutoRetry';

describe('isDefinitiveRefusalStatus', () => {
  it.each<[number | null, boolean]>([
    [null, false],
    [200, false],
    [500, false],
    [502, false],
    [400, true],
    [401, true],
    [404, true],
    [422, true],
    [408, false],
    [425, false],
    [429, false],
  ])('status %s gives %s', (status, expected) => {
    expect(isDefinitiveRefusalStatus(status)).toBe(expected);
  });
});

describe('selectAutoRetryableSubmits', () => {
  const failed = (id: string, definitiveRefusal?: boolean) => ({
    id,
    failedReason: 'x',
    ...(definitiveRefusal === undefined ? {} : { definitiveRefusal }),
  });

  it('selects a failed entry with no classification field, as persisted by the previous version', () => {
    expect(
      selectAutoRetryableSubmits(
        [failed('legacy')],
        new Map(),
        1000,
        'page_load',
      ),
    ).toEqual([failed('legacy')]);
  });

  it('never selects an entry that is not failed or that the server definitively refused', () => {
    expect(
      selectAutoRetryableSubmits(
        [{ id: 'pending' }, failed('refused', true)],
        new Map(),
        1000,
        'online',
      ),
    ).toEqual([]);
  });

  it('skips an entry before its backoff elapses for the backoff trigger and selects it for restored-connection triggers', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    recordAutoRetryAttempt(state, 'a', 1000);
    const entries = [failed('a')];
    expect(selectAutoRetryableSubmits(entries, state, 1001, 'backoff')).toEqual(
      [],
    );
    expect(selectAutoRetryableSubmits(entries, state, 1001, 'visible')).toEqual(
      entries,
    );
    expect(
      selectAutoRetryableSubmits(entries, state, 31_000, 'backoff'),
    ).toEqual(entries);
  });

  it('keeps selecting an entry however many attempts it already had, once its backoff elapsed', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    for (let n = 0; n < 1000; n += 1) {
      recordAutoRetryAttempt(state, 'a', 0);
    }
    expect(
      selectAutoRetryableSubmits(
        [failed('a')],
        state,
        FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
        'backoff',
      ),
    ).toEqual([failed('a')]);
  });

  it('selects the entry again after the attempts are reset', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    for (let n = 0; n < 20; n += 1) {
      recordAutoRetryAttempt(state, 'a', 0);
    }
    resetAutoRetryAttempts(state);
    expect(
      selectAutoRetryableSubmits([failed('a')], state, 0, 'online'),
    ).toHaveLength(1);
  });
});

describe('failedSubmitAutoRetryDelayMs', () => {
  it.each<[number, number]>([
    [0, 30_000],
    [1, 60_000],
    [2, 120_000],
    [3, 300_000],
    [4, 300_000],
    [10_000, 300_000],
  ])('after %s attempts the delay is %s ms', (attempts, expected) => {
    expect(failedSubmitAutoRetryDelayMs(attempts)).toBe(expected);
  });

  it('rejects a negative or fractional attempt count', () => {
    expect(() => failedSubmitAutoRetryDelayMs(-1)).toThrow(RangeError);
    expect(() => failedSubmitAutoRetryDelayMs(1.5)).toThrow(RangeError);
  });
});

describe('recordAutoRetryAttempt', () => {
  it('schedules the next attempt with the capped backoff and never later than the ceiling', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    const delays: number[] = [];
    for (let n = 0; n < 12; n += 1) {
      recordAutoRetryAttempt(state, 'a', 0);
      delays.push(state.get('a')?.nextAttemptAt ?? -1);
    }
    expect(delays.slice(0, 4)).toEqual([30_000, 60_000, 120_000, 300_000]);
    expect(Math.max(...delays)).toBe(FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS);
  });

  it('counts attempts per entry', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    expect(recordAutoRetryAttempt(state, 'a', 0)).toBe(1);
    expect(recordAutoRetryAttempt(state, 'a', 0)).toBe(2);
    expect(recordAutoRetryAttempt(state, 'b', 0)).toBe(1);
  });
});

describe('nextAutoRetryAt', () => {
  it('is null when nothing can be retried', () => {
    expect(
      nextAutoRetryAt(
        [{ id: 'a', failedReason: 'x', definitiveRefusal: true }, { id: 'b' }],
        new Map(),
        0,
      ),
    ).toBeNull();
  });

  it('schedules a never-retried failed entry after the first backoff and the earliest recorded entry otherwise', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    expect(nextAutoRetryAt([{ id: 'a', failedReason: 'x' }], state, 5000)).toBe(
      35_000,
    );
    recordAutoRetryAttempt(state, 'a', 0);
    recordAutoRetryAttempt(state, 'b', 10_000);
    expect(
      nextAutoRetryAt(
        [
          { id: 'a', failedReason: 'x' },
          { id: 'b', failedReason: 'x' },
        ],
        state,
        0,
      ),
    ).toBe(30_000);
  });
});
