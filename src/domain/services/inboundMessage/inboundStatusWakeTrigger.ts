import { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { Issue } from '../../entities/Issue';
import { isCalendarNotificationInboundMessage } from './inboundCalendarNotification';
import {
  isAutomaticSenderAddress,
  isRelayedSenderMessage,
} from './inboundCounterpartyKey';

export type HumanCounterpartyNotHumanReason =
  | 'fleetSender'
  | 'ownerSender'
  | 'bulkSender'
  | 'automaticSender'
  | 'relayedSender'
  | 'calendarNotice'
  | 'modelNotPersonToUs';

export type HumanCounterpartyVerdict =
  | { kind: 'human' }
  | { kind: 'notHuman'; reason: HumanCounterpartyNotHumanReason };

export type InboundStatusWakeSkipReason =
  | 'closed'
  | 'pullRequest'
  | 'statusNotTarget'
  | 'dependedIssueUrlSet'
  | 'statusEnteredAtUnknown'
  | 'notHumanCounterparty'
  | 'statusEnteredAfterComment';

export type InboundStatusWakeDecision =
  { kind: 'wake' } | { kind: 'skip'; reason: InboundStatusWakeSkipReason };

export type PersonToUsJudgement = boolean | null;

export type HumanCounterpartyInput = {
  message: InboundMessage;
  ownerSenderIds: readonly string[];
  ownMailboxDomains: readonly string[];
  personToUs: PersonToUsJudgement;
};

const notHuman = (
  reason: HumanCounterpartyNotHumanReason,
): HumanCounterpartyVerdict => ({ kind: 'notHuman', reason });

const HUMAN: HumanCounterpartyVerdict = { kind: 'human' };

const domainOfAddress = (address: string): string =>
  address.split('@').at(-1)?.toLowerCase() ?? '';

const headerLineValueOf = (
  headerText: string,
  headerName: string,
): string | null => {
  const prefix = `${headerName.toLowerCase()}:`;
  const line = headerText
    .split(/\r?\n/)
    .find((candidate) => candidate.toLowerCase().startsWith(prefix));
  return line === undefined ? null : line.slice(prefix.length).trim();
};

const listIdHostOf = (headerText: string): string | null => {
  const listIdValue = headerLineValueOf(headerText, 'List-ID');
  if (listIdValue === null || listIdValue === '') return null;
  const angleBracketed = listIdValue.match(/<([^>]+)>/)?.[1];
  return (angleBracketed ?? listIdValue).toLowerCase();
};

const isHostOfOwnDomain = (
  host: string,
  ownDomains: readonly string[],
): boolean =>
  ownDomains.some(
    (ownDomain) => host === ownDomain || host.endsWith(`.${ownDomain}`),
  );

const BULK_PRECEDENCE_VALUES: readonly string[] = ['bulk', 'list', 'junk'];

export const isBulkByHeadersOf = (params: {
  message: InboundMessage;
  ownMailboxDomains: readonly string[];
}): boolean => {
  const { message, ownMailboxDomains } = params;
  if (message.originalHeaderText === undefined)
    return message.hasSenderUnsubscribeHeader === true;
  const headerText = message.originalHeaderText;
  const ownDomains = ownMailboxDomains.map((domain) => domain.toLowerCase());
  const autoSubmittedValue = headerLineValueOf(headerText, 'Auto-Submitted');
  if (autoSubmittedValue !== null && autoSubmittedValue.toLowerCase() !== 'no')
    return true;
  const listIdHost = listIdHostOf(headerText);
  const listIdIsOwnGroup =
    listIdHost !== null && isHostOfOwnDomain(listIdHost, ownDomains);
  if (listIdIsOwnGroup) return false;
  const precedenceValue = headerLineValueOf(
    headerText,
    'Precedence',
  )?.toLowerCase();
  if (
    precedenceValue !== undefined &&
    BULK_PRECEDENCE_VALUES.includes(precedenceValue)
  )
    return true;
  return (
    headerLineValueOf(headerText, 'List-Unsubscribe') !== null ||
    listIdHost !== null
  );
};

const isFleetOrOwnerSender = (input: HumanCounterpartyInput): boolean => {
  const { message, ownMailboxDomains } = input;
  const ownDomains = ownMailboxDomains.map((domain) => domain.toLowerCase());
  return (
    message.isSentByMailbox ||
    ownDomains.includes(domainOfAddress(message.senderAddress))
  );
};

export const humanCounterpartyVerdictOf = (
  input: HumanCounterpartyInput,
): HumanCounterpartyVerdict => {
  const { message, ownerSenderIds, ownMailboxDomains, personToUs } = input;
  if (isFleetOrOwnerSender(input)) return notHuman('fleetSender');
  if (ownerSenderIds.includes(message.senderAddress))
    return notHuman('ownerSender');
  if (message.origin === 'calendarDecline') return HUMAN;
  if (isCalendarNotificationInboundMessage(message))
    return notHuman('calendarNotice');
  const isBulk = isBulkByHeadersOf({ message, ownMailboxDomains });
  const isAutomatic = isAutomaticSenderAddress(message.senderAddress);
  const isRelayed = isRelayedSenderMessage(message);
  if (personToUs === null) {
    if (isBulk) return notHuman('bulkSender');
    if (isAutomatic) return notHuman('automaticSender');
    if (isRelayed) return notHuman('relayedSender');
    return HUMAN;
  }
  if (isAutomatic) return notHuman('automaticSender');
  if (personToUs === false) return notHuman('modelNotPersonToUs');
  if (isBulk && !isRelayed) return notHuman('bulkSender');
  return HUMAN;
};

export const inboundStatusWakeDecisionOf = (params: {
  issue: Issue;
  targetStatusNames: readonly string[];
  message: InboundMessage;
  ownerSenderIds: readonly string[];
  ownMailboxDomains: readonly string[];
  personToUs: PersonToUsJudgement;
  commentedAt: Date;
}): InboundStatusWakeDecision => {
  const { issue, targetStatusNames } = params;
  const skip = (
    reason: InboundStatusWakeSkipReason,
  ): InboundStatusWakeDecision => ({ kind: 'skip', reason });
  if (issue.isClosed) return skip('closed');
  if (issue.isPr) return skip('pullRequest');
  if (issue.status === null || !targetStatusNames.includes(issue.status))
    return skip('statusNotTarget');
  if (issue.dependedIssueUrls.length > 0) return skip('dependedIssueUrlSet');
  if (!issue.statusEnteredAt) return skip('statusEnteredAtUnknown');
  const verdict = humanCounterpartyVerdictOf(params);
  if (verdict.kind === 'notHuman') return skip('notHumanCounterparty');
  if (issue.statusEnteredAt.getTime() > params.commentedAt.getTime())
    return skip('statusEnteredAfterComment');
  return { kind: 'wake' };
};
