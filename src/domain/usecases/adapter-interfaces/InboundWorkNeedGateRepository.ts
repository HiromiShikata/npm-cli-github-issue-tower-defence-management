export type InboundWorkNeedGateRequest = {
  model: string;
  systemPrompt: string;
  userPrompt: string;
};

export type InboundWorkNeedGateRunResult = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
};

export interface InboundWorkNeedGateRepository {
  judge(
    request: InboundWorkNeedGateRequest,
  ): Promise<InboundWorkNeedGateRunResult>;
}
