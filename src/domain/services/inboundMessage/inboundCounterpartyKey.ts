import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundTaskText } from '../../entities/inboundMessage/InboundTaskText';
import type { CounterpartySendRecordRank } from '../../entities/inboundMessage/InboundMessage';
import type { InboundCounterpartyKeyRules } from '../../entities/inboundMessage/InboundCounterpartyKeyRules';
import {
  firstPhoneNumberOf,
  isCallNoticeInboundMessage,
} from './inboundCandidateSearchTerms';
import { forwardedSmsOriginOf } from './inboundForwardedSms';

export type CounterpartyKey =
  | { kind: 'emailAddress'; value: string }
  | { kind: 'emailDomain'; value: string }
  | { kind: 'platformDealNumber'; value: string }
  | { kind: 'dealCode'; value: string }
  | { kind: 'platformRoomId'; value: string }
  | { kind: 'callerPhoneNumber'; value: string }
  | { kind: 'companyName'; value: string }
  | { kind: 'smsOrigin'; value: string };
export type RecordedCounterpartyKey = {
  key: CounterpartyKey;
  recordedAtIso: string;
  sentAtIso?: string;
  commentCreatedAtIso?: string;
  recipientAddress?: string;
};
export type CounterpartyReply = {
  key: CounterpartyKey;
  repliedAtIso: string;
};
export type CounterpartyRecordTask = {
  issueUrl: string;
  title?: string;
  body?: string;
  recordedCounterpartyKeys?: readonly RecordedCounterpartyKey[];
  replies?: readonly CounterpartyReply[];
  labels?: string[];
};
export type { CounterpartySendRecordRank };
export type CounterpartyRecordCandidate = {
  issueUrl: string;
  sendRecordRank: CounterpartySendRecordRank;
};

export const PUBLIC_WEBMAIL_DOMAINS: readonly string[] = [
  'gmail.com',
  'googlemail.com',
  'yahoo.co.jp',
  'yahoo.com',
  'outlook.jp',
  'outlook.com',
  'hotmail.com',
  'hotmail.co.jp',
  'live.jp',
  'live.com',
  'icloud.com',
  'me.com',
  'docomo.ne.jp',
  'ezweb.ne.jp',
  'softbank.ne.jp',
  'nifty.com',
  'biglobe.ne.jp',
  'ocn.ne.jp',
  'so-net.ne.jp',
  'au.com',
  'aol.com',
  'protonmail.com',
];
export const SERVICE_DOMAINS: readonly string[] = [
  'github.com',
  'google.com',
  'amazon.com',
  'amazonses.com',
  'microsoft.com',
  'slack.com',
  'zoom.us',
  'line.me',
  'facebookmail.com',
  'linkedin.com',
];

const excludedDomain = (
  domain: string,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): boolean => {
  const excluded = new Set(
    [
      ...PUBLIC_WEBMAIL_DOMAINS,
      ...SERVICE_DOMAINS,
      ...rules.serviceDomains,
      ...rules.portalRelayDomains,
      ...ownDomains,
    ].map((value) => value.toLowerCase()),
  );
  return excluded.has(domain.toLowerCase());
};
const domainKey = (
  domain: string,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyKey | null => {
  const value = domain.toLowerCase();
  return excludedDomain(value, ownDomains, rules)
    ? null
    : { kind: 'emailDomain', value };
};
const addKey = (keys: CounterpartyKey[], key: CounterpartyKey | null): void => {
  if (
    key !== null &&
    !keys.some(
      (existing) => existing.kind === key.kind && existing.value === key.value,
    )
  )
    keys.push(key);
};

const withGlobalFlag = (pattern: RegExp): RegExp =>
  new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
  );

const roleSenderPrefixes = [
  'info',
  'noreply',
  'no-reply',
  'no_reply',
  'donotreply',
  'marketing',
  'newsletter',
  'notification',
  'notice',
  'contact',
  'system',
  'token',
  'accounting',
  'support',
];

export const isRoleSenderAddress = (address: string): boolean => {
  const localPart = address.match(/^([^@\s]+)@/)?.[1]?.toLowerCase() ?? '';
  return roleSenderPrefixes.some(
    (prefix) =>
      localPart === prefix ||
      new RegExp(`^${prefix.replace('-', '\\-')}[-_.+]`).test(localPart),
  );
};

export const isBulkSenderMessage = (message: InboundMessage): boolean =>
  message.hasSenderUnsubscribeHeader === true;

const automaticSenderLocalParts = [
  'mailer-daemon',
  'postmaster',
  'noreply',
  'no-reply',
  'no_reply',
  'donotreply',
  'notification',
  'notifications',
  'notice',
  'newsletter',
  'system',
  'token',
];

export const isAutomaticSenderAddress = (address: string): boolean => {
  const localPart = address.match(/^([^@\s]+)@/)?.[1]?.toLowerCase() ?? '';
  return automaticSenderLocalParts.some(
    (part) =>
      localPart === part ||
      new RegExp(`^${part.replace('-', '\\-')}[-_.+]`).test(localPart),
  );
};

export const isRelayedSenderMessage = (message: InboundMessage): boolean =>
  /\s+via\s+.+/i.test(message.senderDisplayName ?? '');

const isExcludedSenderDomain = (
  domain: string,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): boolean =>
  ownDomains.some(
    (ownDomain) => ownDomain.toLowerCase() === domain.toLowerCase(),
  ) ||
  [...SERVICE_DOMAINS, ...rules.serviceDomains].some(
    (serviceDomain) => serviceDomain === domain.toLowerCase(),
  ) ||
  rules.portalRelayDomains.some(
    (portalDomain) => portalDomain === domain.toLowerCase(),
  );

export const counterpartyKeysOfInboundMessage = (
  message: InboundMessage,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyKey[] => {
  if (message.channel !== 'gmail') return [];
  const keys: CounterpartyKey[] = [];
  if (message.forwardedSmsOrigin !== undefined)
    addKey(keys, {
      kind: 'smsOrigin',
      value: message.forwardedSmsOrigin,
    });
  if (!message.isSentByMailbox) {
    const domain = message.senderAddress.match(/^[^@\s]+@([^@\s]+)$/)?.[1];
    const isRoleSender = isRoleSenderAddress(message.senderAddress);
    const isBulkSender = isBulkSenderMessage(message);
    const isAutomaticSender = isAutomaticSenderAddress(message.senderAddress);
    const isRelayedSender = isRelayedSenderMessage(message);
    if (
      domain !== undefined &&
      !isBulkSender &&
      !isAutomaticSender &&
      !isRelayedSender
    ) {
      const isOwnDomain = ownDomains.some(
        (ownDomain) => ownDomain.toLowerCase() === domain.toLowerCase(),
      );
      const isServiceDomain = [
        ...SERVICE_DOMAINS,
        ...rules.serviceDomains,
      ].some((serviceDomain) => serviceDomain === domain.toLowerCase());
      const isPortalRelayDomain = rules.portalRelayDomains.some(
        (portalDomain) => portalDomain === domain.toLowerCase(),
      );
      const isFreeMailDomain = PUBLIC_WEBMAIL_DOMAINS.some(
        (freeMailDomain) => freeMailDomain === domain.toLowerCase(),
      );
      if (!isOwnDomain && !isServiceDomain && !isPortalRelayDomain) {
        if (
          (!isRoleSender || message.threadHeaders === 'replyHeader') &&
          (isRoleSender || isFreeMailDomain)
        )
          addKey(keys, {
            kind: 'emailAddress',
            value: message.senderAddress.toLowerCase(),
          });
        else if (!isRoleSender)
          addKey(keys, domainKey(domain, ownDomains, rules));
      }
    }
    if (
      domain !== undefined &&
      rules.portalRelayDomains.includes(domain.toLowerCase())
    )
      addKey(keys, portalRelayCompanyNameOf(message.subject));
  }
  for (const pattern of rules.dealNumberSubjectPatterns) {
    const deal = pattern.exec(message.subject);
    pattern.lastIndex = 0;
    if (deal !== null) {
      addKey(keys, { kind: 'platformDealNumber', value: deal[1] });
      break;
    }
  }
  if (!message.isSentByMailbox && rules.dealCodePattern !== null)
    for (const match of message.subject.matchAll(
      withGlobalFlag(rules.dealCodePattern),
    ))
      addKey(keys, { kind: 'dealCode', value: match[0] });
  const roomNotice =
    rules.platformRoomNoticeSubjectPattern !== null &&
    withGlobalFlag(rules.platformRoomNoticeSubjectPattern).test(
      message.subject,
    );
  if (roomNotice && rules.platformRoomIdBodyPattern !== null) {
    for (const match of message.body.matchAll(
      withGlobalFlag(rules.platformRoomIdBodyPattern),
    ))
      addKey(keys, { kind: 'platformRoomId', value: match[1] });
  }
  if (isCallNoticeInboundMessage(message)) {
    const phone = firstPhoneNumberOf(message);
    if (phone !== null)
      addKey(keys, { kind: 'callerPhoneNumber', value: phone });
    const companyName = callNoticeCompanyNameOf(message.body);
    if (companyName !== null)
      addKey(keys, { kind: 'companyName', value: companyName });
  }
  const subjectCompanyNames = new Set<string>();
  for (const pattern of [COMPANY_NAME_PATTERN, BARE_COMPANY_NAME_PATTERN])
    for (const match of message.subject.matchAll(pattern)) {
      const companyName = normalizedCompanyName(match[1]);
      if (
        companyName !== null &&
        match.index !== undefined &&
        !companyNameIsPersonSuffix(
          message.subject,
          match.index,
          match.index + match[0].length,
        )
      )
        subjectCompanyNames.add(companyName);
    }
  const addressedCompanyNames = salutationCompanyNamesOf(message.body);
  for (const companyName of subjectCompanyNames)
    if (!addressedCompanyNames.has(companyName))
      addKey(keys, { kind: 'companyName', value: companyName });
  return keys;
};

const COMPANY_NAME_PATTERN =
  /(?:株式会社|有限会社|合同会社)\s*([^\s、。,，()（）「」『』【】[\]/:：]+?)(?=の|と|で|に|が|を|は|も|から|より|です|様|さん|御中|宛|へ|[\s、。,，()（）「」『』【】[\]/:：]|$)/g;

const normalizedCompanyName = (raw: string): string | null => {
  const value = raw
    .normalize('NFKC')
    .replace(/\s/g, '')
    .replace(/^(?:株式会社|有限会社)/, '')
    .replace(/(?:株式会社|有限会社)$/, '');
  return value.length > 0 && !value.startsWith('の') && !isHonorific(value)
    ? value
    : null;
};

const isHonorific = (value: string): boolean =>
  /^(?:様|御中|さま|殿|さん|氏|ご担当者)$/.test(value);

const SALUTATION_COMPANY_NAME_PATTERN =
  /([^\s、。,，()（）「」『』【】:：]{2,30}(?:株式会社|有限会社|合同会社))/g;
const salutationCompanyNamesOf = (body: string): Set<string> => {
  const lines = body.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0 || /^\s*[>＞]/.test(lines[0])) return new Set();
  const salutationLines: string[] = [];
  for (const line of lines.slice(0, 4)) {
    if (/^\s*[>＞]/.test(line)) return new Set();
    salutationLines.push(line);
    if (/(?:様|御中|さま|殿|各位)[\s。、,，.!！?？)]*$/.test(line)) break;
  }
  if (
    salutationLines.length === 0 ||
    !/(?:様|御中|さま|殿|各位)[\s。、,，.!！?？)]*$/.test(
      salutationLines[salutationLines.length - 1],
    )
  )
    return new Set();
  const names = new Set<string>();
  const salutation = salutationLines.join('\n');
  for (const match of salutation.matchAll(SALUTATION_COMPANY_NAME_PATTERN)) {
    const name = normalizedCompanyName(match[1]);
    if (name !== null) names.add(name);
  }
  for (const match of salutation.matchAll(COMPANY_NAME_PATTERN)) {
    const name = normalizedCompanyName(match[1]);
    if (name !== null) names.add(name);
  }
  return names;
};

const portalRelayCompanyNameOf = (subject: string): CounterpartyKey | null => {
  const afterClosingBracket = subject.slice(subject.lastIndexOf('】') + 1);
  const beforeInquiry = afterClosingBracket.split('からの')[0];
  const withoutParenthesisedText = beforeInquiry.replace(
    /（[^）]*）|\([^)]*\)/g,
    '',
  );
  const companyName = withoutParenthesisedText.trim();
  const value = companyName === '' ? null : normalizedCompanyName(companyName);
  return value === null ? null : { kind: 'companyName', value };
};

const BARE_COMPANY_NAME_PATTERN =
  /([^\s、。,，()（）「」『』【】[\]/:：私弊当わたし]{2,30}社)(?=の|と|で|に|が|は|から|より|です|様)/g;

const companyNameDescribesReceivedMessage = (
  text: string,
  matchEnd: number,
): boolean =>
  /^\s*(?:(?:（[^）]*）|\([^)]*\))\s*)?(?:から|より|の返事|の返信)/.test(
    text.slice(matchEnd),
  );

const companyNameIsPersonSuffix = (
  text: string,
  startIndex: number,
  matchEnd: number,
): boolean =>
  startIndex > 0 &&
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Latin}]$/u.test(
    text.slice(0, startIndex),
  ) &&
  (/^\s*(?:[^\s、。,，()（）「」『』【】[\]/:：]+)?との/.test(
    text.slice(matchEnd),
  ) ||
    (/^(?:株式会社|有限会社|合同会社)\s/.test(text.slice(startIndex)) &&
      !/(?:から|より|は)$/.test(text.slice(0, startIndex))));

const callNoticeCompanyNameOf = (transcript: string): string | null => {
  for (const pattern of [COMPANY_NAME_PATTERN, BARE_COMPANY_NAME_PATTERN])
    for (const match of transcript.matchAll(pattern)) {
      const name = normalizedCompanyName(match[1]);
      if (name !== null) return name;
    }
  return null;
};

const phonePattern =
  /(?<!\d)(?:\+81[\s()-]*[1-9](?:[\s()-]*\d){9}|0(?:[\s()-]*\d){9,10})(?!\d)/g;
const receivedMailDescriptionPattern =
  /(?:受信|受け取|届い|届く|送り主|差出人|送信者|件名|留守電)/;
const isReceivedMailDescriptionLineRaw = (line: string): boolean => {
  if (receivedMailDescriptionPattern.test(line)) return true;
  const withoutTimestamp = line.replace(
    /^\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s*/,
    '',
  );
  const withoutQuote = withoutTimestamp.replace(/^\s*[>＞]\s*/, '');
  return (
    /^\s*[>＞]/.test(withoutTimestamp) ||
    /^(?:from|sender|reply-to|return-path)\s*:/i.test(withoutQuote) ||
    /^received\b/i.test(withoutQuote) ||
    /^(?:送信元|送信者)\s*[:：]/.test(withoutQuote)
  );
};
const isReceivedMailDescriptionOccurrence = (
  text: string,
  index: number,
): boolean => {
  const lineStart = text.lastIndexOf('\n', index) + 1;
  const lineEnd = text.indexOf('\n', index);
  return isReceivedMailDescriptionLineRaw(
    text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd),
  );
};
const isQuotedLine = (text: string, index: number): boolean => {
  const lineStart = text.lastIndexOf('\n', index) + 1;
  const lineEnd = text.indexOf('\n', lineStart);
  const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  const withoutTimestamp = line.replace(
    /^\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s*/,
    '',
  );
  return /^\s*[>＞]/.test(withoutTimestamp);
};
const isRecipientLabelBeforeOccurrence = (
  text: string,
  startIndex: number,
): boolean => {
  const lineStart = text.lastIndexOf('\n', startIndex) + 1;
  const beforeOccurrence = text.slice(lineStart, startIndex);
  return /(?:^|[\s、。|｜\-*・])(?:宛先|送信先|送り先|To|Recipient)(?:は|[:：=]|\s)+[\s|｜「『【（(<`"]*$/i.test(
    beforeOccurrence,
  );
};
const isCarbonCopyOccurrence = (text: string, startIndex: number): boolean => {
  const lineStart = text.lastIndexOf('\n', startIndex) + 1;
  const beforeOccurrence = text.slice(lineStart, startIndex);
  return /(?:^|[\s|｜\-・])(?:Cc|写しの宛先|写し)(?:は|[:：=]|\s)+[\s|｜「『【（(<`"]*$/i.test(
    beforeOccurrence,
  );
};
const isSendDestinationOccurrence = (
  text: string,
  startIndex: number,
  endIndex: number,
): boolean => {
  if (isQuotedLine(text, startIndex)) return false;
  if (isRecipientLabelBeforeOccurrence(text, startIndex)) return true;
  const afterOccurrence = text.slice(endIndex);
  return /^\s*[」』】）》）\]）)>'"`]*\s*(?:へ|に|宛てに|宛て|宛)\s*[」』】）》）\]）)>'"`、,，。:：;；\s]*[^。！？\n]{0,80}?(?:送信|送っ|送り(?!主|元)|送付|返信)/.test(
    afterOccurrence,
  );
};
const lineHasSendDestinationOccurrence = (line: string): boolean => {
  const patterns = [
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    /https?:\/\/(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gi,
    /(?:ドメイン|domain)\s*[:：=]?\s*[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gi,
    phonePattern,
    COMPANY_NAME_PATTERN,
    BARE_COMPANY_NAME_PATTERN,
  ];
  return patterns.some((pattern) =>
    [...line.matchAll(pattern)].some(
      (match) =>
        match.index !== undefined &&
        isSendDestinationOccurrence(
          line,
          match.index,
          match.index + match[0].length,
        ),
    ),
  );
};
export const isReceivedMailDescriptionLine = (line: string): boolean => {
  if (!isReceivedMailDescriptionLineRaw(line)) return false;
  const withoutTimestamp = line.replace(
    /^\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s*/,
    '',
  );
  if (
    /^(?:[>＞]|from|sender|reply-to|return-path|送信元|差出人)\s*[:：]?/i.test(
      withoutTimestamp,
    )
  )
    return true;
  return !lineHasSendDestinationOccurrence(line);
};
const occurrenceHasReceivedSuffix = (text: string, matchEnd: number): boolean =>
  /^\s*(?:(?:（[^）]*）|\([^)]*\))\s*)?(?:から|より|の返事|の返信)|^\s*の[^。！？\n]{1,30}?(?:様|さん|氏)?から/.test(
    text.slice(matchEnd),
  );
const occurrenceIsMailSearchOperator = (
  text: string,
  startIndex: number,
): boolean =>
  /(?:^|\s)to:\s*$/.test(
    text.slice(text.lastIndexOf('\n', startIndex) + 1, startIndex),
  );
const isCounterpartyOccurrenceAllowed = (
  text: string,
  startIndex: number,
  endIndex: number,
): boolean =>
  !occurrenceIsMailSearchOperator(text, startIndex) &&
  (isSendDestinationOccurrence(text, startIndex, endIndex) ||
    !isReceivedMailDescriptionOccurrence(text, startIndex)) &&
  !occurrenceHasReceivedSuffix(text, endIndex);

export const counterpartyKeysInRecordText = (
  text: string,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyKey[] => {
  const found: { index: number; key: CounterpartyKey }[] = [];
  for (const match of text.matchAll(
    /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
  )) {
    const key = domainKey(match[1], ownDomains, rules);
    if (
      key !== null &&
      match.index !== undefined &&
      isCounterpartyOccurrenceAllowed(
        text,
        match.index,
        match.index + match[0].length,
      )
    )
      found.push({ index: match.index, key });
  }
  for (const match of text.matchAll(
    /https?:\/\/(?:www\.)?([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gi,
  )) {
    const key = domainKey(match[1], ownDomains, rules);
    if (
      key !== null &&
      match.index !== undefined &&
      isCounterpartyOccurrenceAllowed(
        text,
        match.index,
        match.index + match[0].length,
      )
    )
      found.push({ index: match.index, key });
  }
  for (const match of text.matchAll(
    /(?:ドメイン|domain)\s*[:：=]?\s*([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gi,
  )) {
    const key = domainKey(match[1], ownDomains, rules);
    if (
      key !== null &&
      match.index !== undefined &&
      isCounterpartyOccurrenceAllowed(
        text,
        match.index,
        match.index + match[0].length,
      )
    )
      found.push({ index: match.index, key });
  }
  if (rules.dealNumberTextPattern !== null)
    for (const match of text.matchAll(
      withGlobalFlag(rules.dealNumberTextPattern),
    ))
      if (match.index !== undefined)
        found.push({
          index: match.index,
          key: { kind: 'platformDealNumber', value: match[1] },
        });
  if (rules.platformRoomIdTextPattern !== null)
    for (const match of text.matchAll(
      withGlobalFlag(rules.platformRoomIdTextPattern),
    )) {
      const roomId = match.slice(1).find((capture) => capture !== undefined);
      if (match.index !== undefined && roomId !== undefined)
        found.push({
          index: match.index,
          key: { kind: 'platformRoomId', value: roomId },
        });
    }
  if (rules.dealCodePattern !== null)
    for (const match of text.matchAll(withGlobalFlag(rules.dealCodePattern)))
      if (
        match.index !== undefined &&
        isCounterpartyOccurrenceAllowed(
          text,
          match.index,
          match.index + match[0].length,
        )
      )
        found.push({
          index: match.index,
          key: { kind: 'dealCode', value: match[0] },
        });
  for (const match of text.matchAll(phonePattern)) {
    const digits = match[0].replace(/\D/g, '');
    const value = digits.startsWith('81') ? `0${digits.slice(2)}` : digits;
    if (
      /^0\d{9,10}$/.test(value) &&
      match.index !== undefined &&
      isCounterpartyOccurrenceAllowed(
        text,
        match.index,
        match.index + match[0].length,
      )
    )
      found.push({
        index: match.index,
        key: { kind: 'callerPhoneNumber', value },
      });
  }
  for (const match of text.matchAll(COMPANY_NAME_PATTERN)) {
    const name = normalizedCompanyName(match[1]);
    if (
      name !== null &&
      match.index !== undefined &&
      isCounterpartyOccurrenceAllowed(
        text,
        match.index,
        match.index + match[0].length,
      ) &&
      !companyNameDescribesReceivedMessage(
        text,
        match.index + match[0].length,
      ) &&
      !companyNameIsPersonSuffix(
        text,
        match.index,
        match.index + match[0].length,
      )
    )
      found.push({
        index: match.index,
        key: { kind: 'companyName', value: name },
      });
  }
  for (const match of text.matchAll(BARE_COMPANY_NAME_PATTERN)) {
    const name = normalizedCompanyName(match[1]);
    if (
      name !== null &&
      match.index !== undefined &&
      isCounterpartyOccurrenceAllowed(
        text,
        match.index,
        match.index + match[0].length,
      ) &&
      !companyNameDescribesReceivedMessage(
        text,
        match.index + match[0].length,
      ) &&
      !companyNameIsPersonSuffix(
        text,
        match.index,
        match.index + match[0].length,
      )
    )
      found.push({
        index: match.index,
        key: { kind: 'companyName', value: name },
      });
  }
  found.sort((a, b) => a.index - b.index);
  const keys: CounterpartyKey[] = [];
  for (const item of found) addKey(keys, item.key);
  return keys;
};

export const recipientAddressesInSendRecordText = (
  text: string,
  key: CounterpartyKey,
): string[] => {
  if (key.kind !== 'emailDomain' && key.kind !== 'emailAddress') return [];
  const occurrences = [
    ...text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g),
  ].flatMap((match) => {
    const address = match[0].toLowerCase();
    const domain = address.slice(address.indexOf('@') + 1);
    const matchesKey =
      (key.kind === 'emailAddress' && address === key.value.toLowerCase()) ||
      (key.kind === 'emailDomain' && domain === key.value.toLowerCase());
    return matchesKey &&
      match.index !== undefined &&
      !(
        key.kind === 'emailAddress' && isCarbonCopyOccurrence(text, match.index)
      ) &&
      isCounterpartyOccurrenceAllowed(
        text,
        match.index,
        match.index + match[0].length,
      )
      ? [{ address, index: match.index }]
      : [];
  });
  occurrences.sort(
    (left, right) =>
      Number(isRecipientLabelBeforeOccurrence(text, right.index)) -
      Number(isRecipientLabelBeforeOccurrence(text, left.index)),
  );
  return [...new Set(occurrences.map(({ address }) => address))];
};

const counterpartyKeyMatchesText = (
  key: CounterpartyKey,
  text: string,
): boolean => {
  if (key.kind === 'callerPhoneNumber')
    return text.replace(/[\s\-()]/g, '').includes(key.value);
  if (key.kind === 'emailDomain')
    return new RegExp(
      `(?<![a-z0-9-])${key.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9-])`,
      'i',
    ).test(text);
  if (key.kind === 'emailAddress')
    return text.toLowerCase().includes(key.value);
  if (key.kind === 'smsOrigin')
    return new RegExp(
      `(?<![A-Za-z0-9])${key.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`,
      'i',
    ).test(text);
  return text.includes(key.value);
};

const forwardedSmsOriginOfCommentText = (text: string): string | null => {
  const lines = text.split(/\r?\n/);
  const subjectIndex = lines.findIndex((line) => line.startsWith('Subject: '));
  if (subjectIndex < 0) return null;
  return forwardedSmsOriginOf({
    channel: 'gmail',
    subject: lines[subjectIndex].slice('Subject: '.length),
    body: lines.slice(subjectIndex + 1).join('\n'),
  });
};

const inboundWrittenCommentKeysOf = (
  text: string,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyKey[] => {
  const keys = counterpartyKeysInRecordText(text, ownDomains, rules).filter(
    (key) => key.kind !== 'emailAddress' && key.kind !== 'emailDomain',
  );
  const smsOrigin = forwardedSmsOriginOfCommentText(text);
  if (smsOrigin !== null) {
    addKey(keys, { kind: 'smsOrigin', value: smsOrigin });
    return keys;
  }
  for (const line of text.split(/\r?\n/)) {
    const senderMatch = line.match(/^Sender:\s*([^\s]+@[^\s]+)\s*$/);
    if (senderMatch === null) continue;
    const address = senderMatch[1].toLowerCase();
    addKey(keys, { kind: 'emailAddress', value: address });
    const domain = address.match(/^[^@\s]+@([^@\s]+)$/)?.[1];
    if (domain !== undefined)
      addKey(keys, domainKey(domain, ownDomains, rules));
  }
  return keys;
};

export const isInboundTaskTextMentioningCounterparty = (
  message: InboundMessage,
  taskText: InboundTaskText,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): boolean => {
  const keys = counterpartyKeysOfInboundMessage(
    message,
    ownDomains,
    rules,
  ).filter((key) => key.kind !== 'smsOrigin');
  if (
    message.channel === 'gmail' &&
    !message.isSentByMailbox &&
    !isRoleSenderAddress(message.senderAddress) &&
    !isBulkSenderMessage(message) &&
    !isAutomaticSenderAddress(message.senderAddress) &&
    !isRelayedSenderMessage(message)
  ) {
    const senderMatch = message.senderAddress.match(/^[^@\s]+@([^@\s]+)$/);
    if (
      senderMatch !== null &&
      !isExcludedSenderDomain(senderMatch[1], ownDomains, rules)
    )
      addKey(keys, {
        kind: 'emailAddress',
        value: message.senderAddress.toLowerCase(),
      });
  }
  if (keys.length === 0) return false;
  const ownText = [taskText.title, taskText.body];
  if (
    keys.some((key) =>
      ownText.some((text) => counterpartyKeyMatchesText(key, text)),
    )
  )
    return true;
  const inboundCommentKeys = taskText.inboundWrittenComments.flatMap((text) =>
    inboundWrittenCommentKeysOf(text, ownDomains, rules),
  );
  if (
    keys.some((key) =>
      inboundCommentKeys.some(
        (commentKey) =>
          commentKey.kind === key.kind && commentKey.value === key.value,
      ),
    )
  )
    return true;
  return taskText.otherComments.some((comment) => {
    const commentKeys = counterpartyKeysInRecordText(
      comment,
      ownDomains,
      rules,
    );
    return keys.some((key) =>
      commentKeys.some(
        (commentKey) =>
          (commentKey.kind === key.kind && commentKey.value === key.value) ||
          (key.kind === 'emailAddress' &&
            commentKey.kind === 'emailDomain' &&
            comment.toLowerCase().includes(key.value)),
      ),
    );
  });
};

const counterpartyRecordMessageKeysOf = (
  message: InboundMessage,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyKey[] => {
  const keys = counterpartyKeysOfInboundMessage(message, ownDomains, rules);
  if (
    message.channel !== 'gmail' ||
    message.isSentByMailbox ||
    isRoleSenderAddress(message.senderAddress) ||
    isBulkSenderMessage(message) ||
    isAutomaticSenderAddress(message.senderAddress) ||
    isRelayedSenderMessage(message)
  )
    return keys;
  const senderMatch = message.senderAddress.match(/^[^@\s]+@([^@\s]+)$/);
  if (
    senderMatch !== null &&
    !isExcludedSenderDomain(senderMatch[1], ownDomains, rules)
  )
    addKey(keys, {
      kind: 'emailAddress',
      value: message.senderAddress.toLowerCase(),
    });
  return keys;
};

export const counterpartyRecordOwnerIssueUrls = (
  message: InboundMessage,
  tasks: readonly CounterpartyRecordTask[],
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): string[] => {
  const messageKeys = new Set(
    counterpartyRecordMessageKeysOf(message, ownDomains, rules).map(
      (key) => `${key.kind}:${key.value}`,
    ),
  );
  const receipt = Date.parse(message.sentAtIso);
  const mentions = counterpartyRecordMentionsSelectedByMessage(
    message,
    tasks,
    ownDomains,
    rules,
  );
  const latestMentionTimeByUrl = new Map<string, number>();
  for (const mention of mentions) {
    if (
      mention.time > receipt ||
      mention.createdAt > receipt ||
      (message.channel === 'gmail' &&
        !isCallNoticeInboundMessage(message) &&
        mention.key.startsWith('emailDomain:') &&
        mention.recipientAddress !== message.senderAddress.toLowerCase()) ||
      !messageKeys.has(mention.key)
    )
      continue;
    const previous = latestMentionTimeByUrl.get(mention.issueUrl);
    if (previous === undefined || mention.time > previous)
      latestMentionTimeByUrl.set(mention.issueUrl, mention.time);
  }
  if (latestMentionTimeByUrl.size === 0) return [];
  if (latestMentionTimeByUrl.size === 1)
    return [...latestMentionTimeByUrl.keys()];
  const repliesByUrl = new Map<string, number[]>(
    tasks.map((task) => [
      task.issueUrl,
      (task.replies ?? [])
        .filter((reply) =>
          messageKeys.has(`${reply.key.kind}:${reply.key.value}`),
        )
        .map((reply) => Date.parse(reply.repliedAtIso)),
    ]),
  );
  const waitingEntries = [...latestMentionTimeByUrl.entries()].filter(
    ([issueUrl, sentTime]) =>
      !(repliesByUrl.get(issueUrl) ?? []).some(
        (replyTime) => replyTime > sentTime && replyTime < receipt,
      ),
  );
  if (waitingEntries.length === 0) return [];
  const latestTime = Math.max(...waitingEntries.map(([, time]) => time));
  return waitingEntries
    .filter(([, time]) => time === latestTime)
    .map(([issueUrl]) => issueUrl)
    .sort();
};

type CounterpartyRecordMention = {
  issueUrl: string;
  key: string;
  time: number;
  createdAt: number;
  recipientAddress?: string;
};

const counterpartyRecordMentionsOf = (
  message: InboundMessage,
  tasks: readonly CounterpartyRecordTask[],
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyRecordMention[] => {
  const messageKeys = new Set(
    counterpartyRecordMessageKeysOf(message, ownDomains, rules).map(
      (key) => `${key.kind}:${key.value}`,
    ),
  );
  const receipt = Date.parse(message.sentAtIso);
  return tasks.flatMap((task) =>
    (task.recordedCounterpartyKeys ?? []).flatMap((record) => {
      const key = `${record.key.kind}:${record.key.value}`;
      const time = Date.parse(record.sentAtIso ?? record.recordedAtIso);
      const createdAt = Date.parse(
        record.commentCreatedAtIso ?? record.recordedAtIso,
      );
      if (time > receipt || createdAt > receipt || !messageKeys.has(key))
        return [];
      return [
        {
          issueUrl: task.issueUrl,
          key,
          time,
          createdAt,
          ...(record.recipientAddress === undefined
            ? {}
            : { recipientAddress: record.recipientAddress }),
        },
      ];
    }),
  );
};

const counterpartyRecordMentionsSelectedByMessage = (
  message: InboundMessage,
  tasks: readonly CounterpartyRecordTask[],
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyRecordMention[] => {
  const mentions = counterpartyRecordMentionsOf(
    message,
    tasks,
    ownDomains,
    rules,
  );
  const hasDealCodeKey = counterpartyRecordMessageKeysOf(
    message,
    ownDomains,
    rules,
  ).some((key) => key.kind === 'dealCode');
  const hasRecordedDealCode = mentions.some((mention) =>
    mention.key.startsWith('dealCode:'),
  );
  return hasDealCodeKey && hasRecordedDealCode
    ? mentions.filter((mention) => mention.key.startsWith('dealCode:'))
    : mentions;
};

export const counterpartyRecordCandidatesOf = (
  message: InboundMessage,
  tasks: readonly CounterpartyRecordTask[],
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyRecordCandidate[] => {
  if (
    counterpartyRecordOwnerIssueUrls(message, tasks, ownDomains, rules)
      .length === 1
  )
    return [];
  const messageKeys = counterpartyRecordMessageKeysOf(
    message,
    ownDomains,
    rules,
  );
  const mentions = counterpartyRecordMentionsSelectedByMessage(
    message,
    tasks,
    ownDomains,
    rules,
  );
  const senderDomain = message.senderAddress.match(/^[^@\s]+@([^@\s]+)$/)?.[1];
  const senderDomainKey =
    senderDomain === undefined
      ? null
      : domainKey(senderDomain, ownDomains, rules);
  const domainMentions =
    senderDomainKey === null
      ? []
      : mentions.filter(
          (mention) =>
            mention.key ===
              `${senderDomainKey.kind}:${senderDomainKey.value}` &&
            mention.recipientAddress?.toLowerCase() !==
              message.senderAddress.toLowerCase(),
        );
  const platformKeys = messageKeys.filter(
    (key) =>
      key.kind === 'platformDealNumber' ||
      key.kind === 'platformRoomId' ||
      key.kind === 'dealCode',
  );
  const platformMentions = platformKeys.flatMap((key) => {
    const keyValue = `${key.kind}:${key.value}`;
    const matching = mentions.filter((mention) => mention.key === keyValue);
    const issueUrls = new Set(matching.map((mention) => mention.issueUrl));
    if (issueUrls.size < 2) return [];
    const latestMentions = [...issueUrls].flatMap((issueUrl) => {
      const taskMentions = matching.filter(
        (mention) => mention.issueUrl === issueUrl,
      );
      const latestTime = Math.max(
        ...taskMentions.map((mention) => mention.time),
      );
      return taskMentions.filter((mention) => mention.time === latestTime);
    });
    const waiting = latestMentions.filter((mention) => {
      const replies =
        tasks.find((task) => task.issueUrl === mention.issueUrl)?.replies ?? [];
      return !replies.some(
        (reply) =>
          `${reply.key.kind}:${reply.key.value}` === keyValue &&
          Date.parse(reply.repliedAtIso) > mention.time &&
          Date.parse(reply.repliedAtIso) < Date.parse(message.sentAtIso),
      );
    });
    if (waiting.length > 0) return [];
    return latestMentions;
  });
  const selected = [...domainMentions, ...platformMentions];
  const selectedUrls = new Set(selected.map((mention) => mention.issueUrl));
  const hasRegular = tasks.some(
    (task) =>
      selectedUrls.has(task.issueUrl) && !task.labels?.includes('story'),
  );
  const filtered = selected.filter(
    (mention) =>
      !hasRegular ||
      !tasks
        .find((task) => task.issueUrl === mention.issueUrl)
        ?.labels?.includes('story'),
  );
  const latestByUrl = new Map<string, number>();
  for (const mention of filtered) {
    const previous = latestByUrl.get(mention.issueUrl);
    if (previous === undefined || mention.time > previous)
      latestByUrl.set(mention.issueUrl, mention.time);
  }
  if (latestByUrl.size === 0) return [];
  const latestTime = Math.max(...latestByUrl.values());
  return [...latestByUrl.entries()].map(([issueUrl, time]) => ({
    issueUrl,
    sendRecordRank:
      time === latestTime ? 'latestBeforeReceipt' : 'earlierBeforeReceipt',
  }));
};

const ORGANIZATION_SECOND_LEVEL_SUFFIXES = new Set([
  'co',
  'or',
  'ne',
  'ac',
  'go',
  'gr',
  'ed',
  'lg',
  'com',
  'net',
  'org',
]);

export const organizationLabelOfDomain = (domain: string): string | null => {
  const labels = domain.toLowerCase().split('.').filter(Boolean);
  if (labels.length < 2) return null;
  const countryCode = labels.at(-1);
  if (countryCode !== undefined && /^[a-z]{2}$/.test(countryCode)) {
    const suffixLabel = labels.at(-2);
    const organizationLabel =
      suffixLabel !== undefined &&
      ORGANIZATION_SECOND_LEVEL_SUFFIXES.has(suffixLabel)
        ? labels.at(-3)
        : suffixLabel;
    return organizationLabel !== undefined && organizationLabel.length >= 5
      ? organizationLabel
      : null;
  }
  const organizationLabel = labels.at(-2);
  return organizationLabel !== undefined && organizationLabel.length >= 5
    ? organizationLabel
    : null;
};
