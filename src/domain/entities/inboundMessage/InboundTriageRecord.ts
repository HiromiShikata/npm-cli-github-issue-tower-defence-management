import type { InboundMessage } from './InboundMessage';
export type InboundTriageCategory = 'action' | 'record' | 'ignore';
export type InboundTriageRecord = {
  recordedAtIso: string;
  category: InboundTriageCategory;
  issueUrl: string | null;
  message: InboundMessage;
  noticeBatch?: boolean;
};
export type InboundWakePending = { issueUrl: string; recordedAtIso: string };
