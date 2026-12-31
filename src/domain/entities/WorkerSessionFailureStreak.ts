export type WorkerSessionFailureStreak = {
  terminalReason: string;
  consecutiveFailureCount: number;
  lastFailureAtEpochMs?: number;
};
