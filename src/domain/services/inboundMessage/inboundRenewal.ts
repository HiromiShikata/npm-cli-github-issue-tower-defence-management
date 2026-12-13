export const needsRenewal = (input: {
  expiresAtIso: string | null;
  nowIso: string;
  marginMinutes: number;
}): boolean =>
  input.expiresAtIso === null ||
  Date.parse(input.expiresAtIso) - Date.parse(input.nowIso) <=
    input.marginMinutes * 60000;
