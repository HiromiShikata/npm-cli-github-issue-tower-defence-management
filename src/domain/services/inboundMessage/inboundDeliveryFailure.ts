import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const originalMessageIdOfDeliveryFailure = (
  body: string,
): string | null => {
  const match = body.match(/^\s*message-id\s*:\s*<([^>]*)>/im);
  if (match === null) return null;
  const messageId = match[1].trim();
  return messageId === '' ? null : messageId;
};

export const isDeliveryFailureInboundMessage = (
  message: InboundMessage,
): boolean => {
  if (message.channel !== 'gmail' || message.senderAddress === '') return false;
  const localPart = message.senderAddress.split('@')[0];
  return (
    localPart.toLowerCase() === 'mailer-daemon' ||
    localPart.toLowerCase() === 'postmaster'
  );
};
