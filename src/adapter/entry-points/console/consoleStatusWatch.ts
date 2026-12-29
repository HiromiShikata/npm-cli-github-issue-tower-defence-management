import type { ConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';
export type ConsoleStatusWatchItem = {
  url: string;
  itemId: string;
  status: string | null;
  isClosed: boolean;
};
export type ConsoleStatusWatchDeps = {
  listPjcodes: () => string[];
  hasOpenPage: (pjcode: string) => boolean;
  resolveWatchTarget: (
    pjcode: string,
  ) => Promise<{
    projectUrl: string;
    statusFieldId: string;
    token: string;
  } | null>;
  readCachedItems: (pjcode: string) => Promise<ConsoleStatusWatchItem[] | null>;
  applyStatus: (pjcode: string, url: string, status: string) => Promise<void>;
  rewriteLists: (pjcode: string) => Promise<'wrote' | 'skipped'>;
  rereadUrls: (urls: string[]) => Promise<void>;
  rateLimitPause: ConsoleGithubRateLimitPause;
  fetch: typeof fetch;
  log: (message: string) => void;
  now: () => number;
};
const statuses = [
  'Awaiting Owner',
  'Failed Preparation',
  'Todo by human',
  'In Tmux by human',
];
const parseItems = (body: unknown): ConsoleStatusWatchItem[] => {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('items' in body) ||
    !Array.isArray(body.items)
  )
    return [];
  return body.items.flatMap((item) => {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('node_id' in item) ||
      !('content' in item)
    )
      return [];
    const content = item.content;
    if (
      typeof content !== 'object' ||
      content === null ||
      typeof content.html_url !== 'string'
    )
      return [];
    const fields =
      'fields' in item && Array.isArray(item.fields) ? item.fields : [];
    const field = fields.find(
      (value: unknown) =>
        typeof value === 'object' && value !== null && 'value' in value,
    );
    const value =
      field && typeof field === 'object' && field !== null && 'value' in field
        ? field.value
        : null;
    const status =
      typeof value === 'object' &&
      value !== null &&
      'name' in value &&
      typeof value.name === 'string'
        ? value.name
        : null;
    return [
      {
        url: content.html_url,
        itemId: String(item.node_id),
        status,
        isClosed: false,
      },
    ];
  });
};
export const createConsoleStatusWatch = (deps: ConsoleStatusWatchDeps) => {
  const etags = new Map<string, string>();
  const lastRun = new Map<string, number>();
  const running = new Set<string>();
  const failed = new Set<string>();
  const run = async (pjcode: string): Promise<void> => {
    if (running.has(pjcode) || deps.rateLimitPause.isPaused(pjcode)) return;
    running.add(pjcode);
    const started = deps.now();
    let requests = 0;
    let failedRun = false;
    try {
      const target = await deps.resolveWatchTarget(pjcode);
      if (target === null) return;
      const cached = await deps.readCachedItems(pjcode);
      if (cached === null) return;
      const all: ConsoleStatusWatchItem[] = [];
      let next: string | null = target.projectUrl
        .replace('github.com', 'api.github.com')
        .replace('/projects/', '/projectsV2/');
      let unchanged = true;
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
        const requestUrl: string = `${next}${next.includes('?') ? '&' : '?'}q=${encodeURIComponent(`status:${statuses.map((status) => `"${status}"`).join(',')}`)}&fields=${encodeURIComponent(target.statusFieldId)}&per_page=100`;
        const response: Response = await deps.fetch(requestUrl, { headers });
        requests++;
        if (response.status === 304) {
          notModified++;
          next = null;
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
        all.push(...parseItems(await response.json()));
        const link: string = response.headers.get('link') ?? '';
        const match: RegExpMatchArray | null = link.match(
          /<([^>]+)>;\s*rel="next"/,
        );
        next = match?.[1] ?? null;
        page++;
      }
      if (notModified === page && page > 0) return;
      const byUrl = new Map(cached.map((item) => [item.url, item]));
      const current = new Map(all.map((item) => [item.url, item]));
      const reread: string[] = [];
      for (const item of all) {
        const old = byUrl.get(item.url);
        if (old === undefined) reread.push(item.url);
        else if (old.status !== item.status && item.status !== null) {
          await deps.applyStatus(pjcode, item.url, item.status);
          unchanged = false;
        }
      }
      for (const item of cached)
        if (!current.has(item.url) && !item.isClosed && item.status !== null)
          reread.push(item.url);
      if (reread.length > 0) {
        await deps.rereadUrls(reread);
        unchanged = false;
      }
      if (!unchanged) await deps.rewriteLists(pjcode);
      failed.delete(pjcode);
      if (notModified > 0)
        deps.log(`status watch 304 project=${pjcode} count=${notModified}`);
    } catch (error) {
      failedRun = true;
      failed.add(pjcode);
      deps.log(
        `status watch project=${pjcode} failed ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    } finally {
      lastRun.set(pjcode, deps.now());
      running.delete(pjcode);
      if (!failedRun)
        deps.log(
          `status watch project=${pjcode} durationMs=${deps.now() - started} requests=${requests}`,
        );
    }
  };
  return {
    tick: async (): Promise<void> => {
      const now = deps.now();
      await Promise.all(
        deps.listPjcodes().map((pjcode) => {
          const interval = deps.hasOpenPage(pjcode) ? 5_000 : 60_000;
          return now - (lastRun.get(pjcode) ?? -Infinity) >= interval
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
  const timer = setInterval(() => {
    void createConsoleStatusWatch(deps).tick();
  }, 5_000);
  timer.unref();
  return () => clearInterval(timer);
};
