import type { InboundInterimReplyPending } from '../../entities/inboundMessage/InboundInterimReply';
import type { InboundIssueStatusSnapshot } from '../../usecases/adapter-interfaces/InboundIssueStatusRepository';

export type InboundInterimReplyDecision =
  | { kind: 'remove'; reason: 'answered' | 'closedOrNotFound' | 'otherStatus' }
  | { kind: 'postNotice' }
  | { kind: 'retain'; reason: 'preparation' };

export const inboundInterimReplyScheduleOf = (input: {
  issueUrl: string;
  threadKey: string;
  receivedAtIso: string;
  dueAtIso: string;
}): InboundInterimReplyPending => {
  throw new Error('not implemented');
};

export const upsertInboundInterimReplyPending = (
  entries: InboundInterimReplyPending[],
  entry: InboundInterimReplyPending,
): InboundInterimReplyPending[] => {
  throw new Error('not implemented');
};

export const splitInterimReplyDue = (
  entries: InboundInterimReplyPending[],
  nowIso: string,
): { due: InboundInterimReplyPending[]; notDue: InboundInterimReplyPending[] } => {
  throw new Error('not implemented');
};

export const inboundInterimReplyNoticeBodyOf = (dueAtIso: string): string => {
  throw new Error('not implemented');
};

export const interimReplyDecisionOf = (input: {
  answeredAfterReceipt: boolean;
  issue: InboundIssueStatusSnapshot | null;
}): InboundInterimReplyDecision => {
  throw new Error('not implemented');
};
