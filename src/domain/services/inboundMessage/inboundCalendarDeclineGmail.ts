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

const headerValue = (
  headers: readonly Header[],
  name: string,
): string | undefined =>
  headers.find((header) => header.name.toLowerCase() === name.toLowerCase())
    ?.value;

const calendarPart = (
  part: GmailMessageResource['payload'],
): GmailMessageResource['payload'] | undefined => {
  if (part.mimeType?.toLowerCase() === 'text/calendar') return part;
  return (part.parts ?? [])
    .map(calendarPart)
    .find((child) => child !== undefined);
};

export const resolveGmailCalendarDecline = async (input: {
  gmailMessage: GmailMessageResource;
  observedAtIso: string;
  config: CalendarDeclineConfig | undefined;
  fetchAttachment: (messageId: string, attachmentId: string) => Promise<Buffer>;
}): Promise<InboundMessage | null> => {
  if (input.config === undefined) return null;
  const headers = input.gmailMessage.payload.headers ?? [];
  if (
    !/rsvpDeclined/i.test(
      headerValue(headers, 'X-Google-Calendar-Notification') ?? '',
    )
  )
    return null;
  const part = calendarPart(input.gmailMessage.payload);
  if (part === undefined) return null;
  let icsText: string;
  if (part.body?.data !== undefined)
    icsText = Buffer.from(part.body.data, 'base64url').toString('utf8');
  else if (part.body?.attachmentId !== undefined)
    icsText = (
      await input.fetchAttachment(input.gmailMessage.id, part.body.attachmentId)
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
