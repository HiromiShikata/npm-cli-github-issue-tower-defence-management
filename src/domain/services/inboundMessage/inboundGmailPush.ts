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
    typeof (v as Record<string, unknown>).emailAddress !== 'string'
  )
    throw new Error('emailAddress is required');
  if (typeof (v as Record<string, unknown>).historyId !== 'string')
    throw new Error('historyId is required');
  return v as { emailAddress: string; historyId: string };
};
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
