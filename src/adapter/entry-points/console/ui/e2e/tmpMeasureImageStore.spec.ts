import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { type Page, test } from '@playwright/test';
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

const readSteal = (): number =>
  Number(readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/)[8]);

test('measure image store timeline', async ({ page }) => {
  test.setTimeout(200_000);
  const testStartedAt = Date.now();
  const imageUrls = taskImageUrls(
    getConsoleE2eProductionScaleTaskUrls(PRODUCTION_SCALE_TASK_DETAIL),
  );
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  const series: number[][] = [];
  const startSteal = readSteal();
  let storeSeconds: number | null = null;
  let budgetSeconds = 0;
  let storedCount = 0;
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    const pollStartedAt = Date.now();
    budgetSeconds =
      Math.min(STORE_WINDOW_MS, 60_000 - (pollStartedAt - testStartedAt)) / 1000;
    let previousSteal = readSteal();
    while (storeSeconds === null && Date.now() - pollStartedAt < 150_000) {
      const tickStartedAt = Date.now();
      storedCount = await page.evaluate(async () => {
        const cache = await caches.open('console-image-v1');
        return (await cache.keys()).length;
      });
      const stats = harness.loadStats();
      const steal = readSteal();
      series.push([
        Number(((Date.now() - pollStartedAt) / 1000).toFixed(1)),
        stats.consoleServerRequestsByPath['/api/img'] ?? 0,
        stats.githubImageFetches - stats.inFlightImageFetches,
        storedCount,
        steal - previousSteal,
      ]);
      previousSteal = steal;
      if (storedCount >= imageUrls.length) {
        const stored = new Set(await readStoredImageUrls(page));
        if (imageUrls.every((url) => stored.has(url))) {
          storeSeconds = (Date.now() - pollStartedAt) / 1000;
          break;
        }
      }
      await page.waitForTimeout(Math.max(0, 1000 - (Date.now() - tickStartedAt)));
    }
  } finally {
    console.log(
      `store-measure ${JSON.stringify({
        variant: process.env.MEASURE_VARIANT,
        runner: Number(process.env.MEASURE_RUNNER),
        round: Number(process.env.MEASURE_ROUND),
        cpu: cpus()[0].model,
        cores: cpus().length,
        stealTicks: readSteal() - startSteal,
        elapsedSeconds: (Date.now() - testStartedAt) / 1000,
        storeSeconds,
        budgetSeconds,
        over: storeSeconds === null || storeSeconds > budgetSeconds,
        columns: ['second', 'requested', 'received', 'stored', 'stealTicks'],
        series,
      })}`,
    );
    await harness.stop();
  }
});
