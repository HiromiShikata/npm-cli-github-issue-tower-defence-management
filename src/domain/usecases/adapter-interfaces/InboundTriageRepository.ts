export type InboundTriageRunResult = {
  rawText: string;
  inputTokens: number;
  outputTokens: number;
};

export interface InboundTriageRepository {
  runTriage(input: {
    model: string;
    prompt: string;
    items?: readonly InboundTriageBatchItem[];
  }): Promise<InboundTriageRunResult>;
}
import type { InboundTriageBatchItem } from '../../services/inboundMessage/inboundTriage';
