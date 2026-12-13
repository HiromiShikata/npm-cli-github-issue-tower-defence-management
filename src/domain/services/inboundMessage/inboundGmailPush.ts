export type GmailHistoryRecord = {
  messagesAdded?: { message?: { id?: string } }[];
};
export const parseGmailPushNotification = (
  dataBase64: string,
): { emailAddress: string; historyId: string } => {
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(dataBase64, 'base64').toString('utf8'));
  } catch {
    throw new Error('invalid Gmail push notification');
  }
  if (
    typeof v !== 'object' ||
    v === null ||
    !record(v) ||
    typeof v.emailAddress !== 'string'
  )
    throw new Error('emailAddress is required');
  const historyId = v.historyId;
  if (
    !(typeof historyId === 'string' && historyId !== '') &&
    !(typeof historyId === 'number' && Number.isSafeInteger(historyId))
  )
    throw new Error('historyId is required');
  return { emailAddress: v.emailAddress, historyId: String(historyId) };
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const addedMessageIdsFromHistory = (
  h: GmailHistoryRecord[],
): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of h)
    for (const a of x.messagesAdded ?? []) {
      const id = a.message?.id;
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  return out;
};
