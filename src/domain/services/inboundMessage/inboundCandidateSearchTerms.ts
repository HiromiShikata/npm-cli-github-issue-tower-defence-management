import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export type InboundCandidateSearchTerms = {
  conversationId: string | null;
  counterpartyTerm: string | null;
  extraTerm: string | null;
};

export const trackerKeyOf = (message: InboundMessage): string | null =>
  message.subject.match(/\[([A-Z][A-Z0-9_]*-[0-9]+)\]/)?.[1] ?? null;

export const firstPhoneNumberOf = (message: InboundMessage): string | null => {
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

export const callerPhoneNumberSearchTermOf = (
  message: InboundMessage,
): string | null =>
  isCallNoticeInboundMessage(message) ? firstPhoneNumberOf(message) : null;

export const isCallNoticeInboundMessage = (message: InboundMessage): boolean =>
  message.channel !== 'chat' &&
  firstPhoneNumberOf(message) !== null &&
  /(?:着信|留守電)/.test(message.subject);

const CALL_NOTICE_FOOTER_LINE_PATTERN =
  /^[ \t]*(?:-{3,}|上記はスマート留守電)/m;

export const callNoticeTranscriptOf = (message: InboundMessage): string => {
  const footerIndex = message.body.search(CALL_NOTICE_FOOTER_LINE_PATTERN);
  return footerIndex === -1
    ? message.body
    : message.body.slice(0, footerIndex).trimEnd();
};

const NUMERIC_PLATFORM_IDENTIFIER_TERMS_MAX_PER_MESSAGE = 3;

const LABELED_PLATFORM_IDENTIFIER_PATTERN =
  /(?<![A-Za-z])(トークルーム|取引|注文|案件|予約|申込|受付|会話|application(?:[\s_-]*number)?|talk[\s_-]*room|transaction|order|reservation|booking|ID|番号|#)(?:[\s_-]*No\.?)?[\s:：#_-]*(?<!\d)((?:[A-Za-z]{1,3}\d{5,16}|\d{6,16}))(?!\d)/gi;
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

const CASE_NUMBER_PATTERN =
  /(?<!\d)(?:案件|交渉)\s*(?:No\.?|番号)\s*[:：#_-]*\s*(\d{5,16})(?!\d)/gi;
const NEGOTIATION_ID_PATTERN = /[?&]negotiationId=(\d{5,16})(?!\d)/g;

export const caseNumberSearchTermsOf = (message: InboundMessage): string[] => {
  const text = `${message.subject}\n${message.body}`;
  return [
    ...new Set([
      ...platformIdentifierTermsOf(message),
      ...[...text.matchAll(CASE_NUMBER_PATTERN)].map((match) => match[1]),
      ...[...text.matchAll(NEGOTIATION_ID_PATTERN)].map((match) => match[1]),
    ]),
  ];
};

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

const expandedCorporateNameOf = (displayName: string): string =>
  displayName
    .replace(/\(株\)|（株）|㈱/g, '株式会社')
    .replace(/\(有\)|（有）|㈲/g, '有限会社')
    .replace(/\(同\)|（同）/g, '合同会社');

export const senderFollowUpSearchTermsOf = (
  message: InboundMessage,
): string[] => {
  if (message.channel !== 'gmail' || message.forwardedSmsOrigin !== undefined)
    return [];
  const terms =
    message.senderAddress.trim() === '' ? [] : [message.senderAddress];
  const displayName = senderDisplayNameOf(message);
  if (displayName !== null) {
    const expandedName = expandedCorporateNameOf(displayName);
    terms.push(expandedName, expandedName.replace(/\s+/g, ''));
  }
  return [...new Set(terms)];
};

const subjectCounterpartyTermTextOf = (message: InboundMessage): string => {
  const prefix = message.subject.match(/^(?:【([^】]*)】|\[([^\]]*)\])/);
  const parenthesizedOrganisation = message.subject.match(
    /様(?:（([^）]*)）|\(([^)]*)\))/,
  );
  return (
    prefix === null
      ? (parenthesizedOrganisation?.[1] ?? parenthesizedOrganisation?.[2] ?? '')
      : (prefix[1] ?? prefix[2] ?? '')
  ).trim();
};

const CORPORATE_NAME_PATTERN = /(?:株式会社|合同会社|有限会社)/;
const ROLE_OR_ADDRESSEE_NAME_PATTERN =
  /(?:者|員|客|先|局|皆|みな|当|長|師|主|係|側|社|店|ユーザー|ゲスト|運営|先生|管理人|代理人|本人|担当|オーナー|スタッフ|アドミン|マネージャー|サポート|チーム|センター|デスク|アドバイザー|エージェント|パートナー|メンバー|クライアント)$/;

const namedSubjectCounterpartyTermOf = (term: string): string | null => {
  const normalized = term.trim();
  if (normalized.length < 2) return null;
  const name = normalized
    .slice(normalized.lastIndexOf('の') + 1)
    .replace(/様$/, '');
  if (CORPORATE_NAME_PATTERN.test(name)) return name;
  if (
    name.length < 2 ||
    name === 'たく' ||
    ROLE_OR_ADDRESSEE_NAME_PATTERN.test(name)
  )
    return null;
  return name;
};

export const namedSubjectCounterpartyTermsOf = (
  message: InboundMessage,
): string[] => {
  const terms: string[] = [];
  const addTerm = (term: string): void => {
    const normalized = namedSubjectCounterpartyTermOf(term);
    if (normalized !== null && !terms.includes(normalized))
      terms.push(normalized);
  };
  const subject = message.subject;
  const leadingBracket = subject.match(/^(?:【([^】]*)】|\[([^\]]*)\])/);
  const bracketTerm = (leadingBracket?.[1] ?? leadingBracket?.[2] ?? '').trim();
  if (
    CORPORATE_NAME_PATTERN.test(bracketTerm) &&
    !/(?:様|御中)$/.test(bracketTerm)
  )
    addTerm(bracketTerm);

  for (const match of subject.matchAll(
    /([^\s【】[\]「」()（）]+?)\s*(?:さん|様|氏)\s*(?:から|より)/g,
  )) {
    addTerm(match[1]);
  }
  for (const match of subject.matchAll(
    /((?:[^\s【】[\]「」()（）]*?(?:株式会社|合同会社|有限会社)[^\s【】[\]「」()（）]*))\s*(?:様\s*)?(?:から|より)/g,
  )) {
    addTerm(match[1]);
  }
  for (const match of subject.matchAll(/様\s*[（(]([^）)]*)[）)]/g)) {
    if (CORPORATE_NAME_PATTERN.test(match[1])) addTerm(match[1]);
  }
  return terms;
};

const counterpartyTermOf = (message: InboundMessage): string | null => {
  const term = subjectCounterpartyTermTextOf(message);
  if (term === '' || term.length < 4) return null;
  if (/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(term)) return null;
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

const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.co.jp',
  'yahoo.com',
  'outlook.com',
  'outlook.jp',
  'hotmail.com',
  'hotmail.co.jp',
  'live.com',
  'live.jp',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'nifty.com',
  'biglobe.ne.jp',
  'ocn.ne.jp',
  'docomo.ne.jp',
  'ezweb.ne.jp',
  'softbank.ne.jp',
]);

const NOTIFICATION_PLATFORM_DOMAINS: readonly string[] = [
  'amazon.co.jp',
  'amazon.com',
  'rakuten.co.jp',
  'github.com',
  'google.com',
  'slack.com',
  'line.me',
  'linkedin.com',
  'facebook.com',
  'x.com',
  'notion.so',
];

const isSameOrSubdomainOf = (domain: string, parent: string): boolean =>
  domain === parent || domain.endsWith(`.${parent}`);

export const domainOfAddress = (address: string): string | null => {
  const atIndex = address.lastIndexOf('@');
  if (atIndex < 0) return null;
  const domain = address
    .slice(atIndex + 1)
    .trim()
    .toLowerCase();
  return domain === '' ? null : domain;
};

export const isOwnDomainSenderOf = (
  message: InboundMessage,
  ownDomains: readonly string[],
): boolean => {
  const domain = domainOfAddress(message.senderAddress);
  return (
    domain !== null &&
    ownDomains.some((own) => isSameOrSubdomainOf(domain, own.toLowerCase()))
  );
};

export const isNotificationPlatformSenderOf = (
  message: InboundMessage,
  configuredPlatformDomains: readonly string[] = [],
): boolean => {
  const domain = domainOfAddress(message.senderAddress);
  return (
    domain !== null &&
    [...NOTIFICATION_PLATFORM_DOMAINS, ...configuredPlatformDomains].some(
      (platform) => isSameOrSubdomainOf(domain, platform),
    )
  );
};

export const counterpartyDomainSearchTermOf = (
  message: InboundMessage,
  ownDomains: readonly string[] = [],
  configuredPlatformDomains: readonly string[] = [],
): string | null => {
  if (message.channel !== 'gmail') return null;
  const domain = domainOfAddress(message.senderAddress);
  if (domain === null || FREE_MAIL_DOMAINS.has(domain)) return null;
  if (
    [...NOTIFICATION_PLATFORM_DOMAINS, ...configuredPlatformDomains].some(
      (platform) => isSameOrSubdomainOf(domain, platform),
    )
  )
    return null;
  if (ownDomains.some((own) => isSameOrSubdomainOf(domain, own.toLowerCase())))
    return null;
  return domain;
};
