export const inboundServeLogLine = (input: {
  source: 'gmail' | 'chat';
  messageId: string;
  receivedAtIso: string;
  publishTimeIso: string;
  processedAtIso: string;
  outcome: string;
  triageInputTokens: number;
  triageOutputTokens: number;
  dryRun: boolean;
}): string => `${JSON.stringify(input)}\n`;
