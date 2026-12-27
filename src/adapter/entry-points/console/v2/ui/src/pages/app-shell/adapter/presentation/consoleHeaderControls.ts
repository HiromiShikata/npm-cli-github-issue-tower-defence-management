export const validatePreparingLimitInput = (
  raw: string,
): { ok: true; value: number } | { ok: false; reason: string } => {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, reason: 'Enter a non-negative integer.' };
  }
  return { ok: true, value: Number(trimmed) };
};

export const validateCreateTaskTitle = (
  raw: string,
): { ok: true; title: string } | { ok: false; reason: string } => {
  const title = raw.trim();
  if (title === '') return { ok: false, reason: 'Enter a title.' };
  return { ok: true, title };
};

export const isCreateTaskButtonEnabled = (input: {
  nameWithOwner: string | null;
  storyCount: number;
}): boolean => input.nameWithOwner !== null && input.storyCount > 0;
