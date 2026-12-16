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
  '更新された招待',
  '招待状',
  'キャンセルされた予定',
] as const;

export const isCalendarNotificationInboundMessage = (
  message: InboundMessage,
): boolean => {
  const senderDomain = message.senderAddress
    .slice(message.senderAddress.lastIndexOf('@') + 1)
    .toLowerCase();
  return (
    message.channel === 'gmail' &&
    (CALENDAR_NOTIFICATION_SENDER_DOMAINS.includes(senderDomain) ||
      CALENDAR_NOTIFICATION_SUBJECT_PREFIXES.some((prefix) =>
        message.subject.startsWith(prefix),
      ))
  );
};
