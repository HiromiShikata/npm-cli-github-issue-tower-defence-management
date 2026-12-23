import { FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS } from '../logic/failedSubmitAutoRetry';
import {
  loadHeldAttachmentRetryTime,
  saveHeldAttachmentRetryTime,
} from './heldAttachmentRetryStorage';

const STORAGE_KEY = 'console-held-attachment-retry-times';

describe('held attachment retry time capped when received', () => {
  beforeEach(() => {
    window.localStorage.clear();
    jest.useFakeTimers({ now: new Date('2026-12-23T03:30:00.000Z') });
  });

  afterEach(() => {
    jest.useRealTimers();
    window.localStorage.clear();
  });

  it('stores a rate-limit hold of one hour as at most the automatic retry maximum from now', () => {
    const nowEpochMs = Date.now();
    const oneHourLaterEpochMs = nowEpochMs + 60 * 60 * 1000;

    saveHeldAttachmentRetryTime('held-rate-limited', oneHourLaterEpochMs);

    const stored = JSON.parse(
      window.localStorage.getItem(STORAGE_KEY) ?? '{}',
    ) as Record<string, number>;
    expect(stored['held-rate-limited']).toBe(
      nowEpochMs + FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
    );
  });

  it('keeps a rate-limit hold within the cap unchanged when received', () => {
    const nowEpochMs = Date.now();
    const withinCapEpochMs = nowEpochMs + 4 * 60 * 1000;

    saveHeldAttachmentRetryTime('held-within-cap', withinCapEpochMs);

    expect(loadHeldAttachmentRetryTime('held-within-cap')).toBe(
      withinCapEpochMs,
    );
  });
});
