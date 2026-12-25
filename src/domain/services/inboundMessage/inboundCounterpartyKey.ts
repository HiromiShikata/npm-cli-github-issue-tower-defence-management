import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  firstPhoneNumberOf,
  isCallNoticeInboundMessage,
} from './inboundCandidateSearchTerms';

export type CounterpartyKey =
  | { kind: 'emailDomain'; value: string }
  | { kind: 'platformDealNumber'; value: string }
  | { kind: 'platformRoomId'; value: string }
  | { kind: 'callerPhoneNumber'; value: string }
  | { kind: 'companyName'; value: string };
export type RecordedCounterpartyKey = {
  key: CounterpartyKey;
  recordedAtIso: string;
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
  'batonz.jp',
  'tranbi.com',
  'smarusu.com',
];

const excludedDomain = (
  domain: string,
  ownDomains: readonly string[],
): boolean => {
  const excluded = new Set(
    [...PUBLIC_WEBMAIL_DOMAINS, ...SERVICE_DOMAINS, ...ownDomains].map(
      (value) => value.toLowerCase(),
    ),
  );
  return excluded.has(domain.toLowerCase());
};
const domainKey = (
  domain: string,
  ownDomains: readonly string[],
): CounterpartyKey | null => {
  const value = domain.toLowerCase();
  return excludedDomain(value, ownDomains)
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

export const counterpartyKeysOfInboundMessage = (
  message: InboundMessage,
  ownDomains: readonly string[],
): CounterpartyKey[] => {
  if (message.channel !== 'gmail') return [];
  const keys: CounterpartyKey[] = [];
  if (!message.isSentByMailbox) {
    const domain = message.senderAddress.match(/^[^@\s]+@([^@\s]+)$/)?.[1];
    if (domain !== undefined) addKey(keys, domainKey(domain, ownDomains));
  }
  const deal = message.subject.match(
    /^売り案件No\.\s*(\d+)の交渉に新着メッセージがあります$/,
  );
  if (deal !== null)
    addKey(keys, { kind: 'platformDealNumber', value: deal[1] });
  if (
    /^【TRANBI】.*交渉ルームに新着メッセージがあります$/.test(message.subject)
  ) {
    for (const match of message.body.matchAll(
      /(?:交渉ルーム|トークルーム|ルーム)\s*(?:ID\s*[:：]?\s*)?([A-Z]\d{5,8})(?![A-Za-z0-9])/g,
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
  return keys;
};

const COMPANY_NAME_PATTERN =
  /(?:株式会社|有限会社|合同会社)\s*([^\s、。,，()（）「」『』【】[\]/:：]+?)(?=の|と|で|に|が|を|は|も|から|より|です|様|さん|御中|宛|へ|[\s、。,，()（）「」『』【】[\]/:：]|$)/g;

const normalizedCompanyName = (raw: string): string | null => {
  const value = raw.normalize('NFKC').replace(/\s/g, '');
  return value.length > 0 ? value : null;
};

const BARE_COMPANY_NAME_PATTERN =
  /([^\s、。,，()（）「」『』【】[\]/:：私弊当わたし]{2,30}社)(?=の|と|で|に|が|は|から|より|です|様)/g;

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
const normalizedPhoneKeys = (text: string): CounterpartyKey[] =>
  [...text.matchAll(phonePattern)].flatMap((match) => {
    const digits = match[0].replace(/\D/g, '');
    const value = digits.startsWith('81') ? `0${digits.slice(2)}` : digits;
    return /^0\d{9,10}$/.test(value)
      ? [{ kind: 'callerPhoneNumber' as const, value }]
      : [];
  });

export const counterpartyKeysInRecordText = (
  text: string,
  ownDomains: readonly string[],
): CounterpartyKey[] => {
  const found: { index: number; key: CounterpartyKey }[] = [];
  for (const match of text.matchAll(
    /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
  )) {
    const key = domainKey(match[1], ownDomains);
    if (key !== null && match.index !== undefined)
      found.push({ index: match.index, key });
  }
  for (const match of text.matchAll(
    /https?:\/\/(?:www\.)?([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gi,
  )) {
    const key = domainKey(match[1], ownDomains);
    if (key !== null && match.index !== undefined)
      found.push({ index: match.index, key });
  }
  for (const match of text.matchAll(
    /(?:ドメイン|domain)\s*[:：=]?\s*([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gi,
  )) {
    const key = domainKey(match[1], ownDomains);
    if (key !== null && match.index !== undefined)
      found.push({ index: match.index, key });
  }
  for (const match of text.matchAll(
    /(?:売り案件\s*No\.?|交渉\s*(?:No\.?\s*)?)(\d{4,10})(?!\d)/g,
  ))
    if (match.index !== undefined)
      found.push({
        index: match.index,
        key: { kind: 'platformDealNumber', value: match[1] },
      });
  for (const match of text.matchAll(
    /(?:交渉ルーム|トークルーム|ルーム)\s*(?:ID\s*[:：]?\s*)?([A-Z]\d{5,8})(?![A-Za-z0-9])|room\s*([A-Z]\d{5,8})(?![A-Za-z0-9])/gi,
  ))
    if (match.index !== undefined)
      found.push({
        index: match.index,
        key: { kind: 'platformRoomId', value: match[1] ?? match[2] },
      });
  for (const key of normalizedPhoneKeys(text)) {
    const index = text.indexOf(key.value);
    found.push({ index: index < 0 ? text.length : index, key });
  }
  for (const match of text.matchAll(COMPANY_NAME_PATTERN)) {
    const name = normalizedCompanyName(match[1]);
    if (name !== null && match.index !== undefined)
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

export const counterpartyRecordOwnerIssueUrls = (
  message: InboundMessage,
  tasks: readonly CounterpartyRecordTask[],
  ownDomains: readonly string[],
): string[] => {
  const messageKeys = new Set(
    counterpartyKeysOfInboundMessage(message, ownDomains).map(
      (key) => `${key.kind}:${key.value}`,
    ),
  );
  const receipt = Date.parse(message.sentAtIso);
  const mentions = tasks.flatMap((task) =>
    (task.recordedCounterpartyKeys ?? []).map((record) => ({
      issueUrl: task.issueUrl,
      key: `${record.key.kind}:${record.key.value}`,
      time: Date.parse(record.recordedAtIso),
    })),
  );
  const firstMentionTimeByTaskKey = new Map<string, number>();
  for (const mention of mentions) {
    const id = `${mention.issueUrl}\n${mention.key}`;
    const previous = firstMentionTimeByTaskKey.get(id);
    if (previous === undefined || mention.time < previous)
      firstMentionTimeByTaskKey.set(id, mention.time);
  }
  const lateKeys = new Set(
    mentions
      .filter(
        (mention) =>
          (firstMentionTimeByTaskKey.get(
            `${mention.issueUrl}\n${mention.key}`,
          ) ?? 0) > receipt,
      )
      .map((mention) => mention.key),
  );
  const latestMentionTimeByUrl = new Map<string, number>();
  for (const mention of mentions) {
    if (
      mention.time > receipt ||
      lateKeys.has(mention.key) ||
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
        (replyTime) => replyTime > sentTime && replyTime <= receipt,
      ),
  );
  if (waitingEntries.length === 0) return [];
  const latestTime = Math.max(...waitingEntries.map(([, time]) => time));
  return waitingEntries
    .filter(([, time]) => time === latestTime)
    .map(([issueUrl]) => issueUrl)
    .sort();
};
