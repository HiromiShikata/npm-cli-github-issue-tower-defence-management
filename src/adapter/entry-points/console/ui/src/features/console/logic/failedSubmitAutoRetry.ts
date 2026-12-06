import { networkRetryDelayMs } from './networkRetrySchedule';

export const FAILED_SUBMIT_AUTO_RETRY_MAX_ATTEMPTS = 8;

export type FailedSubmitAutoRetryTrigger =
  'page_load' | 'online' | 'visible' | 'backoff';

export type FailedSubmitAutoRetryCandidate = {
  id: string;
  failedReason?: string;
  definitiveRefusal?: boolean;
};

export type FailedSubmitAutoRetryRecord = {
  attempts: number;
  nextAttemptAt: number;
};

export type FailedSubmitAutoRetryState = Map<
  string,
  FailedSubmitAutoRetryRecord
>;

const STATUS_REQUEST_TIMEOUT = 408;
const STATUS_TOO_EARLY = 425;
const STATUS_TOO_MANY_REQUESTS = 429;

export const isDefinitiveRefusalStatus = (status: number | null): boolean =>
  status !== null &&
  status >= 400 &&
  status < 500 &&
  status !== STATUS_REQUEST_TIMEOUT &&
  status !== STATUS_TOO_EARLY &&
  status !== STATUS_TOO_MANY_REQUESTS;

export const isRestoredConnectionTrigger = (
  trigger: FailedSubmitAutoRetryTrigger,
): boolean => trigger !== 'backoff';

export const selectAutoRetryableSubmits = <
  T extends FailedSubmitAutoRetryCandidate,
>(
  failed: ReadonlyArray<T>,
  state: FailedSubmitAutoRetryState,
  now: number,
  trigger: FailedSubmitAutoRetryTrigger,
): T[] =>
  failed.filter((submit) => {
    if (submit.failedReason === undefined) return false;
    if (submit.definitiveRefusal === true) return false;
    const record = state.get(submit.id);
    if (record === undefined) return true;
    if (record.attempts >= FAILED_SUBMIT_AUTO_RETRY_MAX_ATTEMPTS) return false;
    return isRestoredConnectionTrigger(trigger) || now >= record.nextAttemptAt;
  });

export const recordAutoRetryAttempt = (
  state: FailedSubmitAutoRetryState,
  id: string,
  now: number,
): number => {
  const attempts = (state.get(id)?.attempts ?? 0) + 1;
  state.set(id, {
    attempts,
    nextAttemptAt: now + networkRetryDelayMs(attempts - 1),
  });
  return attempts;
};

export const resetAutoRetryAttempts = (
  state: FailedSubmitAutoRetryState,
): void => {
  state.clear();
};

export const nextAutoRetryAt = (
  failed: ReadonlyArray<FailedSubmitAutoRetryCandidate>,
  state: FailedSubmitAutoRetryState,
  now: number,
): number | null => {
  let earliest: number | null = null;
  for (const submit of failed) {
    if (submit.failedReason === undefined) continue;
    if (submit.definitiveRefusal === true) continue;
    const record = state.get(submit.id);
    if (
      record !== undefined &&
      record.attempts >= FAILED_SUBMIT_AUTO_RETRY_MAX_ATTEMPTS
    ) {
      continue;
    }
    const dueAt =
      record === undefined
        ? now + networkRetryDelayMs(0)
        : record.nextAttemptAt;
    if (earliest === null || dueAt < earliest) earliest = dueAt;
  }
  return earliest;
};
