const projectLedgerLocks = new Map<string, Promise<void>>();

export const withConsoleProjectLedgerLock = async <T>(
  projectCode: string,
  action: () => Promise<T>,
): Promise<T> => {
  const previous = projectLedgerLocks.get(projectCode) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  projectLedgerLocks.set(projectCode, current);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (projectLedgerLocks.get(projectCode) === current)
      projectLedgerLocks.delete(projectCode);
  }
};
