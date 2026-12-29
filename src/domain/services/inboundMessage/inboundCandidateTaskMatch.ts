import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  labeledPlatformIdentifierPairsOf,
  namedSubjectCounterpartyTermsOf,
  platformIdentifierTermsOf,
} from './inboundCandidateSearchTerms';
import { inboundSameItemKeysOf } from './inboundSameItem';
import { inboundSameConversationTaskOf } from './inboundSameConversation';

export type ThreadMatchResult =
  | { kind: 'singleThreadMatch'; task: CandidateTask }
  | { kind: 'noSingleThreadMatch' };

const BULK_SENDER_ROLE_PATTERN =
  /(?:^|[._+-])(noreply|no-reply|info|marketing|newsletter|notification)(?:@|$)/i;
const PHONE_NUMBER_PATTERN =
  /(?<!\d)(?:\+81[\s()-]*[1-9](?:[\s()-]*\d){9}|0(?:[\s()-]*\d){9,10})(?!\d)/g;

const normalizedPhoneNumbersOf = (text: string): string[] =>
  [...text.matchAll(PHONE_NUMBER_PATTERN)].map((match) => {
    const digits = match[0].replace(/\D/g, '');
    return digits.startsWith('81') ? `0${digits.slice(2)}` : digits;
  });

const transactionNumbersOf = (text: string): string[] =>
  [
    ...text.matchAll(
      /(?:案件|取引|注文|予約|受付|申込)(?:番号|No\.?)\D*(\d{6,16})/gi,
    ),
  ].map((match) => match[1]);

const containsKey = (text: string, key: string): boolean => {
  if (key.includes('@') || /^\d+$/.test(key))
    return text.toLowerCase().includes(key.toLowerCase());
  return text.toLowerCase().includes(key.toLowerCase());
};

export const inboundCandidateTaskHasKeyOf = (
  message: InboundMessage,
  task: CandidateTask,
): boolean => {
  const taskText = `${task.body ?? ''}\n${task.summary ?? ''}`;
  const senderAddress = message.senderAddress.trim().toLowerCase();
  const senderDomain = senderAddress.split('@')[1];
  const senderKeys =
    senderAddress === '' ||
    BULK_SENDER_ROLE_PATTERN.test(senderAddress) ||
    (message.originalHeaderText ?? '').match(/list-unsubscribe\s*:/i) !== null
      ? []
      : [senderAddress, ...(senderDomain === undefined ? [] : [senderDomain])];
  const companyKeys = [
    ...(message.senderDisplayName?.trim() === undefined
      ? []
      : [message.senderDisplayName.trim()]),
    ...namedSubjectCounterpartyTermsOf(message),
  ].filter((key) => key.length > 1);
  const phoneKeys = normalizedPhoneNumbersOf(message.subject);
  const transactionKeys = [
    ...platformIdentifierTermsOf(message),
    ...transactionNumbersOf(`${message.subject}\n${message.body}`),
  ];
  const itemKeys = inboundSameItemKeysOf(message.body);
  const taskItemKeys = inboundSameItemKeysOf(taskText);
  return (
    [
      ...senderKeys,
      ...companyKeys,
      ...phoneKeys,
      ...transactionKeys,
      ...itemKeys,
    ].some((key) => containsKey(taskText, key)) ||
    itemKeys.some((key) => taskItemKeys.includes(key))
  );
};

export const inboundCandidateTasksWithKeysOf = (
  message: InboundMessage,
  tasks: readonly CandidateTask[],
): CandidateTask[] =>
  tasks.filter((task) => inboundCandidateTaskHasKeyOf(message, task));

export const inboundCandidateTaskIsLinkedToMessage = (
  message: InboundMessage,
  task: CandidateTask,
): boolean =>
  inboundSameConversationTaskOf(message, [task]) !== undefined ||
  inboundSameItemKeysOf(message.body).some((itemKey) =>
    inboundSameItemKeysOf(`${task.body ?? ''}\n${task.summary ?? ''}`).includes(
      itemKey,
    ),
  );

const containsTrackerKey = (text: string, trackerKey: string): boolean => {
  const escapedTrackerKey = trackerKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?<![A-Za-z0-9_-])${escapedTrackerKey}(?![A-Za-z0-9_-])`,
  ).test(text);
};

const TRACKER_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-[0-9]+$/;
const URL_PATTERN = /https?:\/\/[^\s<>"')\]\u0080-\uFFFF]+/g;

const containsTrackerKeyViewUrl = (
  body: string,
  trackerKey: string,
  title: string,
): boolean => {
  let containsTrackerKeyUrl = false;
  let containsDifferentTrackerKeyUrl = false;
  for (const url of body.match(URL_PATTERN) ?? []) {
    const finalPathSegment = url
      .replace(/[.,;:!?。、．，；：！？]+$/, '')
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '')
      .split('/')
      .at(-1);
    if (!finalPathSegment || !TRACKER_KEY_PATTERN.test(finalPathSegment)) {
      continue;
    }
    if (finalPathSegment === trackerKey) {
      containsTrackerKeyUrl = true;
    } else {
      containsDifferentTrackerKeyUrl = true;
    }
  }
  if (!containsTrackerKeyUrl) return false;
  return (
    !containsDifferentTrackerKeyUrl ||
    containsTrackerKeyNumber(title, trackerKey)
  );
};

const containsTrackerKeyNumber = (
  title: string,
  trackerKey: string,
): boolean => {
  const trackerKeyNumberMatch = /-([0-9]+)$/.exec(trackerKey);
  if (trackerKeyNumberMatch === null) return false;
  const trackerKeyNumber = trackerKeyNumberMatch[1];
  return new RegExp(`(?<![0-9])${trackerKeyNumber}(?![0-9])`).test(title);
};

export const eligibleCandidatesOf = (
  trackerKey: string | null,
  candidates: readonly CandidateTask[],
): CandidateTask[] => {
  if (trackerKey === null) return [...candidates];
  return candidates.filter(
    (candidate) =>
      containsTrackerKey(candidate.title, trackerKey) ||
      (candidate.body !== undefined &&
        containsTrackerKeyViewUrl(candidate.body, trackerKey, candidate.title)),
  );
};

export const findSingleThreadMatchedTask = (
  message: InboundMessage,
  threadMatchedTasks: readonly CandidateTask[],
): ThreadMatchResult =>
  threadMatchedTasks.length === 1 && message.conversationId !== ''
    ? { kind: 'singleThreadMatch', task: threadMatchedTasks[0] }
    : { kind: 'noSingleThreadMatch' };

export const isThreadMatchWithDifferentPlatformIdentifiers = (
  message: InboundMessage,
  task: CandidateTask,
): boolean => {
  const identifiersOf = (text: string): Map<string, Set<string>> => {
    const identifiers = new Map<string, Set<string>>();
    for (const { label, code } of labeledPlatformIdentifierPairsOf(text)) {
      if (!/[A-Za-z]/.test(code)) continue;
      const leadingLetters = code.match(/^[A-Za-z]+/)?.[0].toUpperCase();
      if (leadingLetters === undefined) continue;
      const kind = `${label.toUpperCase()}${leadingLetters}`;
      const codes = identifiers.get(kind) ?? new Set<string>();
      codes.add(code.toUpperCase());
      identifiers.set(kind, codes);
    }
    return identifiers;
  };
  const messageIdentifiers = identifiersOf(
    `${message.subject}\n${message.body}`,
  );
  const taskIdentifiers = identifiersOf(`${task.title}\n${task.body ?? ''}`);
  const sharedKinds = [...messageIdentifiers.keys()].filter((kind) =>
    taskIdentifiers.has(kind),
  );
  return (
    sharedKinds.length > 0 &&
    sharedKinds.every(
      (kind) =>
        ![...(messageIdentifiers.get(kind) ?? [])].some((identifier) =>
          taskIdentifiers.get(kind)?.has(identifier),
        ),
    )
  );
};

export const mergeCandidateTasks = (
  ...taskLists: readonly (readonly CandidateTask[])[]
): CandidateTask[] => {
  const byUrl = new Map<string, CandidateTask>();
  for (const taskList of taskLists) {
    for (const task of taskList) {
      const existing = byUrl.get(task.issueUrl);
      const matchedKeys = [
        ...new Set([
          ...(existing?.matchedKeys ?? []),
          ...(task.matchedKeys ?? []),
        ]),
      ];
      byUrl.set(
        task.issueUrl,
        matchedKeys.length === 0 ? task : { ...task, matchedKeys },
      );
    }
  }
  return [...byUrl.values()];
};
