import {
  capHeldUploadRetryTime,
  FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
} from './failedSubmitAutoRetry';

const NOW_EPOCH_MS = 1_798_000_000_000;

describe('capHeldUploadRetryTime', () => {
  it.each([
    {
      name: 'keeps a retry time within the automatic retry maximum',
      retryNotBeforeEpochMs: NOW_EPOCH_MS + 60_000,
      expected: NOW_EPOCH_MS + 60_000,
    },
    {
      name: 'keeps a retry time exactly at the maximum',
      retryNotBeforeEpochMs:
        NOW_EPOCH_MS + FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
      expected: NOW_EPOCH_MS + FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
    },
    {
      name: 'caps an hour-long hold to the automatic retry maximum',
      retryNotBeforeEpochMs: NOW_EPOCH_MS + 3_600_000,
      expected: NOW_EPOCH_MS + FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
    },
    {
      name: 'caps a retry time already in the past to itself',
      retryNotBeforeEpochMs: NOW_EPOCH_MS - 1_000,
      expected: NOW_EPOCH_MS - 1_000,
    },
  ])('$name', ({ retryNotBeforeEpochMs, expected }) => {
    expect(capHeldUploadRetryTime(retryNotBeforeEpochMs, NOW_EPOCH_MS)).toBe(
      expected,
    );
  });
});
