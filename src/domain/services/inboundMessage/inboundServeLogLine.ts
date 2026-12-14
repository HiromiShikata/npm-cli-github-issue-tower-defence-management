export const inboundServeLogLine = (input: {
  source: 'gmail' | 'chat';
  messageId: string;
  receivedAtIso: string;
  publishTimeIso: string;
  processedAtIso: string;
  outcome: string;
  reason?: string;
  triageInputTokens: number;
  triageOutputTokens: number;
  dryRun: boolean;
}): string => {
  const reason = input.reason
    ?.slice(0, 300)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer <redacted>')
    .replace(/(?:ya29\.|sk-ant-|1\/\/)[A-Za-z0-9._~+/=-]+/g, '<redacted>')
    .replace(
      /(token|secret|password|key)(["']?\s*[:=]\s*["']?)([^\s"',}]+)/gi,
      '$1$2<redacted>',
    );
  return `${JSON.stringify(
    reason === undefined ? input : { ...input, reason },
  )}\n`;
};
