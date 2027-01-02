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
const htmlNumericCharacterReferenceToCharacter = (
  numericReference: string,
): string => {
  const codePoint = numericReference.toLowerCase().startsWith('x')
    ? Number.parseInt(numericReference.slice(1), 16)
    : Number.parseInt(numericReference, 10);
  return Number.isInteger(codePoint) &&
    codePoint >= 0 &&
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff)
    ? String.fromCodePoint(codePoint)
    : '\ufffd';
};
const removeElementBlocks = (
  html: string,
  tagName: 'style' | 'script',
): string => {
  const openingTag = new RegExp(`<${tagName}(?![A-Za-z0-9_])`, 'gi');
  const closingTag = new RegExp(`</${tagName}\\s*>`, 'gi');
  let output = '';
  let copiedUntil = 0;
  let searchFrom = 0;
  for (;;) {
    openingTag.lastIndex = searchFrom;
    const opening = openingTag.exec(html);
    if (opening === null) break;
    const tagEnd = html.indexOf('>', opening.index + opening[0].length);
    if (tagEnd === -1) break;
    closingTag.lastIndex = tagEnd + 1;
    const closing = closingTag.exec(html);
    const blockEnd =
      closing === null ? html.length : closing.index + closing[0].length;
    output += `${html.slice(copiedUntil, opening.index)} `;
    copiedUntil = blockEnd;
    searchFrom = blockEnd;
  }
  return output + html.slice(copiedUntil);
};

const htmlToVisibleText = (html: string): string =>
  removeElementBlocks(
    removeElementBlocks(
      html.replace(/<!--(?:>|->|[\s\S]*?(?:-->|$))/g, ' '),
      'style',
    ),
    'script',
  )
    .replace(/<a\s[^<>]*>/gi, (anchorTag) => {
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(anchorTag);
      return href ? ` ${href[1]} ` : ' ';
    })
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&#(x[\da-f]+|\d+);?/gi, (_reference, numericReference: string) =>
      htmlNumericCharacterReferenceToCharacter(numericReference),
    )
    .replace(/\s+/g, ' ')
    .trim();
const GOOGLE_CALENDAR_BOOKING_NOTICE_SUBJECT_PREFIXES = [
  '予約が完了しました: ',
  '予約をキャンセルしました: ',
] as const;
const THREAD_REPLY_HEADER_NAMES = ['in-reply-to', 'references'];
const GOOGLE_CHAT_NOTIFICATION_SENDER = 'chat-noreply@google.com';

const chatSpaceNameOfHtml = (html: string): string | undefined => {
  const match =
    /https:\/\/chat\.google\.com\/(?:dm|room)\/([A-Za-z0-9_-]+)/i.exec(html);
  return match === null ? undefined : `spaces/${match[1]}`;
};

export const gmailMessageToInboundMessageWithThreadHeaders = (
  m: GmailMessageResource,
): InboundMessage => {
  const hasReplyHeader = (m.payload?.headers ?? []).some((x) =>
    THREAD_REPLY_HEADER_NAMES.includes(x.name.toLowerCase()),
  );
  return {
    ...gmailMessageToInboundMessage(m),
    threadHeaders: hasReplyHeader ? 'replyHeader' : 'noReplyHeader',
  };
};

export const gmailMessageToInboundMessage = (
  m: GmailMessageResource,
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
      return htmlToVisibleText(
        dec(p.body.data).slice(0, INBOUND_GMAIL_BODY_MAX_CHARACTERS),
      );
    return '';
  };
  const htmlOf = (p: GmailMessageResource['payload'] | undefined): string => {
    if (!p) return '';
    if (p.mimeType === 'text/html' && p.body?.data)
      return dec(p.body.data).slice(0, INBOUND_GMAIL_BODY_MAX_CHARACTERS);
    for (const q of p.parts ?? []) {
      const html = htmlOf(q);
      if (html) return html;
    }
    return '';
  };
  const originalHeaderTextOf = (
    p: GmailMessageResource['payload'] | undefined,
  ): string | undefined => {
    if (!p) return undefined;
    if (p.mimeType === 'text/rfc822-headers' && p.body?.data)
      return dec(p.body.data);
    for (const q of p.parts ?? []) {
      const originalHeaderText = originalHeaderTextOf(q);
      if (originalHeaderText !== undefined) return originalHeaderText;
    }
    return undefined;
  };
  const fromHeader = header('From');
  const from = fromHeader.match(/<([^>]+)>/)?.[1] ?? fromHeader;
  const senderAddress = from.trim();
  const toAddresses = header('To').match(/[^\s<>",;]+@[^\s<>",;]+/g) ?? [];
  const senderHeader = header('Sender');
  const senderHeaderAddress = (
    senderHeader.match(/<([^>]+)>/)?.[1] ?? senderHeader
  ).trim();
  const isGoogleCalendarBookingNotice =
    senderHeaderAddress.toLowerCase() === 'calendar-notification@google.com' &&
    GOOGLE_CALENDAR_BOOKING_NOTICE_SUBJECT_PREFIXES.some((prefix) =>
      header('Subject').startsWith(prefix),
    );
  const isGroupRelayed = h.some(
    (headerValue) => headerValue.name.toLowerCase() === 'x-google-group-id',
  );
  const isSentByMailbox = isGroupRelayed
    ? false
    : labels.includes('SENT') && !isGoogleCalendarBookingNotice;
  const displayNameMatch = fromHeader.match(
    /^(?:"((?:[^"\\]|\\.)*)"|([^<]*))\s*</,
  );
  const displayName =
    displayNameMatch?.[1]?.replace(/\\(.)/g, '$1') ??
    displayNameMatch?.[2]?.trim() ??
    '';
  const chatSpaceName =
    senderAddress.toLowerCase() === GOOGLE_CHAT_NOTIFICATION_SENDER
      ? chatSpaceNameOfHtml(htmlOf(m.payload))
      : undefined;
  const originalHeaderText = originalHeaderTextOf(m.payload);
  const autoSubmittedHeader = h.find(
    (headerValue) => headerValue.name.toLowerCase() === 'auto-submitted',
  );
  const hasSenderUnsubscribeHeader = h.some(
    (headerValue) =>
      headerValue.name.toLowerCase() === 'list-unsubscribe' &&
      !headerValue.value.toLowerCase().includes('googlegroups'),
  );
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
    ...(toAddresses.length === 0 ? {} : { toAddresses }),
    ...(autoSubmittedHeader === undefined
      ? {}
      : { autoSubmitted: autoSubmittedHeader.value.trim() }),
    ...(originalHeaderText === undefined ? {} : { originalHeaderText }),
    ...(hasSenderUnsubscribeHeader
      ? { hasSenderUnsubscribeHeader: true as const }
      : {}),
    ...(chatSpaceName === undefined ? {} : { chatSpaceName }),
  };
};
