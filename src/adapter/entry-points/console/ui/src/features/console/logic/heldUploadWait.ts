export const isBlockedByHeldUploadWait = (
  heldIds: ReadonlyArray<string>,
  retryNotBeforeEpochOf: (heldId: string) => number | null,
  nowEpochMs: number,
): boolean =>
  heldIds.some((heldId) => {
    const retryNotBeforeEpochMs = retryNotBeforeEpochOf(heldId);
    return retryNotBeforeEpochMs !== null && retryNotBeforeEpochMs > nowEpochMs;
  });
