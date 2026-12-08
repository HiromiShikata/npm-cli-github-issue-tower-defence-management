import {
  type FailedSubmitAutoRetryState,
  type FailedSubmitAutoRetryTrigger,
  nextAutoRetryAt,
  selectAutoRetryableSubmits,
} from './failedSubmitAutoRetry';

const ALL_TRIGGERS: ReadonlyArray<FailedSubmitAutoRetryTrigger> = [
  'page_load',
  'online',
  'visible',
  'backoff',
];
const RETRY_NOT_BEFORE_EPOCH_MS = 1_000_000;

const rateLimitedEntry = (
  overrides: { retryNotBeforeEpochMs?: number } = {},
) => ({
  id: 'limited',
  failedReason: 'rate-limited (HTTP 429)',
  rateLimited: true,
  retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
  ...overrides,
});

describe('selectAutoRetryableSubmits with a rate-limited entry', () => {
  it.each(
    ALL_TRIGGERS.flatMap((trigger) => [
      {
        trigger,
        now: RETRY_NOT_BEFORE_EPOCH_MS - 1,
        recorded: false,
        selected: false,
      },
      {
        trigger,
        now: RETRY_NOT_BEFORE_EPOCH_MS - 1,
        recorded: true,
        selected: false,
      },
      {
        trigger,
        now: RETRY_NOT_BEFORE_EPOCH_MS,
        recorded: false,
        selected: true,
      },
      {
        trigger,
        now: RETRY_NOT_BEFORE_EPOCH_MS + 1,
        recorded: true,
        selected: true,
      },
    ]),
  )(
    'for the $trigger trigger at $now with a recorded attempt $recorded selects it: $selected',
    ({ trigger, now, recorded, selected }) => {
      const state: FailedSubmitAutoRetryState = new Map();
      if (recorded) state.set('limited', { attempts: 1, nextAttemptAt: 0 });

      expect(
        selectAutoRetryableSubmits([rateLimitedEntry()], state, now, trigger),
      ).toEqual(selected ? [rateLimitedEntry()] : []);
    },
  );

  it('keeps the existing backoff rule for a rate-limited entry that reports no time', () => {
    const entry = {
      id: 'limited',
      failedReason: 'rate-limited (HTTP 429)',
      rateLimited: true,
    };
    const state: FailedSubmitAutoRetryState = new Map([
      ['limited', { attempts: 1, nextAttemptAt: 5000 }],
    ]);

    expect(selectAutoRetryableSubmits([entry], state, 4999, 'backoff')).toEqual(
      [],
    );
    expect(selectAutoRetryableSubmits([entry], state, 5000, 'backoff')).toEqual(
      [entry],
    );
  });

  it('still never selects a rate-limited entry that is not failed or was definitively refused', () => {
    expect(
      selectAutoRetryableSubmits(
        [
          { id: 'pending', rateLimited: true, retryNotBeforeEpochMs: 0 },
          { ...rateLimitedEntry(), id: 'refused', definitiveRefusal: true },
        ],
        new Map(),
        RETRY_NOT_BEFORE_EPOCH_MS + 1,
        'page_load',
      ),
    ).toEqual([]);
  });

  it('keeps selecting an entry that is not rate limited on every restored-connection trigger despite a recorded attempt and a stale time', () => {
    const entry = {
      id: 'other',
      failedReason: 'HTTP 500',
      rateLimited: false,
      retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
    };
    const state: FailedSubmitAutoRetryState = new Map([
      ['other', { attempts: 2, nextAttemptAt: 10 ** 9 }],
    ]);

    for (const trigger of ['page_load', 'online', 'visible'] as const) {
      expect(selectAutoRetryableSubmits([entry], state, 1, trigger)).toEqual([
        entry,
      ]);
    }
  });
});

describe('nextAutoRetryAt with a rate-limited entry', () => {
  it('uses the reported time instead of the backoff record or the first delay', () => {
    const withRecord: FailedSubmitAutoRetryState = new Map([
      ['limited', { attempts: 1, nextAttemptAt: 10 }],
    ]);

    expect(nextAutoRetryAt([rateLimitedEntry()], withRecord, 500)).toBe(
      RETRY_NOT_BEFORE_EPOCH_MS,
    );
    expect(nextAutoRetryAt([rateLimitedEntry()], new Map(), 500)).toBe(
      RETRY_NOT_BEFORE_EPOCH_MS,
    );
  });

  it('is the earliest of a rate-limited entry time and another entry backoff', () => {
    const state: FailedSubmitAutoRetryState = new Map([
      ['other', { attempts: 1, nextAttemptAt: 700_000 }],
    ]);
    const other = { id: 'other', failedReason: 'HTTP 500' };

    expect(nextAutoRetryAt([rateLimitedEntry(), other], state, 0)).toBe(
      700_000,
    );
    expect(
      nextAutoRetryAt(
        [rateLimitedEntry({ retryNotBeforeEpochMs: 600_000 }), other],
        state,
        0,
      ),
    ).toBe(600_000);
  });
});
