import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export type InboundCandidateSearchTerms = {
  conversationId: string | null;
  senderAddress: string | null;
  extraTerm: string | null;
};

export const trackerKeyOf = (message: InboundMessage): string | null =>
  message.subject.match(/\[([A-Z][A-Z0-9_]*-[0-9]+)\]/)?.[1] ?? null;

const firstPhoneNumberOf = (message: InboundMessage): string | null => {
  const candidates = message.subject.match(
    /(?<!\d)(?:\+81[\s()-]*[1-9](?:[\s()-]*\d){9}|0(?:[\s()-]*\d){9,10})(?!\d)/g,
  );
  if (candidates === null) return null;
  for (const candidate of candidates) {
    const digits = candidate.replace(/\D/g, '');
    const normalized = digits.startsWith('81') ? `0${digits.slice(2)}` : digits;
    if (/^0\d{9,10}$/.test(normalized)) return normalized;
  }
  return null;
};

const senderDisplayNameOf = (message: InboundMessage): string | null => {
  const senderDisplayName = message.senderDisplayName?.trim() ?? '';
  return senderDisplayName.length < 2 ||
    senderDisplayName === message.senderAddress
    ? null
    : senderDisplayName;
};

export const candidateSearchTermsOf = (
  message: InboundMessage,
): InboundCandidateSearchTerms => ({
  conversationId: message.conversationId === '' ? null : message.conversationId,
  senderAddress: message.senderAddress === '' ? null : message.senderAddress,
  extraTerm:
    message.channel === 'chat'
      ? senderDisplayNameOf(message)
      : firstPhoneNumberOf(message),
});
