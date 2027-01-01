d = 'src/adapter/entry-points/console/ui/e2e/'
s = open(d + 'consoleOfflineProductionScaleImageStore.spec.ts').read()
head = s[:s.index('\ntest(')]
head = "import { Session } from 'node:inspector/promises';\n" + head
body = r"""
const profileServer = process.env.MEASURE_PROFILE === '1';

const summarize = (profile: import('node:inspector').Profiler.Profile) => {
  const names = new Map(
    profile.nodes.map((node) => [
      node.id,
      `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url.split('/').slice(-2).join('/')}:${node.callFrame.lineNumber}`,
    ]),
  );
  const totals = new Map<string, number>();
  (profile.samples ?? []).forEach((id, index) => {
    const name = names.get(id) ?? '?';
    totals.set(name, (totals.get(name) ?? 0) + (profile.timeDeltas?.[index] ?? 0) / 1e6);
  });
  return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 30);
};

test('measure image store time', async ({ page }) => {
  test.setTimeout(150_000);
  const imageUrls = taskImageUrls(
    getConsoleE2eProductionScaleTaskUrls(PRODUCTION_SCALE_TASK_DETAIL),
  );
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  const session = new Session();
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    if (profileServer) {
      session.connect();
      await session.post('Profiler.enable');
      await session.post('Profiler.start');
    }
    const t0 = Date.now();
    const cpu0 = process.cpuUsage();
    await expect
      .poll(() => harness.loadStats().githubImageFetches, {
        timeout: 120_000,
        intervals: [1000],
      })
      .toBeGreaterThanOrEqual(imageUrls.length);
    const arrivedMs = Date.now() - t0;
    await expect
      .poll(
        async () => {
          const stored = new Set(await readStoredImageUrls(page));
          return imageUrls.filter((url) => stored.has(url)).length;
        },
        { timeout: 60_000, intervals: [250] },
      )
      .toBe(imageUrls.length);
    const storedMs = Date.now() - t0;
    console.log(`measure-window ${JSON.stringify({ t0, t1: Date.now() })}`);
    const cpu = process.cpuUsage(cpu0);
    console.log(
      `measure-result ${JSON.stringify({ arrivedMs, storedMs, serverCpuSeconds: (cpu.user + cpu.system) / 1e6 })}`,
    );
    if (profileServer) {
      const { profile } = await session.post('Profiler.stop');
      console.log(`measure-server ${JSON.stringify(summarize(profile))}`);
    }
    if (process.env.MEASURE_SW === '1') {
      const stats = await page.evaluate(
        () =>
          new Promise((resolve) => {
            navigator.serviceWorker.addEventListener('message', (event) => {
              if (event.data?.type === 'sw-measure') resolve(event.data.stats);
            });
            navigator.serviceWorker.controller?.postMessage({
              type: 'sw-measure-read',
            });
          }),
      );
      console.log(`measure-sw ${JSON.stringify(stats)}`);
    }
  } finally {
    await harness.stop();
  }
});
"""
open(d + 'tmpMeasureImageStoreTiming.spec.ts', 'w').write(head + body)
