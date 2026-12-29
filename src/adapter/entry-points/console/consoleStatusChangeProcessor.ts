import type { Issue } from '../../../domain/entities/Issue';
import type { ConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

export type ConsoleStatusChangeTrigger = 'api' | 'watch';
export type ConsoleStatusChangeProcessorDeps = {
  resolvePjcodeOfUrl: (url: string) => Promise<string | null>;
  readIssue: (
    pjcode: string,
    url: string,
    onRequest: () => void,
  ) => Promise<Issue | null>;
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
    { operation: Promise<boolean>; repeat: boolean }
  >();
  const projectRewrites = new Map<string, Promise<'wrote' | 'skipped'>>();
  const process = async (
    url: string,
    trigger: ConsoleStatusChangeTrigger,
  ): Promise<boolean> => {
    const existing = pending.get(url);
    if (existing !== undefined) {
      existing.repeat = true;
      return existing.operation;
    }
    const entry: { operation: Promise<boolean>; repeat: boolean } = {
      operation: Promise.resolve(true),
      repeat: false,
    };
    const operation = (async () => {
      let succeeded: boolean;
      do {
        entry.repeat = false;
        const started = deps.now();
        let pjcode: string | null;
        try {
          pjcode = await deps.resolvePjcodeOfUrl(url);
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message.replace(
                  /token\s*[=:]\s*\S+/gi,
                  'token=[redacted]',
                )
              : 'unknown error';
          deps.log(`status change dropped: resolver failed ${message}`);
          throw error;
        }
        if (pjcode === null) {
          deps.log(`status change dropped: unconfigured url ${url}`);
          return true;
        }
        if (deps.rateLimitPause.isPaused(pjcode)) return false;
        let requests = 0;
        try {
          const issue = await deps.readIssue(pjcode, url, () => {
            requests++;
          });
          if (issue === null) await deps.writeIssue(pjcode, url, null);
          else await deps.writeIssue(pjcode, url, issue);
          const previousRewrite =
            projectRewrites.get(pjcode) ??
            Promise.resolve<'wrote' | 'skipped'>('skipped');
          const rewrite = previousRewrite
            .catch(() => 'skipped' as const)
            .then(() => deps.rewriteLists(pjcode));
          projectRewrites.set(pjcode, rewrite);
          const result = await rewrite;
          if (projectRewrites.get(pjcode) === rewrite)
            projectRewrites.delete(pjcode);
          deps.log(
            `status change project=${pjcode} trigger=${trigger} durationMs=${deps.now() - started} ${result} requests=${requests}`,
          );
          succeeded = true;
        } catch (error) {
          succeeded = false;
          deps.rateLimitPause.recordFailure(pjcode, error);
          const message =
            error instanceof Error
              ? error.message.replace(
                  /token\s*[=:]\s*\S+/gi,
                  'token=[redacted]',
                )
              : 'unknown error';
          deps.log(
            `status change project=${pjcode} trigger=${trigger} durationMs=${deps.now() - started} skipped requests=${requests} failed ${message}`,
          );
        }
      } while (entry.repeat);
      return succeeded;
    })();
    entry.operation = operation;
    pending.set(url, entry);
    try {
      return await operation;
    } finally {
      if (pending.get(url) === entry) pending.delete(url);
    }
  };
  return {
    submit: async (
      urls: string[],
      trigger: ConsoleStatusChangeTrigger,
    ): Promise<boolean> => {
      const results = await Promise.all(
        urls.map(async (url) => {
          try {
            return await process(url, trigger);
          } catch {
            return false;
          }
        }),
      );
      return results.every(Boolean);
    },
  };
};
