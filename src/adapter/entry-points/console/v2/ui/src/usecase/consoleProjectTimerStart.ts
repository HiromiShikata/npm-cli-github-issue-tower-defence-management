export type ProjectTimerStart = { pjcode: string; startedAtMs: number };

export const parseProjectTimerStart = (
  raw: string | null,
): ProjectTimerStart | null => {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== 'object' ||
      value === null ||
      !('pjcode' in value) ||
      typeof value.pjcode !== 'string' ||
      !('startedAtMs' in value) ||
      typeof value.startedAtMs !== 'number'
    )
      return null;
    return { pjcode: value.pjcode, startedAtMs: value.startedAtMs };
  } catch {
    return null;
  }
};

export const startProjectTimerFresh = (
  pjcode: string,
  nowMs: number,
): ProjectTimerStart => ({ pjcode, startedAtMs: nowMs });

export const resumeOrStartProjectTimer = (
  stored: ProjectTimerStart | null,
  pjcode: string,
  nowMs: number,
): ProjectTimerStart =>
  stored?.pjcode === pjcode ? stored : startProjectTimerFresh(pjcode, nowMs);
