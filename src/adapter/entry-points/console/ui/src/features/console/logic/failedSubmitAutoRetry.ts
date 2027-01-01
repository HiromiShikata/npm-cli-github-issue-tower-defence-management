const SECOND_MS = 1000;

const FAILED_SUBMIT_AUTO_RETRY_BACKOFF_MS: ReadonlyArray<number> = [
  30 * SECOND_MS,
  60 * SECOND_MS,
  120 * SECOND_MS,
];

export const FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS = 300 * SECOND_MS;

export const failedSubmitAutoRetryDelayMs = (
  retriedAttempts: number,
): number => {
  if (!Number.isInteger(retriedAttempts) || retriedAttempts < 0) {
    throw new RangeError(
      `retriedAttempts must be a non-negative integer, got ${retriedAttempts}`,
    );
  }
  return retriedAttempts < FAILED_SUBMIT_AUTO_RETRY_BACKOFF_MS.length
    ? FAILED_SUBMIT_AUTO_RETRY_BACKOFF_MS[retriedAttempts]
    : FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS;
};

export type FailedSubmitAutoRetryTrigger =
  'page_load' | 'online' | 'visible' | 'backoff';

export type FailedSubmitAutoRetryCandidate = {
  id: string;
  failedReason?: string;
  definitiveRefusal?: boolean;
  rateLimited?: boolean;
  retryNotBeforeEpochMs?: number;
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

// Matched by name: the error class lives in a module that some suites replace
// with a mock, and a failure is only ever the class instance it names.
export const isAttachmentFilesMissingFailure = (cause: unknown): boolean =>
  cause instanceof Error && cause.name === 'AttachmentFilesMissingError';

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
    if (
      submit.rateLimited === true &&
      submit.retryNotBeforeEpochMs !== undefined
    ) {
      return now >= submit.retryNotBeforeEpochMs;
    }
    const record = state.get(submit.id);
    if (record === undefined) return true;
    if (submit.rateLimited === true) return now >= record.nextAttemptAt;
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
    nextAttemptAt: now + failedSubmitAutoRetryDelayMs(attempts - 1),
  });
  return attempts;
};

export const resetAutoRetryAttempts = (
  state: FailedSubmitAutoRetryState,
  keepIds: ReadonlySet<string> = new Set(),
): void => {
  for (const id of Array.from(state.keys())) {
    if (!keepIds.has(id)) state.delete(id);
  }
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
    const dueAt =
      submit.rateLimited === true && submit.retryNotBeforeEpochMs !== undefined
        ? submit.retryNotBeforeEpochMs
        : record === undefined
          ? now + failedSubmitAutoRetryDelayMs(0)
          : record.nextAttemptAt;
    if (earliest === null || dueAt < earliest) earliest = dueAt;
  }
  return earliest;
};

export const capHeldUploadRetryTime = (
  retryNotBeforeEpochMs: number,
  nowEpochMs: number,
): number =>
  Math.min(
    retryNotBeforeEpochMs,
    nowEpochMs + FAILED_SUBMIT_AUTO_RETRY_MAX_DELAY_MS,
  );
