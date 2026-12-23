import { capHeldUploadRetryTime } from '../logic/failedSubmitAutoRetry';

const HELD_ATTACHMENT_RETRY_TIMES_KEY = 'console-held-attachment-retry-times';

const loadRetryTimes = (): Record<string, number> => {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(HELD_ATTACHMENT_RETRY_TIMES_KEY) ?? '{}',
    );
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([, retryNotBeforeEpochMs]) =>
          typeof retryNotBeforeEpochMs === 'number',
      ),
    );
  } catch (error: unknown) {
    console.error(error);
    return {};
  }
};

const saveRetryTimes = (retryTimes: Record<string, number>): void => {
  try {
    window.localStorage.setItem(
      HELD_ATTACHMENT_RETRY_TIMES_KEY,
      JSON.stringify(retryTimes),
    );
  } catch (error: unknown) {
    console.error(error);
  }
};

export const saveHeldAttachmentRetryTime = (
  heldId: string,
  retryNotBeforeEpochMs: number,
): void => {
  const retryTimes = loadRetryTimes();
  retryTimes[heldId] = retryNotBeforeEpochMs;
  saveRetryTimes(retryTimes);
};

export const loadHeldAttachmentRetryTime = (heldId: string): number | null => {
  const stored = loadRetryTimes()[heldId];
  return stored === undefined
    ? null
    : capHeldUploadRetryTime(stored, Date.now());
};

export const clearHeldAttachmentRetryTime = (heldId: string): void => {
  const retryTimes = loadRetryTimes();
  delete retryTimes[heldId];
  saveRetryTimes(retryTimes);
};
