import type { InboundChannelKind, InboundMessage } from './InboundMessage';
export type InboundTriageRecordCandidate = {
  issueUrl: string;
  title: string;
  hostnames: string[];
  connectedToSenderDomain: boolean;
};
export type InboundTriageCategory = 'action' | 'record' | 'ignore';
export type InboundTriageRecord = {
  recordedAtIso: string;
  category: InboundTriageCategory;
  issueUrl: string | null;
  message: InboundMessage;
  candidates?: InboundTriageRecordCandidate[];
};
export type InboundWakeReason =
  'actionOnExistingTask' | 'threadMatchedWoken' | 'ownerReplyTaskRouted';
export type InboundMessageSource = {
  channel: InboundChannelKind;
  messageId: string;
};
export type InboundWakePending = {
  issueUrl: string;
  recordedAtIso: string;
  reason?: InboundWakeReason;
  messageSource?: InboundMessageSource;
};
