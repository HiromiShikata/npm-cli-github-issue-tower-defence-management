export const isProjectSyncEnabled = (
  storage: Pick<Storage, 'getItem'>,
): boolean => storage.getItem('tdpm-console-v2-sync') === 'on';
