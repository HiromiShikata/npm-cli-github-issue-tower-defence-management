export const formatRemaining = (milliseconds: number): string => {
  const seconds = Math.ceil(milliseconds / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};

export const formatSnapshotAge = (
  generatedAt: string,
  now: number,
): string | null => {
  const generatedAtMilliseconds = new Date(generatedAt).getTime();
  if (Number.isNaN(generatedAtMilliseconds)) return null;
  const ageSeconds = Math.max(
    0,
    Math.floor((now - generatedAtMilliseconds) / 1000),
  );
  return ageSeconds < 60
    ? `${ageSeconds}s ago`
    : `${Math.floor(ageSeconds / 60)}m ago`;
};

export const computeTimerRemaining = (
  timerProjectMinutes: number,
  timerStart: number | null,
  timerNow: number,
): number | null =>
  timerStart === null
    ? null
    : Math.max(0, timerProjectMinutes * 60000 - (timerNow - timerStart));

export const isTimerExpired = (
  timerRemaining: number | null,
  timerStart: number | null,
): boolean => timerRemaining === 0 && timerStart !== null;
