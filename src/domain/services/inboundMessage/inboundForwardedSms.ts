import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export type ForwardedSmsMessageFields = Pick<
  InboundMessage,
  'channel' | 'subject' | 'body'
>;

const SMS_SUBJECT_ORIGIN_PATTERN = /^SMS from (.+)$/;
const SMS_BODY_ORIGIN_PATTERN = /^From:\s*(.+)$/;

const firstNonEmptyLineOf = (text: string): string =>
  text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';

export const forwardedSmsOriginOf = (
  message: ForwardedSmsMessageFields,
): string | null => {
  if (message.channel !== 'gmail') return null;
  const subjectOrigin =
    message.subject.trim().match(SMS_SUBJECT_ORIGIN_PATTERN)?.[1]?.trim() ?? '';
  if (subjectOrigin === '') return null;
  const bodyOrigin =
    firstNonEmptyLineOf(message.body)
      .trim()
      .match(SMS_BODY_ORIGIN_PATTERN)?.[1]
      ?.trim() ?? '';
  return bodyOrigin.toLowerCase() === subjectOrigin.toLowerCase()
    ? subjectOrigin
    : null;
};

export const withForwardedSmsOrigin = (
  message: InboundMessage,
  ownMailboxAddresses: readonly string[],
): InboundMessage => {
  const origin = forwardedSmsOriginOf(message);
  if (origin === null) return message;
  const sender = message.senderAddress.trim().toLowerCase();
  const isOwnMailboxSender = ownMailboxAddresses.some(
    (ownMailboxAddress) => ownMailboxAddress.trim().toLowerCase() === sender,
  );
  if (!isOwnMailboxSender) return message;
  return {
    ...message,
    senderAddress: origin,
    senderDisplayName: null,
    forwardedSmsOrigin: origin,
  };
};
