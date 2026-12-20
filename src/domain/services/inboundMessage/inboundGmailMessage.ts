import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
export type GmailMessageResource = {
  id: string;
  threadId: string;
  internalDate: string;
  labelIds?: string[];
  payload: {
    headers?: { name: string; value: string }[];
    mimeType?: string;
    filename?: string;
    body?: { data?: string; attachmentId?: string; size?: number };
    parts?: GmailMessageResource['payload'][];
  };
};
const dec = (s: string): string => Buffer.from(s, 'base64url').toString('utf8');
const INBOUND_GMAIL_BODY_MAX_CHARACTERS = 500000;
export const gmailMessageToInboundMessage = (
  m: GmailMessageResource,
  _mailboxAddress: string,
): InboundMessage => {
  const labels = m.labelIds ?? [],
    h = m.payload?.headers ?? [],
    header = (n: string) =>
      h.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value ?? '';
  const walk = (p: GmailMessageResource['payload'] | undefined): string => {
    if (!p) return '';
    if (p.mimeType === 'text/plain' && p.body?.data)
      return dec(p.body.data).slice(0, INBOUND_GMAIL_BODY_MAX_CHARACTERS);
    for (const q of p.parts ?? []) {
      const x = walk(q);
      if (x) return x;
    }
    if (p.mimeType === 'text/html' && p.body?.data)
      return dec(p.body.data)
        .slice(0, INBOUND_GMAIL_BODY_MAX_CHARACTERS)
        .replace(/<a\s[^<>]*>/gi, (anchorTag) => {
          const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(anchorTag);
          return href ? ` ${href[1]} ` : ' ';
        })
        .replace(/<[^<>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return '';
  };
  const fromHeader = header('From');
  const from = fromHeader.match(/<([^>]+)>/)?.[1] ?? fromHeader;
  const senderAddress = from.trim();
  const isGroupRelayed = h.some(
    (headerValue) => headerValue.name.toLowerCase() === 'x-google-group-id',
  );
  const isSentByMailbox = isGroupRelayed ? false : labels.includes('SENT');
  const displayNameMatch = fromHeader.match(
    /^(?:"((?:[^"\\]|\\.)*)"|([^<]*))\s*</,
  );
  const displayName =
    displayNameMatch?.[1]?.replace(/\\(.)/g, '$1') ??
    displayNameMatch?.[2]?.trim() ??
    '';
  return {
    messageId: m.id,
    channel: 'gmail',
    conversationId: m.threadId,
    senderAddress,
    senderDisplayName: displayName.trim() || null,
    sentAtIso: new Date(Number(m.internalDate) || 0).toISOString(),
    subject: header('Subject'),
    body: walk(m.payload),
    labelIds: labels,
    isSentByMailbox,
  };
};

export const gmailMessageToInboundMessageChecked = async (
  message: GmailMessageResource,
  mailboxAddress: string,
  hasSentMessageWithRfcMessageId: (rfcMessageId: string) => Promise<boolean>,
): Promise<InboundMessage> => {
  const inboundMessage = gmailMessageToInboundMessage(message, mailboxAddress);
  const messageIdHeader = message.payload?.headers?.find(
    (headerValue) => headerValue.name.toLowerCase() === 'message-id',
  );
  const hasGroupHeader = message.payload?.headers?.some(
    (headerValue) => headerValue.name.toLowerCase() === 'x-google-group-id',
  );
  if (!hasGroupHeader || messageIdHeader === undefined) return inboundMessage;
  return {
    ...inboundMessage,
    isSentByMailbox: await hasSentMessageWithRfcMessageId(
      messageIdHeader.value.trim(),
    ),
  };
};
