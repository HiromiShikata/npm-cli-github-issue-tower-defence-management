import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

const CALENDAR_NOTIFICATION_SENDER_DOMAINS: readonly string[] = [
  'calendar.google.com',
  'notifications.google.com',
];
const CALENDAR_NOTIFICATION_SUBJECT_PREFIXES = [
  'Updated invitation',
  'New invitation',
  'Invitation: ',
  'Canceled event',
  'Cancelled event',
  '更新された招待',
  '招待状',
  'キャンセルされた予定',
] as const;
const GOOGLE_CALENDAR_RSVP_SUBJECT_PREFIXES = [
  'Accepted: ',
  'Declined: ',
  'Tentatively accepted: ',
] as const;
const GOOGLE_CALENDAR_JAPANESE_RSVP_SUBJECT_PREFIXES = [
  '承諾: ',
  '辞退: ',
  '仮承諾: ',
] as const;
const INBOUND_CALENDAR_SUBJECT_MAX_CHARACTERS = 1000;
const GOOGLE_CALENDAR_EVENT_SUBJECT_SUFFIX_PATTERN =
  /^\(GMT[+-]\d{1,2}(:\d{2})?\) \([^()]+\)$/;
const GOOGLE_CALENDAR_JAPANESE_RSVP_SUBJECT_STRUCTURE_PATTERN =
  / - .+ \(JST\) \([^()]+\)$/;

const hasGoogleCalendarEventSubjectStructure = (subject: string): boolean => {
  if (subject.length > INBOUND_CALENDAR_SUBJECT_MAX_CHARACTERS) return false;
  const separatorIndex = subject.lastIndexOf(' @ ');
  const eventSubject = subject.slice(separatorIndex + 3);
  const timezoneIndex = eventSubject.lastIndexOf(' (GMT');
  return (
    separatorIndex >= 0 &&
    timezoneIndex >= 0 &&
    GOOGLE_CALENDAR_EVENT_SUBJECT_SUFFIX_PATTERN.test(
      eventSubject.slice(timezoneIndex + 1),
    )
  );
};

const isGoogleCalendarRsvpSubject = (subject: string): boolean =>
  GOOGLE_CALENDAR_RSVP_SUBJECT_PREFIXES.some((prefix) =>
    subject.startsWith(prefix),
  ) && hasGoogleCalendarEventSubjectStructure(subject);

const hasGoogleCalendarJapaneseRsvpSubjectStructure = (
  subject: string,
): boolean =>
  subject.length <= INBOUND_CALENDAR_SUBJECT_MAX_CHARACTERS &&
  GOOGLE_CALENDAR_JAPANESE_RSVP_SUBJECT_STRUCTURE_PATTERN.test(subject);

const isGoogleCalendarJapaneseRsvpSubject = (subject: string): boolean =>
  GOOGLE_CALENDAR_JAPANESE_RSVP_SUBJECT_PREFIXES.some((prefix) =>
    subject.startsWith(prefix),
  ) && hasGoogleCalendarJapaneseRsvpSubjectStructure(subject);

export const isCalendarNotificationInboundMessage = (
  message: InboundMessage,
): boolean => {
  const senderDomain = message.senderAddress
    .slice(message.senderAddress.lastIndexOf('@') + 1)
    .toLowerCase();
  const isCalendarSender =
    CALENDAR_NOTIFICATION_SENDER_DOMAINS.includes(senderDomain);
  const hasCalendarSubjectPrefix = CALENDAR_NOTIFICATION_SUBJECT_PREFIXES.some(
    (prefix) => message.subject.startsWith(prefix),
  );
  return (
    message.channel === 'gmail' &&
    (isCalendarSender ||
      isGoogleCalendarRsvpSubject(message.subject) ||
      isGoogleCalendarJapaneseRsvpSubject(message.subject) ||
      (hasCalendarSubjectPrefix &&
        hasGoogleCalendarEventSubjectStructure(message.subject)))
  );
};
