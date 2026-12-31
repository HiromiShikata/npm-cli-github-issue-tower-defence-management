import type { InboundChannelKind, InboundMessage } from './InboundMessage';
export type InboundTriageCategory = 'action' | 'record' | 'ignore';
export type InboundTriageRecord = {
  recordedAtIso: string;
  category: InboundTriageCategory;
  issueUrl: string | null;
  issueCreatedByTriage?: true;
  message: InboundMessage;
  writtenByPerson?: boolean;
  triageCategoryBeforeWorkNeed?: 'ignore' | 'record';
};
export type InboundWakeReason =
  'actionOnExistingTask' | 'threadMatchedWoken' | 'ownerReplyTaskRouted';
export type InboundMessageSource = {
  channel: InboundChannelKind;
  messageId: string;
  sentAtIso?: string;
};
export type InboundWakePending = {
  issueUrl: string;
  recordedAtIso: string;
  reason?: InboundWakeReason;
  messageSource?: InboundMessageSource;
  heldInPreparation?: true;
};
