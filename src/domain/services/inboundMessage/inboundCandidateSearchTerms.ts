import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export type InboundCandidateSearchTerms = {
  conversationId: string | null;
  spaceId: string | null;
  phoneNumbers: string[];
  senderAddress: string | null;
  senderDisplayName: string | null;
};

const spaceIdOf = (conversationId: string): string | null => {
  const match = /^(spaces\/[^/]+)(?:\/threads\/[^/]+)?$/.exec(conversationId);
  return match?.[1] ?? null;
};

const phoneNumbersOf = (message: InboundMessage): string[] => {
  const candidates = message.subject.match(
    /(?<!\d)(?:\+81[\s()-]*[1-9](?:[\s()-]*\d){9}|0(?:[\s()-]*\d){9,10})(?!\d)/g,
  );
  if (candidates === null) return [];
  const phoneNumbers: string[] = [];
  for (const candidate of candidates) {
    const digits = candidate.replace(/\D/g, '');
    const normalized = digits.startsWith('81') ? `0${digits.slice(2)}` : digits;
    if (!/^0\d{9,10}$/.test(normalized) || phoneNumbers.includes(normalized))
      continue;
    phoneNumbers.push(normalized);
    if (phoneNumbers.length === 3) break;
  }
  return phoneNumbers;
};

export const candidateSearchTermsOf = (
  message: InboundMessage,
): InboundCandidateSearchTerms => {
  const senderDisplayName = message.senderDisplayName?.trim() ?? '';
  return {
    conversationId:
      message.conversationId === '' ? null : message.conversationId,
    spaceId: spaceIdOf(message.conversationId),
    phoneNumbers: phoneNumbersOf(message),
    senderAddress: message.senderAddress === '' ? null : message.senderAddress,
    senderDisplayName:
      senderDisplayName.length < 2 ||
      senderDisplayName === message.senderAddress
        ? null
        : senderDisplayName,
  };
};
