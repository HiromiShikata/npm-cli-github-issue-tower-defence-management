import type { InboundSkipReason } from './inboundMessageSkip';

export const inboundSkipLogLine = (input: {
  source: 'gmail' | 'chat';
  messageId: string;
  reason: InboundSkipReason;
  dryRun: boolean;
}): string =>
  `${JSON.stringify({
    source: input.source,
    messageId: input.messageId,
    outcome: 'skipped',
    reason: input.reason,
    dryRun: input.dryRun,
  })}\n`;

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
  const reason =
    input.reason === undefined ? undefined : redactInboundReason(input.reason);
  return `${JSON.stringify(
    reason === undefined ? input : { ...input, reason },
  )}\n`;
};
export const redactInboundReason = (reason: string): string =>
  reason
    .slice(0, 300)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer <redacted>')
    .replace(/(?:ya29\.|sk-ant-|1\/\/)[A-Za-z0-9._~+/=-]+/g, '<redacted>')
    .replace(/(?:xox[bpe]-|xapp-)[A-Za-z0-9-]{10,}/g, '<redacted>')
    .replace(
      /(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_-]{20,}/g,
      '<redacted>',
    )
    .replace(
      /(token|secret|password|key)(["']?\s*[:=]\s*["']?)([^\s"',}]+)/gi,
      '$1$2<redacted>',
    );
