import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
export type GmailMessageResource = {
  id: string;
  threadId: string;
  internalDate: string;
  labelIds?: string[];
  payload?: {
    headers?: { name: string; value: string }[];
    mimeType?: string;
    body?: { data?: string };
    parts?: GmailMessageResource['payload'][];
  };
};
const dec = (s: string): string => Buffer.from(s, 'base64url').toString('utf8');
export const gmailMessageToInboundMessage = (
  m: GmailMessageResource,
): InboundMessage => {
  const labels = m.labelIds ?? [],
    h = m.payload?.headers ?? [],
    header = (n: string) =>
      h.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value ?? '';
  const walk = (p: GmailMessageResource['payload'] | undefined): string => {
    if (!p) return '';
    if (p.mimeType === 'text/plain' && p.body?.data) return dec(p.body.data);
    for (const q of p.parts ?? []) {
      const x = walk(q);
      if (x) return x;
    }
    if (p.mimeType === 'text/html' && p.body?.data)
      return dec(p.body.data)
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return '';
  };
  const from = header('From').match(/<([^>]+)>/)?.[1] ?? header('From');
  return {
    messageId: m.id,
    channel: 'gmail',
    conversationId: m.threadId,
    senderAddress: from,
    sentAtIso: new Date(Number(m.internalDate) || 0).toISOString(),
    subject: header('Subject'),
    body: walk(m.payload),
    labelIds: labels,
    isSentByMailbox: labels.includes('SENT'),
  };
};
