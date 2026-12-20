export const isCreatedAtOrAfterAttempt = (
  createdAt: string,
  attemptedAt: string,
): boolean => {
  const createdAtMs = Date.parse(createdAt);
  const attemptedAtMs = Date.parse(attemptedAt);
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(attemptedAtMs)) {
    return false;
  }
  return Math.floor(attemptedAtMs / 1000) * 1000 <= createdAtMs;
};
