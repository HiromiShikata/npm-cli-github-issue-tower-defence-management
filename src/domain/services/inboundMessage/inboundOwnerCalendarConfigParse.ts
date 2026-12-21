export type OwnerCalendarConfig = {
  calendarId: string;
  serviceAccountKeyFilePath: string;
  impersonatedUserAddress: string;
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requiredString = (
  raw: Record<string, unknown>,
  field: string,
): string => {
  const value = raw[field];
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`ownerCalendar.${field} must be a non-empty string`);
  return value;
};

export const parseOwnerCalendarConfig = (
  raw: unknown,
): OwnerCalendarConfig | undefined => {
  if (raw === undefined) return undefined;
  if (!record(raw)) throw new Error('ownerCalendar must be an object');
  if (Object.keys(raw).length === 0) return undefined;
  return {
    calendarId: requiredString(raw, 'calendarId'),
    serviceAccountKeyFilePath: requiredString(raw, 'serviceAccountKeyFilePath'),
    impersonatedUserAddress: requiredString(raw, 'impersonatedUserAddress'),
  };
};
