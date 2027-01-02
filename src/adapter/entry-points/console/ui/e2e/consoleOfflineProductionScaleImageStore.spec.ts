import { readdir, readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleTaskUrls,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const LATENCY_SCALE = 11.5;
const STORE_WINDOW_MS = (10 * 60 * 1000) / LATENCY_SCALE;
const PRODUCTION_SCALE_TASK_DETAIL: ConsoleE2eProductionScaleTaskDetailOptions =
  {
    openItemCount: 405,
    iceboxItemCount: 484,
    doneItemCount: 387,
    storyCount: 48,
    imagesPerItem: 3,
    bodyDelayMs: Math.round(285 / LATENCY_SCALE),
    commentDelayMs: Math.round(242 / LATENCY_SCALE),
    imageDelayMs: Math.round(239 / LATENCY_SCALE),
    imageBytes: 2048,
  };

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(
    async () => {
      const registration = await navigator.serviceWorker.ready;
      return (
        registration.active !== null &&
        navigator.serviceWorker.controller !== null
      );
    },
    { timeout: 10_000 },
  );

const taskImageUrls = (taskUrls: string[]): string[] =>
  taskUrls.flatMap((taskUrl) => {
    const issueNumber = taskUrl.match(/\/(?:issues|pull)\/(\d+)$/)?.[1];
    if (issueNumber === undefined) {
      throw new Error(`Unexpected task URL: ${taskUrl}`);
    }
    return Array.from(
      { length: PRODUCTION_SCALE_TASK_DETAIL.imagesPerItem },
      (_, index) =>
        `https://github.com/user-attachments/assets/priority-${issueNumber}-${index}`,
    );
  });

const readStoredImageUrls = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const cache = await caches.open('console-image-v1');
    const keys = await cache.keys();
    return keys
      .map((request) => new URL(request.url))
      .filter((url) => url.pathname === '/api/img')
      .map((url) => url.searchParams.get('url'))
      .filter((url): url is string => url !== null);
  });

// MEASUREMENT ONLY (chore: temporary measurement, not for merge).
// Linux default USER_HZ; CPU ticks are converted to seconds with it.
const CLOCK_TICKS_PER_SECOND = 100;

const readChromiumCpuTicks = async (): Promise<Map<string, number>> => {
  const ticks = new Map<string, number>();
  const add = (key: string, value: number) =>
    ticks.set(key, (ticks.get(key) ?? 0) + value);
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    let cmdline: string;
    try {
      cmdline = (await readFile(`/proc/${pid}/cmdline`, 'utf8'))
        .split('\0')
        .join(' ');
    } catch {
      continue;
    }
    if (!/chrom/i.test(cmdline)) continue;
    const type = cmdline.match(/--type=(\S+)/)?.[1] ?? 'browser';
    const subType = cmdline.match(/--utility-sub-type=(\S+)/)?.[1];
    const processType = subType === undefined ? type : `${type}:${subType}`;
    const tids = await readdir(`/proc/${pid}/task`).catch(() => []);
    for (const tid of tids) {
      try {
        const comm = (
          await readFile(`/proc/${pid}/task/${tid}/comm`, 'utf8')
        ).trim();
        const stat = await readFile(`/proc/${pid}/task/${tid}/stat`, 'utf8');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        // utime is field 14 and stime is field 15; after ")" the indexes shift by 3.
        const threadTicks = Number(fields[11]) + Number(fields[12]);
        add(`${processType}|${comm}`, threadTicks);
        add(`${processType}|*total*`, threadTicks);
      } catch {
        // The thread exited while it was being read.
      }
    }
  }
  return ticks;
};

const cpuSecondsDelta = (
  before: Map<string, number>,
  after: Map<string, number>,
): Record<string, number> => {
  const result: Record<string, number> = {};
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const delta =
      ((after.get(key) ?? 0) - (before.get(key) ?? 0)) / CLOCK_TICKS_PER_SECOND;
    if (delta > 0) result[key] = Math.round(delta * 1000) / 1000;
  }
  return result;
};

const summarizeTrace = (traceEvents: { name: string; dur?: number }[]) => {
  const byName = new Map<string, { count: number; ms: number }>();
  for (const event of traceEvents) {
    if (typeof event.dur !== 'number') continue;
    const entry = byName.get(event.name) ?? { count: 0, ms: 0 };
    entry.count += 1;
    entry.ms += event.dur / 1000;
    byName.set(event.name, entry);
  }
  return [...byName.entries()]
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 40)
    .map(([name, { count, ms }]) => ({ name, count, ms: Math.round(ms) }));
};

const readTraceStream = async (
  cdp: { send: (method: string, params?: object) => Promise<unknown> },
  handle: string,
): Promise<string> => {
  let text = '';
  for (;;) {
    const chunk = (await cdp.send('IO.read', { handle })) as {
      data: string;
      eof: boolean;
    };
    text += chunk.data;
    if (chunk.eof) break;
  }
  await cdp.send('IO.close', { handle });
  return text;
};

test('stores every image of 1,324 production-sized tasks within the 10-minute window online', async ({
  page,
}, testInfo) => {
  const testStartedAt = Date.now();
  const taskUrls = getConsoleE2eProductionScaleTaskUrls(
    PRODUCTION_SCALE_TASK_DETAIL,
  );
  const imageUrls = taskImageUrls(taskUrls);
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  const traceEnabled = process.env.TRACE_CDP === '1';
  const cdp = await page.context().newCDPSession(page);
  let traceTotal: { name: string; count: number; ms: number }[] | undefined;
  let storeWallMs = 0;
  let cpuBefore = new Map<string, number>();
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    const storePollTimeoutMs = Math.min(
      STORE_WINDOW_MS,
      Math.max(0, testInfo.timeout - (Date.now() - testStartedAt)),
    );
    const storeDeadlineMs = Date.now() + storePollTimeoutMs;
    const storeStartedAt = Date.now();
    cpuBefore = await readChromiumCpuTicks();
    const traceDone = traceEnabled
      ? new Promise<{ stream: string }>((resolve) =>
          cdp.once('Tracing.tracingComplete', resolve),
        )
      : undefined;
    if (traceEnabled) {
      await cdp.send('Tracing.start', {
        categories: 'devtools.timeline,ServiceWorker,CacheStorage,net,loading',
        transferMode: 'ReturnAsStream',
      });
    }
    await expect
      .poll(() => harness.loadStats().githubImageFetches, {
        timeout: storePollTimeoutMs,
        intervals: [1000],
      })
      .toBeGreaterThanOrEqual(imageUrls.length);
    await expect
      .poll(
        async () => {
          const storedImageUrls = new Set(await readStoredImageUrls(page));
          return imageUrls.filter((url) => storedImageUrls.has(url)).length;
        },
        {
          timeout: Math.max(0, storeDeadlineMs - Date.now()),
          intervals: [250],
        },
      )
      .toBe(imageUrls.length);
    storeWallMs = Date.now() - storeStartedAt;
    const cpuAfter = await readChromiumCpuTicks();
    const cpuDelta = cpuSecondsDelta(cpuBefore, cpuAfter);
    const processTotals = Object.fromEntries(
      Object.entries(cpuDelta)
        .filter(([key]) => key.endsWith('|*total*'))
        .map(([key, value]) => [key.replace('|*total*', ''), value]),
    );
    const topThreads = Object.entries(cpuDelta)
      .filter(([key]) => !key.endsWith('|*total*'))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30);
    console.log(
      `store-cpu ${JSON.stringify({ storeWallMs, imageCount: imageUrls.length, processTotals, topThreads })}`,
    );
    if (traceDone !== undefined) {
      await cdp.send('Tracing.end');
      const { stream } = await traceDone;
      const text = await readTraceStream(cdp, stream);
      const parsed = JSON.parse(text) as {
        traceEvents: { name: string; dur?: number }[];
      };
      traceTotal = summarizeTrace(parsed.traceEvents);
      console.log(
        `store-trace ${JSON.stringify({ imageCount: imageUrls.length, events: traceTotal })}`,
      );
    }
  } finally {
    console.log(
      `console-load ${JSON.stringify({ imageCount: imageUrls.length, ...harness.loadStats() })}`,
    );
    await harness.stop();
  }
});
