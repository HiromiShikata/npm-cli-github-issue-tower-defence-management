import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const originalMessageIdOfDeliveryFailure = (
  body: string,
): string | null => {
  const match = body.match(
    /^\s*message-id\s*:\s*<([A-Za-z0-9._+=%/-]+@[A-Za-z0-9.-]+)>/im,
  );
  if (match === null) return null;
  return match[1];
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
