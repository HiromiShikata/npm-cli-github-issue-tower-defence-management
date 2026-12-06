import {
  FAILED_SUBMIT_AUTO_RETRY_MAX_ATTEMPTS,
  type FailedSubmitAutoRetryState,
  isDefinitiveRefusalStatus,
  nextAutoRetryAt,
  recordAutoRetryAttempt,
  resetAutoRetryAttempts,
  selectAutoRetryableSubmits,
} from './failedSubmitAutoRetry';
import { NETWORK_RETRY_MAX_DELAY_MS } from './networkRetrySchedule';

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

  it('stops selecting an entry once the attempt cap is reached, for every trigger', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    for (let n = 0; n < FAILED_SUBMIT_AUTO_RETRY_MAX_ATTEMPTS; n += 1) {
      recordAutoRetryAttempt(state, 'a', 0);
    }
    for (const trigger of [
      'page_load',
      'online',
      'visible',
      'backoff',
    ] as const) {
      expect(
        selectAutoRetryableSubmits([failed('a')], state, 10 ** 9, trigger),
      ).toEqual([]);
    }
  });

  it('selects the entry again after the attempts are reset', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    for (let n = 0; n < FAILED_SUBMIT_AUTO_RETRY_MAX_ATTEMPTS; n += 1) {
      recordAutoRetryAttempt(state, 'a', 0);
    }
    resetAutoRetryAttempts(state);
    expect(
      selectAutoRetryableSubmits([failed('a')], state, 0, 'online'),
    ).toHaveLength(1);
  });
});

describe('recordAutoRetryAttempt', () => {
  it('backs off 30, 60, then 120 seconds and never more than the maximum delay', () => {
    const state: FailedSubmitAutoRetryState = new Map();
    const delays: number[] = [];
    for (let n = 0; n < FAILED_SUBMIT_AUTO_RETRY_MAX_ATTEMPTS; n += 1) {
      recordAutoRetryAttempt(state, 'a', 0);
      delays.push(state.get('a')?.nextAttemptAt ?? -1);
    }
    expect(delays.slice(0, 3)).toEqual([30_000, 60_000, 120_000]);
    expect(Math.max(...delays)).toBe(NETWORK_RETRY_MAX_DELAY_MS);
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
