import type { Issue } from '../../../domain/entities/Issue';
import type { ConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

export type ConsoleStatusChangeTrigger = 'api' | 'watch';
export type ProjectItemReadOutcome =
  | { itemId: string; outcome: 'issue'; issue: Issue }
  | {
      itemId: string;
      outcome: 'deleted' | 'draft' | 'otherProject' | 'unreadable';
    };
export type ConsoleStatusChangeItemsRequest = {
  projectId: string;
  itemIds: string[];
};
export type ConsoleStatusChangeProcessorDeps = {
  resolvePjcodeOfProjectId?: (projectId: string) => Promise<string | null>;
  readProjectItems?: (
    pjcode: string,
    projectId: string,
    itemIds: string[],
    onRequest: () => void,
  ) => Promise<ProjectItemReadOutcome[]>;
  writeProjectItem?: (
    pjcode: string,
    itemId: string,
    issue: Issue | null,
  ) => Promise<void>;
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
        if (deps.rateLimitPause.isPaused(pjcode)) {
          deps.log(
            `status change project=${pjcode} trigger=${trigger} durationMs=${deps.now() - started} skipped requests=0 paused`,
          );
          return false;
        }
        let requests = 0;
        try {
          const issue = await deps.readIssue(pjcode, url, () => {
            requests++;
          });
          if (issue === null) await deps.writeIssue(pjcode, url, null);
          else await deps.writeIssue(pjcode, url, issue);
          const result = await deps.rewriteLists(pjcode);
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
  const writeItems = async (
    request: ConsoleStatusChangeItemsRequest,
    trigger: ConsoleStatusChangeTrigger,
  ): Promise<boolean> => {
    const { resolvePjcodeOfProjectId, readProjectItems, writeProjectItem } =
      deps;
    if (
      resolvePjcodeOfProjectId === undefined ||
      readProjectItems === undefined ||
      writeProjectItem === undefined
    ) {
      deps.log(
        `status change dropped: item deps are not configured for projectId ${request.projectId}`,
      );
      return false;
    }
    const pjcode = await resolvePjcodeOfProjectId(request.projectId).catch(
      (error: unknown) => {
        const message =
          error instanceof Error
            ? error.message.replace(/token\s*[=:]\s*\S+/gi, 'token=[redacted]')
            : 'unknown error';
        deps.log(
          `status change dropped: project lookup failed projectId=${request.projectId} trigger=${trigger} ${message}`,
        );
        return undefined;
      },
    );
    if (pjcode === undefined) return false;
    if (pjcode === null) {
      deps.log(
        `status change dropped: unconfigured projectId ${request.projectId}`,
      );
      return true;
    }
    if (deps.rateLimitPause.isPaused(pjcode)) {
      deps.log(
        `status change project=${pjcode} trigger=${trigger} items=${request.itemIds.length} skipped requests=0 paused`,
      );
      return false;
    }
    const started = deps.now();
    let requests = 0;
    try {
      const outcomes = await readProjectItems(
        pjcode,
        request.projectId,
        request.itemIds,
        () => {
          requests++;
        },
      );
      const itemFailures: unknown[] = [];
      for (const outcome of outcomes) {
        try {
          if (outcome.outcome === 'issue')
            await writeProjectItem(pjcode, outcome.itemId, outcome.issue);
          else if (outcome.outcome === 'deleted')
            await writeProjectItem(pjcode, outcome.itemId, null);
          else
            deps.log(
              `status change skipped item ${outcome.itemId} project=${pjcode} reason=${outcome.outcome}`,
            );
        } catch (error) {
          itemFailures.push(error);
        }
      }
      const result = await deps.rewriteLists(pjcode);
      deps.log(
        `status change project=${pjcode} trigger=${trigger} items=${request.itemIds.length} durationMs=${deps.now() - started} ${result} requests=${requests}`,
      );
      for (const error of itemFailures) {
        deps.rateLimitPause.recordFailure(pjcode, error);
        const message =
          error instanceof Error
            ? error.message.replace(/token\s*[=:]\s*\S+/gi, 'token=[redacted]')
            : 'unknown error';
        deps.log(
          `status change project=${pjcode} trigger=${trigger} items=${request.itemIds.length} durationMs=${deps.now() - started} item write failed ${message}`,
        );
      }
      return itemFailures.length === 0;
    } catch (error) {
      deps.rateLimitPause.recordFailure(pjcode, error);
      const message =
        error instanceof Error
          ? error.message.replace(/token\s*[=:]\s*\S+/gi, 'token=[redacted]')
          : 'unknown error';
      deps.log(
        `status change project=${pjcode} trigger=${trigger} items=${request.itemIds.length} durationMs=${deps.now() - started} skipped requests=${requests} failed ${message}`,
      );
      return false;
    }
  };
  const itemTails = new Map<string, Promise<void>>();
  const submitItems = (
    request: ConsoleStatusChangeItemsRequest,
    trigger: ConsoleStatusChangeTrigger,
  ): Promise<boolean> => {
    const itemIds = [...new Set(request.itemIds)];
    const previous = Promise.all(
      itemIds.map((itemId) => itemTails.get(itemId) ?? Promise.resolve()),
    );
    const operation = previous.then(() => writeItems(request, trigger));
    const settled = operation.then(
      () => undefined,
      () => undefined,
    );
    for (const itemId of itemIds) itemTails.set(itemId, settled);
    void settled.then(() => {
      for (const itemId of itemIds)
        if (itemTails.get(itemId) === settled) itemTails.delete(itemId);
    });
    return operation;
  };
  return {
    submitItems,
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
