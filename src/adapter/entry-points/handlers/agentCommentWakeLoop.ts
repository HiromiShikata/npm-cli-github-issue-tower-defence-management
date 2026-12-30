export const AGENT_COMMENT_WAKE_INTERVAL_MILLISECONDS = 30 * 1000;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const startAgentCommentWakeLoop = (params: {
  run: () => Promise<void>;
  intervalMilliseconds: number;
  logError: (message: string) => void;
}): (() => Promise<void>) => {
  let inFlight: Promise<void> | null = null;
  const run = (): void => {
    if (inFlight !== null) return;
    inFlight = params
      .run()
      .catch((error: unknown) => {
        params.logError(`agent comment wake check failed: ${messageOf(error)}`);
      })
      .finally(() => {
        inFlight = null;
      });
  };
  run();
  const timer = setInterval(() => {
    run();
  }, params.intervalMilliseconds);
  return async () => {
    clearInterval(timer);
    await inFlight;
  };
};
