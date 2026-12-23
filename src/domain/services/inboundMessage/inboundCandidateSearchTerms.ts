import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export type InboundCandidateSearchTerms = {
  conversationId: string | null;
  counterpartyTerm: string | null;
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

export const isCallNoticeInboundMessage = (message: InboundMessage): boolean =>
  message.channel !== 'chat' &&
  firstPhoneNumberOf(message) !== null &&
  /(?:着信|留守電)/.test(message.subject);

const NUMERIC_PLATFORM_IDENTIFIER_TERMS_MAX_PER_MESSAGE = 3;

const LABELED_PLATFORM_IDENTIFIER_PATTERN =
  /(?<![A-Za-z])(トークルーム|取引|注文|案件|予約|申込|受付|会話|application(?:[\s_-]*number)?|talk[\s_-]*room|transaction|order|reservation|booking|ID|番号|#)(?:[\s_-]*No\.?)?[\s:：#_-]*(?<!\d)((?:[A-Za-z]{1,3}\d{5,16}|\d{6,16}))(?!\d)/gi;
const COLOUR_CODE_TERM_PATTERN = /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
const PLATFORM_URL_PATTERN = /https?:\/\/[^\s<>"')\]\u0080-\uFFFF]+/g;
const PLATFORM_URL_NUMERIC_SEGMENT_PATTERN = /^\d{6,16}$/;
const PHONE_NUMBER_LIKE_PATTERN = /^0\d{9,10}$/;

export const labeledPlatformIdentifiersOf = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(LABELED_PLATFORM_IDENTIFIER_PATTERN)].map(
      (match) => match[2],
    ),
  ),
];

const isColourCodeMentionAt = (
  text: string,
  start: number,
  term: string,
): boolean => {
  if (!COLOUR_CODE_TERM_PATTERN.test(term) || text[start] !== '#') return false;
  const lineStart = text.lastIndexOf('\n', start) + 1;
  const lineEnd = text.indexOf('\n', start);
  const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
  const escapedTerm = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const colour = `#${escapedTerm}${term.length === 6 ? '(?:[0-9a-f]{2})?' : ''}`;
  const declaration = new RegExp(
    `(?:color|background|border|fill|stroke|colour\\s+reference|色|カラー)\\s*[:：]\\s*${colour}(?![A-Za-z0-9])`,
    'i',
  );
  if (declaration.test(line)) return true;
  const occurrence = new RegExp(`${colour}(?![A-Za-z0-9])`, 'i');
  const cell = line
    .split('|')
    .some((part) =>
      new RegExp(`^\\s*\\x60?${colour}\\x60?\\s*$`, 'i').test(part),
    );
  if (cell) return true;
  const before = text.slice(Math.max(0, start - 1), start);
  const after = text.slice(start + 1 + term.length);
  return (
    before === '`' &&
    after.startsWith('`') &&
    occurrence.test(text.slice(start))
  );
};

const isTrackerUrlAt = (text: string, start: number, end: number): boolean =>
  [...text.matchAll(PLATFORM_URL_PATTERN)].some((match) => {
    const urlStart = match.index ?? 0;
    return (
      urlStart <= start &&
      start < urlStart + match[0].length &&
      end <= urlStart + match[0].length &&
      /^https:\/\/github\.com\//i.test(match[0])
    );
  });

export const textDoesNotHoldIdentifier = (
  text: string,
  term: string,
): boolean => {
  const escapedTerm = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const occurrences = [...text.matchAll(new RegExp(escapedTerm, 'gi'))];
  return (
    occurrences.length > 0 &&
    occurrences.every((match) => {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      return (
        isTrackerUrlAt(text, start, end) ||
        (text[start - 1] === '#' &&
          isColourCodeMentionAt(text, start - 1, term))
      );
    })
  );
};

export type LabeledPlatformIdentifierPair = {
  label: string;
  code: string;
};

export const labeledPlatformIdentifierPairsOf = (
  text: string,
): LabeledPlatformIdentifierPair[] =>
  [...text.matchAll(LABELED_PLATFORM_IDENTIFIER_PATTERN)].map((match) => ({
    label: match[1],
    code: match[2],
  }));

const urlPlatformIdentifiersOf = (text: string): string[] =>
  (text.match(PLATFORM_URL_PATTERN) ?? []).flatMap((url) =>
    url
      .replace(/[?#].*$/, '')
      .split('/')
      .filter((segment) => PLATFORM_URL_NUMERIC_SEGMENT_PATTERN.test(segment)),
  );

const platformIdentifierTermsInTextOf = (text: string): string[] => {
  const labeledIdentifiers = labeledPlatformIdentifiersOf(text).filter(
    (identifier) => !PHONE_NUMBER_LIKE_PATTERN.test(identifier),
  );
  const numericIdentifiers = [
    ...new Set(
      [
        ...labeledIdentifiers.filter((identifier) => /^\d+$/.test(identifier)),
        ...urlPlatformIdentifiersOf(text),
      ].filter((identifier) => !PHONE_NUMBER_LIKE_PATTERN.test(identifier)),
    ),
  ].slice(0, NUMERIC_PLATFORM_IDENTIFIER_TERMS_MAX_PER_MESSAGE);
  return [
    ...new Set(
      labeledIdentifiers.filter((identifier) => /[A-Za-z]/.test(identifier)),
    ),
    ...new Set(numericIdentifiers),
  ];
};

export const platformIdentifierTermsOf = (message: InboundMessage): string[] =>
  platformIdentifierTermsInTextOf(`${message.subject}\n${message.body}`);

export const subjectPlatformIdentifierTermsOf = (
  message: InboundMessage,
): string[] => platformIdentifierTermsInTextOf(message.subject);

const senderDisplayNameOf = (message: InboundMessage): string | null => {
  const senderDisplayName = message.senderDisplayName?.trim() ?? '';
  return senderDisplayName.length < 2 ||
    senderDisplayName === message.senderAddress
    ? null
    : senderDisplayName;
};

const counterpartyTermOf = (message: InboundMessage): string | null => {
  const prefix = message.subject.match(/^(?:【([^】]*)】|\[([^\]]*)\])/);
  const parenthesizedOrganisation = message.subject.match(
    /様(?:（([^）]*)）|\(([^)]*)\))/,
  );
  const rawTerm =
    prefix === null
      ? (parenthesizedOrganisation?.[1] ?? parenthesizedOrganisation?.[2] ?? '')
      : (prefix[1] ?? prefix[2] ?? '');
  const term = rawTerm.trim();
  if (term === '' || term.length < 4 || /^[A-Z][A-Z0-9_]*-[0-9]+$/.test(term))
    return null;
  return term;
};

export const candidateSearchTermsOf = (
  message: InboundMessage,
): InboundCandidateSearchTerms => ({
  conversationId: message.conversationId === '' ? null : message.conversationId,
  counterpartyTerm: counterpartyTermOf(message),
  extraTerm:
    message.channel === 'chat'
      ? senderDisplayNameOf(message)
      : firstPhoneNumberOf(message),
});
