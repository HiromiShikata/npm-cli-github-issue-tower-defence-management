import type { InboundMessage } from './InboundMessage';
import type { InboundTriageCategory } from './InboundTriageRecord';

export type PendingFollowUp = {
  message: InboundMessage;
  correctCategory: InboundTriageCategory;
  correctIssueUrl: string | null;
  reason: string;
  writtenByPerson?: boolean;
};
