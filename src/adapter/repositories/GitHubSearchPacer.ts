export const GITHUB_SEARCH_REQUEST_INTERVAL_MILLISECONDS = 2100;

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
  private holdCount = 0;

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

  holdFor(milliseconds: number): void {
    if (milliseconds <= 0) return;
    this.holdCount += 1;
    this.nextAllowedMilliseconds = Math.max(
      this.nextAllowedMilliseconds,
      this.now() + milliseconds,
    );
  }

  async beforeRequest(): Promise<void> {
    let holdCountAtReservation: number;
    do {
      holdCountAtReservation = this.holdCount;
      const currentMilliseconds = this.now();
      const requestStartMilliseconds = Math.max(
        currentMilliseconds,
        this.nextAllowedMilliseconds,
      );
      this.nextAllowedMilliseconds =
        requestStartMilliseconds + this.intervalMilliseconds;
      await this.sleep(requestStartMilliseconds - currentMilliseconds);
    } while (holdCountAtReservation !== this.holdCount);
  }
}
