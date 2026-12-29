export const normalizeAllowedIssueAuthors = (
  value: unknown,
): string[] | null => {
  if (value === null || value === undefined) {
    return null;
  }
  if (
    Array.isArray(value) &&
    value.every((author): author is string => typeof author === 'string')
  ) {
    return value;
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  throw new Error(
    'allowedIssueAuthors must be a comma-separated string or a list of logins',
  );
};
