import type { InboundInterimReplyPending } from '../../entities/inboundMessage/InboundInterimReply';
import type { InboundMessageSource } from '../../entities/inboundMessage/InboundTriageRecord';
import {
  AWAITING_OWNER_STATUS_NAME,
  PREPARATION_STATUS_NAME,
} from '../../entities/WorkflowStatus';
import type { InboundIssueStatusSnapshot } from '../../usecases/adapter-interfaces/InboundIssueStatusRepository';
import { isInboundIssueUrl } from './inboundOwnerReplyTask';

export type InboundInterimReplyDecision =
  | { kind: 'remove'; reason: 'answered' | 'closedOrNotFound' | 'otherStatus' }
  | { kind: 'postNotice' }
  | { kind: 'retain'; reason: 'preparation' };

const isCanonicalUtcIso = (value: string): boolean => {
  const millis = Date.parse(value);
  return (
    !Number.isNaN(millis) &&
    new Date(millis).toISOString().replace('.000Z', 'Z') === value
  );
};
const inboundChannelOf = (value: string): InboundMessageSource['channel'] => {
  if (value === 'gmail' || value === 'chat' || value === 'slack') return value;
  throw new Error('messageSource channel must be one of gmail, chat, slack');
};

export const inboundInterimReplyScheduleOf = (input: {
  issueUrl: string;
  threadKey: string;
  receivedAtIso: string;
  dueAtIso: string;
  messageSource?: InboundMessageSource | { channel: string; messageId: string };
}): InboundInterimReplyPending => {
  if (!isInboundIssueUrl(input.issueUrl))
    throw new Error(`issueUrl must be a GitHub issue URL: ${input.issueUrl}`);
  if (input.threadKey.trim() === '')
    throw new Error('threadKey must be a non-empty string');
  if (!isCanonicalUtcIso(input.receivedAtIso))
    throw new Error(
      `receivedAtIso must be a UTC ISO-8601 time: ${input.receivedAtIso}`,
    );
  if (!isCanonicalUtcIso(input.dueAtIso))
    throw new Error(`dueAtIso must be a UTC ISO-8601 time: ${input.dueAtIso}`);
  return {
    issueUrl: input.issueUrl,
    threadKey: input.threadKey,
    receivedAtIso: input.receivedAtIso,
    dueAtIso: input.dueAtIso,
    ...(input.messageSource === undefined
      ? {}
      : {
          messageSource: {
            channel: inboundChannelOf(input.messageSource.channel),
            messageId: input.messageSource.messageId,
          },
        }),
  };
};

export const upsertInboundInterimReplyPending = (
  entries: InboundInterimReplyPending[],
  entry: InboundInterimReplyPending,
): InboundInterimReplyPending[] => {
  const isSameReservation = (item: InboundInterimReplyPending): boolean =>
    item.issueUrl === entry.issueUrl && item.threadKey === entry.threadKey;
  if (!entries.some(isSameReservation)) return [...entries, entry];
  return entries.map((item) => (isSameReservation(item) ? entry : item));
};

export const splitInterimReplyDue = (
  entries: InboundInterimReplyPending[],
  nowIso: string,
): {
  due: InboundInterimReplyPending[];
  notDue: InboundInterimReplyPending[];
} => {
  const nowMillis = Date.parse(nowIso);
  return {
    due: entries.filter((entry) => Date.parse(entry.dueAtIso) <= nowMillis),
    notDue: entries.filter((entry) => Date.parse(entry.dueAtIso) > nowMillis),
  };
};

export const inboundInterimReplyNoticeBodyOf = (
  dueAtIso: string,
  dueCommentTemplate: string,
): string => dueCommentTemplate.split('{dueAtIso}').join(dueAtIso);

export const interimReplyTimerDryRunOf = (input: {
  dryRunGiven: boolean;
  liveConfigured: boolean;
}): boolean => input.dryRunGiven || !input.liveConfigured;

export const interimReplyDecisionOf = (input: {
  answeredAfterReceipt: boolean;
  issue: InboundIssueStatusSnapshot | null;
}): InboundInterimReplyDecision => {
  if (input.answeredAfterReceipt) return { kind: 'remove', reason: 'answered' };
  if (input.issue === null || input.issue.isClosed)
    return { kind: 'remove', reason: 'closedOrNotFound' };
  if (input.issue.status === AWAITING_OWNER_STATUS_NAME)
    return { kind: 'postNotice' };
  if (input.issue.status === PREPARATION_STATUS_NAME)
    return { kind: 'retain', reason: 'preparation' };
  return { kind: 'remove', reason: 'otherStatus' };
};
