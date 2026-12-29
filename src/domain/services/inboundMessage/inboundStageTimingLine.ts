export type InboundStageTimingInput = {
  source: 'gmail' | 'chat';
  messageId: string;
  publishTimeIso: string;
  receivedAtIso: string;
  historyFetchedAtIso: string | null;
  pullStartedAtIso: string | null;
  pullEndedAtIso: string | null;
  lockAcquiredAtIso: string | null;
  candidateSearchStartedAtIso: string | null;
  candidateSearchEndedAtIso: string | null;
  triageStartedAtIso: string | null;
  triageEndedAtIso: string | null;
  githubWrittenAtIso: string | null;
  outcome: string;
  dryRun: boolean;
};

export const inboundStageTimingLine = (
  input: InboundStageTimingInput,
): string => `${JSON.stringify(input)}\n`;
