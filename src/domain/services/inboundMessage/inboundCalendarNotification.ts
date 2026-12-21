import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

const CALENDAR_NOTIFICATION_SENDER_DOMAINS: readonly string[] = [
  'calendar.google.com',
  'notifications.google.com',
];
const CALENDAR_NOTIFICATION_SENDER_LOCAL_PART = 'calendar-notification';
const CALENDAR_NOTIFICATION_SUBJECT_PREFIXES = [
  'Updated invitation',
  'New invitation',
  'Invitation: ',
  'Canceled event',
  '更新された招待',
  '招待状',
  'キャンセルされた予定',
  '招待: ',
  '招待 - 更新: ',
  '予定のキャンセル: ',
  'Accepted: ',
  'Declined: ',
  'Tentatively accepted: ',
  '承諾:',
  '辞退:',
  '仮承諾:',
] as const;
const GOOGLE_CALENDAR_RSVP_SUBJECT_PREFIXES = [
  'Accepted: ',
  'Declined: ',
  'Tentatively accepted: ',
] as const;
const INBOUND_CALENDAR_SUBJECT_MAX_CHARACTERS = 1000;
const GOOGLE_CALENDAR_EVENT_SUBJECT_SUFFIX_PATTERN =
  /^\(GMT[+-]\d{1,2}(:\d{2})?\) \([^()]+\)$/;

const isGoogleCalendarRsvpSubject = (subject: string): boolean => {
  if (subject.length > INBOUND_CALENDAR_SUBJECT_MAX_CHARACTERS) return false;
  if (
    !GOOGLE_CALENDAR_RSVP_SUBJECT_PREFIXES.some((prefix) =>
      subject.startsWith(prefix),
    )
  )
    return false;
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

export const isCalendarNotificationInboundMessage = (
  message: InboundMessage,
): boolean => {
  const isCalendarSender = (address: string): boolean => {
    const normalizedAddress = address.toLowerCase();
    const separatorIndex = normalizedAddress.lastIndexOf('@');
    const localPart = normalizedAddress.slice(0, separatorIndex);
    const domain = normalizedAddress.slice(separatorIndex + 1);
    return (
      CALENDAR_NOTIFICATION_SENDER_DOMAINS.includes(domain) ||
      (domain === 'google.com' &&
        localPart === CALENDAR_NOTIFICATION_SENDER_LOCAL_PART)
    );
  };
  const isCalendarFromAddress = isCalendarSender(message.senderAddress);
  const isCalendarSenderHeader =
    message.senderHeaderAddress !== undefined &&
    isCalendarSender(message.senderHeaderAddress);
  const hasCalendarSubjectPrefix = CALENDAR_NOTIFICATION_SUBJECT_PREFIXES.some(
    (prefix) => message.subject.startsWith(prefix),
  );
  return (
    message.channel === 'gmail' &&
    (isCalendarFromAddress ||
      (isCalendarSenderHeader &&
        (hasCalendarSubjectPrefix ||
          isGoogleCalendarRsvpSubject(message.subject))))
  );
};
