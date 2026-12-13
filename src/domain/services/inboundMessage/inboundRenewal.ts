export const needsRenewal = (input: {
  expiresAtIso: string | null;
  nowIso: string;
  marginMinutes: number;
}): boolean =>
  input.expiresAtIso === null ||
  Date.parse(input.expiresAtIso) - Date.parse(input.nowIso) <=
    input.marginMinutes * 60000;
const GMAIL_WATCH_LIFETIME_MINUTES = 7 * 24 * 60;
const GMAIL_WATCH_RENEWAL_INTERVAL_MINUTES = 24 * 60;
export const GMAIL_WATCH_RENEWAL_MARGIN_MINUTES =
  GMAIL_WATCH_LIFETIME_MINUTES - GMAIL_WATCH_RENEWAL_INTERVAL_MINUTES;
