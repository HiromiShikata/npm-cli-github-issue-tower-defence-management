import type { Issue } from '../../../domain/entities/Issue';
import type { ConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

export type ConsoleStatusChangeTrigger = 'api' | 'watch';
export type ConsoleStatusChangeProcessorDeps = {
  resolvePjcodeOfUrl: (url: string) => Promise<string | null>;
  readIssue: (pjcode: string, url: string) => Promise<Issue | null>;
  writeIssue: (
    pjcode: string,
    url: string,
    issue: Issue | null,
  ) => Promise<void>;
  rewriteLists: (pjcode: string) => Promise<'wrote' | 'skipped'>;
  rateLimitPause: ConsoleGithubRateLimitPause;
  log: (message: string) => void;
  now: () => number;
};

export const createConsoleStatusChangeProcessor = (
  deps: ConsoleStatusChangeProcessorDeps,
) => {
  const pending = new Map<
    string,
    { operation: Promise<void>; repeat: boolean }
  >();
  const process = async (
    url: string,
    trigger: ConsoleStatusChangeTrigger,
  ): Promise<void> => {
    const existing = pending.get(url);
    if (existing !== undefined) {
      existing.repeat = true;
      await existing.operation;
      return;
    }
    const entry: { operation: Promise<void>; repeat: boolean } = {
      operation: Promise.resolve(),
      repeat: false,
    };
    const operation = (async () => {
      do {
        entry.repeat = false;
        const started = deps.now();
        const pjcode = await deps.resolvePjcodeOfUrl(url);
        if (pjcode === null) {
          deps.log(`status change dropped: unconfigured url ${url}`);
          return;
        }
        if (deps.rateLimitPause.isPaused(pjcode)) return;
        try {
          const issue = await deps.readIssue(pjcode, url);
          if (issue === null) await deps.writeIssue(pjcode, url, null);
          else await deps.writeIssue(pjcode, url, issue);
          const result = await deps.rewriteLists(pjcode);
          deps.log(
            `status change project=${pjcode} trigger=${trigger} durationMs=${deps.now() - started} ${result} requests=1`,
          );
        } catch (error) {
          deps.rateLimitPause.recordFailure(pjcode, error);
          const message =
            error instanceof Error
              ? error.message.replace(
                  /token\s*[=:]\s*\S+/gi,
                  'token=[redacted]',
                )
              : 'unknown error';
          deps.log(
            `status change project=${pjcode} trigger=${trigger} durationMs=${deps.now() - started} skipped requests=1 failed ${message}`,
          );
        }
      } while (entry.repeat);
    })();
    entry.operation = operation;
    pending.set(url, entry);
    try {
      await operation;
    } finally {
      if (pending.get(url) === entry) pending.delete(url);
    }
  };
  return {
    submit: async (
      urls: string[],
      trigger: ConsoleStatusChangeTrigger,
    ): Promise<void> => {
      await Promise.all(urls.map((url) => process(url, trigger)));
    },
  };
};
