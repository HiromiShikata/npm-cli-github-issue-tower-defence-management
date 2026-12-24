export type DurableStorageOutcome =
  { kind: 'granted' } | { kind: 'denied' } | { kind: 'unsupported' };
export type DurableStorageManager = { persist?: () => Promise<boolean> };

export const requestDurableStorage = async (
  storage?: DurableStorageManager,
): Promise<DurableStorageOutcome> => {
  const manager =
    storage ??
    (typeof navigator === 'undefined' ? undefined : navigator.storage);
  if (!manager?.persist) return { kind: 'unsupported' };
  return (await manager.persist()) ? { kind: 'granted' } : { kind: 'denied' };
};
