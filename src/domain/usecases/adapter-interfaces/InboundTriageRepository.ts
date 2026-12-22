export type InboundTriageRunResult = {
  rawText: string;
  inputTokens: number;
  outputTokens: number;
};

export interface InboundTriageRepository {
  runTriage(input: {
    model: string;
    prompt: string;
  }): Promise<InboundTriageRunResult>;
}
