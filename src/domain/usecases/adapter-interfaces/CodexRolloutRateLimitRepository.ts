import { CodexSevenDayRateLimitObservation } from '../dashboard/CodexSevenDayWindowUseCase';

export type CodexRolloutRateLimitReadResult = {
  observation: CodexSevenDayRateLimitObservation | null;
  errorMessages: string[];
  usageLimitReached?: boolean;
  usageLimitResetsAtEpochSeconds?: number | null;
};

export type CodexRolloutRateLimitRepository = {
  readLatestSevenDayRateLimit: (
    codexHomeDirectory: string,
  ) => CodexRolloutRateLimitReadResult;
};
