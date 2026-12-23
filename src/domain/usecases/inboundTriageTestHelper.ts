import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';

export const withDistinctiveNameExtraction =
  (
    triage: InboundTriageRepository['runTriage'],
  ): InboundTriageRepository['runTriage'] =>
  async (input) =>
    input.prompt.includes('{"names": string[]}')
      ? { rawText: '{"names":[]}', inputTokens: 0, outputTokens: 0 }
      : triage(input);
