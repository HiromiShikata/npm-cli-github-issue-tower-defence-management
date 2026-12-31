import type { ConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';
import {
  AWAITING_OWNER_STATUS_NAME,
  FAILED_PREPARATION_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../../../domain/entities/WorkflowStatus';
export type ConsoleStatusWatchItem = {
  url: string;
  itemId: string;
  status: string | null;
  isClosed: boolean;
};
export type ConsoleStatusWatchDeps = {
  listPjcodes: () => string[];
  hasOpenPage: (pjcode: string) => boolean;
  resolveWatchTarget: (pjcode: string) => Promise<{
    projectUrl: string;
    statusFieldId: string;
    token: string;
  } | null>;
  readCachedItems: (pjcode: string) => Promise<ConsoleStatusWatchItem[] | null>;
  applyStatus: (pjcode: string, url: string, status: string) => Promise<void>;
  rewriteLists: (pjcode: string) => Promise<'wrote' | 'skipped'>;
  hasFailedRewrite?: (pjcode: string) => boolean;
  rereadUrls: (urls: string[]) => Promise<boolean | void>;
  rateLimitPause: ConsoleGithubRateLimitPause;
  fetch: typeof fetch;
  log: (message: string) => void;
  now: () => number;
};
const OPEN_PAGE_WATCH_INTERVAL_MS = 3_000;
const CLOSED_PAGE_WATCH_INTERVAL_MS = 60_000;
const TIMER_JITTER_TOLERANCE_MS = 500;
const statuses = [
  AWAITING_OWNER_STATUS_NAME,
  FAILED_PREPARATION_STATUS_NAME,
  TODO_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const parseItems = (
  body: unknown,
  statusFieldId: string | number,
): ConsoleStatusWatchItem[] => {
  if (!Array.isArray(body)) return [];
  return body.flatMap((item) => {
    if (!isRecord(item) || !('node_id' in item) || !('content' in item))
      return [];
    const content = item.content;
    if (!isRecord(content) || typeof content.html_url !== 'string') return [];
    const fields: unknown[] =
      'fields' in item && Array.isArray(item.fields) ? item.fields : [];
    const field = fields.find(
      (value: unknown) =>
        typeof value === 'object' &&
        value !== null &&
        'id' in value &&
        value.id === statusFieldId,
    );
    const value =
      field && typeof field === 'object' && field !== null && 'value' in field
        ? field.value
        : null;
    const status =
      typeof value === 'object' &&
      value !== null &&
      'name' in value &&
      typeof value.name === 'object' &&
      value.name !== null &&
      'raw' in value.name &&
      typeof value.name.raw === 'string'
        ? value.name.raw
        : null;
    return [
      {
        url: content.html_url,
        itemId: String(item.node_id),
        status,
        isClosed: 'state' in content && content.state === 'closed',
      },
    ];
  });
};
export const createConsoleStatusWatch = (deps: ConsoleStatusWatchDeps) => {
  const etags = new Map<string, string>();
  const nextLinks = new Map<string, string | null>();
  const pageItems = new Map<string, ConsoleStatusWatchItem[]>();
  const lastRun = new Map<string, number>();
  const lastNotModifiedLog = new Map<string, number>();
  const notModifiedCounts = new Map<string, number>();
  const sumNotModified = (pjcode: string, count: number): void => {
    const total = (notModifiedCounts.get(pjcode) ?? 0) + count;
    if (deps.now() - (lastNotModifiedLog.get(pjcode) ?? -Infinity) >= 60_000) {
      lastNotModifiedLog.set(pjcode, deps.now());
      notModifiedCounts.set(pjcode, 0);
      deps.log(`status watch 304 project=${pjcode} count=${total}`);
    } else notModifiedCounts.set(pjcode, total);
  };
  const fieldIds = new Map<string, number>();
  const running = new Set<string>();
  const failed = new Set<string>();
  const run = async (pjcode: string): Promise<void> => {
    if (running.has(pjcode)) return;
    const started = deps.now();
    if (deps.rateLimitPause.isPaused(pjcode)) {
      deps.log(
        `status watch project=${pjcode} trigger=watch durationMs=${deps.now() - started} skipped requests=0 paused`,
      );
      return;
    }
    running.add(pjcode);
    let requests = 0;
    let failedRun = false;
    let silentRun = false;
    let writeResult: 'wrote' | 'skipped' = 'skipped';
    const needsRewrite = (): boolean =>
      failed.has(pjcode) || (deps.hasFailedRewrite?.(pjcode) ?? false);
    try {
      const target = await deps.resolveWatchTarget(pjcode);
      if (target === null) return;
      const cached = await deps.readCachedItems(pjcode);
      if (cached === null) return;
      const all: ConsoleStatusWatchItem[] = [];
      let next: string | null = target.projectUrl
        .replace('github.com', 'api.github.com')
        .replace('/projects/', '/projectsV2/');
      let fieldId = fieldIds.get(pjcode);
      if (fieldId === undefined) {
        const fieldsResponse = await deps.fetch(`${next}/fields?per_page=100`, {
          headers: {
            authorization: `Bearer ${target.token}`,
            accept: 'application/vnd.github+json',
          },
        });
        requests++;
        if (!fieldsResponse.ok) {
          if (fieldsResponse.status === 429 || fieldsResponse.status === 403)
            deps.rateLimitPause.recordFailure(pjcode, fieldsResponse);
          throw new Error(
            `watch fields request failed with status ${fieldsResponse.status}`,
          );
        }
        const fieldsBody: unknown = await fieldsResponse.json();
        const candidates: unknown[] = Array.isArray(fieldsBody)
          ? fieldsBody
          : [];
        const field = candidates.find(
          (value) =>
            typeof value === 'object' &&
            value !== null &&
            'node_id' in value &&
            value.node_id === target.statusFieldId &&
            'id' in value &&
            typeof value.id === 'number',
        );
        if (
          field === undefined ||
          typeof field !== 'object' ||
          field === null ||
          !('id' in field) ||
          typeof field.id !== 'number'
        )
          throw new Error('status field was not found');
        fieldId = field.id;
        fieldIds.set(pjcode, field.id);
      }
      if (fieldId === undefined) throw new Error('status field was not found');
      let appliedStatus = false;
      let page = 0;
      let notModified = 0;
      while (next !== null) {
        const headers: Record<string, string> = {
          authorization: `Bearer ${target.token}`,
          accept: 'application/vnd.github+json',
        };
        const tag = etags.get(`${pjcode}:${page}`);
        if (tag !== undefined && !failed.has(pjcode))
          headers['if-none-match'] = tag;
        const requestUrl: string = next.includes('?')
          ? next
          : `${next}/items?q=${encodeURIComponent(`status:${statuses.map((status) => `"${status}"`).join(',')}`)}&fields=${String(fieldId)}&per_page=100`;
        const response: Response = await deps.fetch(requestUrl, { headers });
        requests++;
        if (response.status === 304) {
          notModified++;
          all.push(...(pageItems.get(`${pjcode}:${page}`) ?? []));
          next = nextLinks.get(`${pjcode}:${page}`) ?? null;
          page++;
          continue;
        }
        if (!response.ok) {
          if (response.status === 429 || response.status === 403)
            deps.rateLimitPause.recordFailure(pjcode, response);
          throw new Error(
            `watch request failed with status ${response.status}`,
          );
        }
        const nextTag = response.headers.get('etag');
        if (nextTag !== null) etags.set(`${pjcode}:${page}`, nextTag);
        const items = parseItems(await response.json(), Number(fieldId));
        pageItems.set(`${pjcode}:${page}`, items);
        all.push(...items);
        const link: string = response.headers.get('link') ?? '';
        const match: RegExpMatchArray | null = link.match(
          /<([^>]+)>;\s*rel="next"/,
        );
        next = match?.[1] ?? null;
        nextLinks.set(`${pjcode}:${page}`, next);
        page++;
      }
      if (notModified === page && page > 0) {
        sumNotModified(pjcode, notModified);
        silentRun = true;
        if (appliedStatus || needsRewrite())
          writeResult = await deps.rewriteLists(pjcode);
        return;
      }
      const byUrl = new Map(cached.map((item) => [item.url, item]));
      const current = new Map(all.map((item) => [item.url, item]));
      const reread: string[] = [];
      for (const item of all) {
        const old = byUrl.get(item.url);
        if (old === undefined) {
          if (!item.isClosed) reread.push(item.url);
        } else if (old.status !== item.status && item.status !== null) {
          await deps.applyStatus(pjcode, item.url, item.status);
          appliedStatus = true;
        }
      }
      for (const item of cached)
        if (
          !current.has(item.url) &&
          !item.isClosed &&
          statuses.some((status) => status === item.status)
        )
          reread.push(item.url);
      if (reread.length > 0) {
        const rereadSucceeded = await deps.rereadUrls(reread);
        if (rereadSucceeded === false) {
          for (const key of etags.keys())
            if (key.startsWith(`${pjcode}:`)) {
              etags.delete(key);
              nextLinks.delete(key);
              pageItems.delete(key);
            }
        }
      }
      if (appliedStatus || needsRewrite())
        writeResult = await deps.rewriteLists(pjcode);
      failed.delete(pjcode);
      if (notModified > 0) sumNotModified(pjcode, notModified);
    } catch (error) {
      failedRun = true;
      failed.add(pjcode);
      for (const key of etags.keys())
        if (key.startsWith(`${pjcode}:`)) {
          etags.delete(key);
          nextLinks.delete(key);
          pageItems.delete(key);
        }
      deps.log(
        `status watch project=${pjcode} trigger=watch durationMs=${deps.now() - started} skipped requests=${requests} failed ${(error instanceof Error ? error.message : 'unknown error').replace(/token\s*[=:]\s*\S+/gi, 'token=[redacted]')}`,
      );
    } finally {
      lastRun.set(pjcode, started);
      running.delete(pjcode);
      if (!failedRun && !silentRun)
        deps.log(
          `status watch project=${pjcode} trigger=watch durationMs=${deps.now() - started} ${writeResult} requests=${requests}`,
        );
    }
  };
  return {
    tick: async (timerJitterToleranceMs = 0): Promise<void> => {
      const now = deps.now();
      await Promise.all(
        deps.listPjcodes().map((pjcode) => {
          const interval = deps.hasOpenPage(pjcode)
            ? OPEN_PAGE_WATCH_INTERVAL_MS
            : CLOSED_PAGE_WATCH_INTERVAL_MS;
          const elapsed = now - (lastRun.get(pjcode) ?? -Infinity);
          return elapsed >= interval - timerJitterToleranceMs
            ? run(pjcode)
            : Promise.resolve();
        }),
      );
    },
  };
};
export const startConsoleStatusWatch = (
  deps: ConsoleStatusWatchDeps,
): (() => void) => {
  const watch = createConsoleStatusWatch(deps);
  const timer = setInterval(() => {
    void watch.tick(TIMER_JITTER_TOLERANCE_MS);
  }, OPEN_PAGE_WATCH_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
};
