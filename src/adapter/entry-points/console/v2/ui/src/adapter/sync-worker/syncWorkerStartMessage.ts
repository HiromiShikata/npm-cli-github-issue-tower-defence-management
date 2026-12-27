export type SyncWorkerStartMessage = {
  kind: 'start';
  pjcode: string;
  baseUrl: string;
};

export const parseSyncWorkerStartMessage = (
  value: unknown,
): SyncWorkerStartMessage | null => {
  if (typeof value !== 'object' || value === null) return null;
  if (!('kind' in value) || value.kind !== 'start') return null;
  if (
    !('pjcode' in value) ||
    typeof value.pjcode !== 'string' ||
    value.pjcode.length === 0
  )
    return null;
  if (
    !('baseUrl' in value) ||
    typeof value.baseUrl !== 'string' ||
    value.baseUrl.length === 0
  )
    return null;
  return { kind: 'start', pjcode: value.pjcode, baseUrl: value.baseUrl };
};
