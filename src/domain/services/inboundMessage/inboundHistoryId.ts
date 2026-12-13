const toBigInt = (id: string): bigint | null => {
  try {
    return BigInt(id);
  } catch {
    return null;
  }
};
export const advanceHistoryId = (
  current: string | null,
  candidate: string | null,
): string | null => {
  if (candidate === null) return current;
  if (current === null) return candidate;
  const a = toBigInt(current);
  const b = toBigInt(candidate);
  if (a === null || b === null) return candidate;
  return b > a ? candidate : current;
};
export const startHistoryIdBefore = (ids: string[]): string => {
  const parsed = ids.map((id) => ({ id, value: toBigInt(id) }));
  const numeric = parsed.flatMap((p) => (p.value === null ? [] : [p.value]));
  if (numeric.length === 0) return ids[0] ?? '';
  const smallest = numeric.reduce((a, b) => (b < a ? b : a));
  return (smallest - 1n).toString();
};
