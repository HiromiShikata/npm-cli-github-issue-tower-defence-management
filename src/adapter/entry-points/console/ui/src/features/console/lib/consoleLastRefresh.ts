const LAST_REFRESH_STORAGE_PREFIX = 'console-last-refresh-at:';

export const readConsoleLastRefreshAt = (pjcode: string): number | null => {
  try {
    const raw = localStorage.getItem(`${LAST_REFRESH_STORAGE_PREFIX}${pjcode}`);
    if (raw === null) {
      return null;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch (cause: unknown) {
    console.warn('Failed to read the last refresh time:', cause);
    return null;
  }
};

export const writeConsoleLastRefreshAt = (
  pjcode: string,
  refreshedAt: number,
): void => {
  try {
    localStorage.setItem(
      `${LAST_REFRESH_STORAGE_PREFIX}${pjcode}`,
      String(refreshedAt),
    );
  } catch (cause: unknown) {
    console.warn('Failed to store the last refresh time:', cause);
  }
};
