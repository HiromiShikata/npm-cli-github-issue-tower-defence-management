export const GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS = 2100;
export const SEARCH_RATE_LIMIT_MAXIMUM_WAITS = 20;

type GitHubSearchPacerOptions = {
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  intervalMilliseconds?: number;
};

export class GitHubSearchPacer {
  private readonly nowFunction: () => number;
  private readonly sleepFunction: (milliseconds: number) => Promise<void>;
  private readonly intervalMilliseconds: number;
  private nextAllowedMilliseconds = 0;

  constructor(options: GitHubSearchPacerOptions = {}) {
    this.nowFunction = options.now ?? (() => Date.now());
    this.sleepFunction =
      options.sleep ??
      ((milliseconds) =>
        new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
    this.intervalMilliseconds =
      options.intervalMilliseconds ??
      GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS;
  }

  now(): number {
    return this.nowFunction();
  }

  async sleep(milliseconds: number): Promise<void> {
    if (milliseconds <= 0) return;
    await this.sleepFunction(milliseconds);
  }

  async beforeRequest(): Promise<void> {
    const currentMilliseconds = this.now();
    const requestStartMilliseconds = Math.max(
      currentMilliseconds,
      this.nextAllowedMilliseconds,
    );
    this.nextAllowedMilliseconds =
      requestStartMilliseconds + this.intervalMilliseconds;
    await this.sleep(requestStartMilliseconds - currentMilliseconds);
  }
}
