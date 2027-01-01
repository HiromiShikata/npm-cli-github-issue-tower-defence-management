import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { GmailMessageResource } from './inboundGmailMessage';
import {
  calendarDeclineFromGoogleReply,
  calendarDeclineToInboundMessage,
  isCalendarDeclineTaskTarget,
} from './inboundCalendarDecline';

type Header = { name: string; value: string };
type CalendarDeclineConfig = {
  ownerAddress: string;
  internalDomains: string[];
};
type GmailPayload = GmailMessageResource['payload'];

const headerValue = (headers: readonly Header[], name: string): string | null =>
  headers.find((header) => header.name.toLowerCase() === name.toLowerCase())
    ?.value ?? null;

const calendarPart = (part: GmailPayload): GmailPayload | null => {
  if (part.mimeType?.toLowerCase() === 'text/calendar') return part;
  for (const child of part.parts ?? []) {
    const found = calendarPart(child);
    if (found !== null) return found;
  }
  return null;
};

export const resolveGmailCalendarDecline = async (input: {
  gmailMessage: GmailMessageResource;
  observedAtIso: string;
  config: CalendarDeclineConfig | null;
  fetchAttachment: (messageId: string, attachmentId: string) => Promise<Buffer>;
}): Promise<InboundMessage | null> => {
  if (input.config === null) return null;
  const headers = input.gmailMessage.payload.headers ?? [];
  if (
    !/rsvpDeclined/i.test(
      headerValue(headers, 'X-Google-Calendar-Notification') ?? '',
    )
  )
    return null;
  const part = calendarPart(input.gmailMessage.payload);
  if (part === null) return null;
  const data = part.body?.data ?? null;
  const attachmentId = part.body?.attachmentId ?? null;
  let icsText: string;
  if (data !== null) icsText = Buffer.from(data, 'base64url').toString('utf8');
  else if (attachmentId !== null)
    icsText = (
      await input.fetchAttachment(input.gmailMessage.id, attachmentId)
    ).toString('utf8');
  else return null;
  const decline = calendarDeclineFromGoogleReply({ headers, icsText });
  if (
    decline === null ||
    !isCalendarDeclineTaskTarget(decline, input.config, input.observedAtIso)
  )
    return null;
  return calendarDeclineToInboundMessage(
    decline,
    new Date(Number(input.gmailMessage.internalDate)).toISOString(),
    input.gmailMessage.id,
  );
};
