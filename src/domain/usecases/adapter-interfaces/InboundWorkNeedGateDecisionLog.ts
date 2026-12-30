export type InboundWorkNeedGateDecisionRecord = {
  messageId: string;
  sender: string;
  subject: string;
  outcome: 'judged' | 'failed';
  workNeeded: boolean | null;
  duty: string | null;
  reason: string | null;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  timestamp: string;
  error: string | null;
};

export interface InboundWorkNeedGateDecisionLog {
  append(record: InboundWorkNeedGateDecisionRecord): Promise<unknown>;
}

export type InboundWorkNeedGateSkippedMessageRecord = {
  messageId: string;
  sender: string;
  subject: string;
  receivedAt: string;
  reason?:
    | 'gateIgnored'
    | 'gateRecorded'
    | 'triageRecordWithoutDestination'
    | 'triageIgnoreWithoutDestination';
};

export interface InboundWorkNeedGateSkippedMessageLog {
  append(record: InboundWorkNeedGateSkippedMessageRecord): Promise<unknown>;
}
