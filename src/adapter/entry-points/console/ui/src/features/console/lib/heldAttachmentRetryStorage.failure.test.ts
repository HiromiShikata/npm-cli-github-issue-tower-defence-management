import {
  clearHeldAttachmentRetryTime,
  saveHeldAttachmentRetryTime,
} from './heldAttachmentRetryStorage';

describe('held attachment retry storage failures', () => {
  it.each([
    [
      'saveHeldAttachmentRetryTime',
      (heldId: string, retryNotBeforeEpochMs: number) =>
        saveHeldAttachmentRetryTime(heldId, retryNotBeforeEpochMs),
    ],
    [
      'clearHeldAttachmentRetryTime',
      (heldId: string, retryNotBeforeEpochMs: number) => {
        void retryNotBeforeEpochMs;
        clearHeldAttachmentRetryTime(heldId);
      },
    ],
  ] as const)('reports a %s failure without throwing', (_name, operation) => {
    jest.useFakeTimers();
    const storageError = new DOMException(
      'Storage quota exceeded',
      'QuotaExceededError',
    );
    const setItem = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw storageError;
      });
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    expect(() => operation('held-1', Date.now())).not.toThrow();
    expect(consoleError).toHaveBeenCalled();

    setItem.mockRestore();
    consoleError.mockRestore();
    jest.useRealTimers();
  });
});
