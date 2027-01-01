d = 'src/adapter/entry-points/console/ui/'
swp = d + 'public/sw.js'
sw = open(swp).read()
preamble = r"""
const M = { event: {}, queued: {}, net: {}, ops: {} };
const now = () => performance.timeOrigin + performance.now();
const puts = {};
const nativePut = Cache.prototype.put;
Cache.prototype.put = function (request, response) {
  const key = new URL(typeof request === 'string' ? request : request.url, self.location.origin);
  ((puts[key.pathname.split('/').slice(0, 3).join('/')] ??= [])).push(key.href);
  return nativePut.call(this, request, response);
};
const putSummary = () => Object.fromEntries(Object.entries(puts).map(([k, v]) => [k, { n: v.length, distinct: new Set(v).size }]));
const timed = (target, method, name) => {
  const original = target[method];
  target[method] = function (...args) {
    const started = now();
    return original.apply(this, args).finally(() => (M.ops[name] ??= []).push(now() - started));
  };
};
timed(CacheStorage.prototype, 'open', 'caches.open');
for (const method of ['match', 'keys', 'put', 'delete']) timed(Cache.prototype, method, 'cache.' + method);
timed(Object.getPrototypeOf(self.clients), 'matchAll', 'clients.matchAll');
const nativeFetch = self.fetch;
self.fetch = function (request, init) {
  const id = request?.headers?.get?.('x-console-prefetch-id');
  if (id) M.net[id] = now();
  return nativeFetch.call(self, request, init);
};
self.addEventListener('fetch', (event) => {
  const id = event.request.headers.get('x-console-prefetch-id');
  if (id) M.event[id] = now();
});
self.addEventListener('message', (event) => {
  if (event.data?.type === 'sw-measure-read') event.source.postMessage({ type: 'sw-measure', stats: M, puts: putSummary() });
});
"""
needle = '    consoleMediaFetchQueue.push(entry);\n'
assert sw.count(needle) == 1
sw = sw.replace(needle, '    if (prefetchId) M.queued[prefetchId] = now();\n' + needle)
open(swp, 'w').write(preamble + sw)

specp = d + 'e2e/tmpMeasureImageStoreTiming.spec.ts'
spec = open(specp).read()
goto = '    await page.goto(harness.appUrl);\n'
init = r"""    await page.addInitScript(() => {
      const w = window as unknown as { __sent: Record<string, number>; __ops: Record<string, number[]> };
      w.__sent = {};
      w.__ops = {};
      const p = window as unknown as { __puts: Record<string, string[]> };
      p.__puts = {};
      const nativePut = Cache.prototype.put;
      Cache.prototype.put = function (this: Cache, request: RequestInfo | URL, response: Response) {
        const key = new URL(request instanceof Request ? request.url : request, location.origin);
        (p.__puts[key.pathname.split('/').slice(0, 3).join('/')] ??= []).push(key.href);
        return nativePut.call(this, request, response);
      };
      const native = window.fetch;
      window.fetch = (input, options) => {
        const id = (options?.headers as Record<string, string> | undefined)?.['x-console-prefetch-id'];
        if (id) w.__sent[id] = performance.timeOrigin + performance.now();
        return native(input, options);
      };
      for (const method of ['match', 'keys', 'put', 'delete'] as const) {
        const original = Cache.prototype[method] as (...args: unknown[]) => Promise<unknown>;
        (Cache.prototype as unknown as Record<string, unknown>)[method] = function (this: Cache, ...args: unknown[]) {
          const started = performance.now();
          return original.apply(this, args).finally(() => (w.__ops['cache.' + method] ??= []).push(performance.now() - started));
        };
      }
    });
"""
assert spec.count(goto) == 1
spec = spec.replace(goto, init + goto)
report = r"""    const stageReport = await page.evaluate(
      () =>
        new Promise((resolve) => {
          navigator.serviceWorker.addEventListener('message', (message) => {
            if (message.data?.type !== 'sw-measure') return;
            const stats = message.data.stats;
            const w = window as unknown as { __sent: Record<string, number>; __ops: Record<string, number[]> };
            const summary = (values: number[]) => {
              const s = [...values].sort((a, b) => a - b);
              return { n: s.length, median: Math.round(s[Math.floor(s.length / 2)] * 10) / 10, p90: Math.round(s[Math.floor(s.length * 0.9)] * 10) / 10, total: Math.round(s.reduce((a, b) => a + b, 0)) };
            };
            const ids = Object.keys(stats.net).filter((id) => id in w.__sent && id in stats.event && id in stats.queued);
            const ops = (o: Record<string, number[]>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, summary(v)]));
            resolve({
              sentToEvent: summary(ids.map((id) => stats.event[id] - w.__sent[id])),
              eventToQueued: summary(ids.map((id) => stats.queued[id] - stats.event[id])),
              queuedToNetwork: summary(ids.map((id) => stats.net[id] - stats.queued[id])),
              swOps: ops(stats.ops),
              pageOps: ops(w.__ops),
              swPuts: message.data.puts,
              pagePuts: Object.fromEntries(Object.entries((window as unknown as { __puts: Record<string, string[]> }).__puts).map(([k, v]) => [k, { n: v.length, distinct: new Set(v).size }])),
            });
          });
          navigator.serviceWorker.controller?.postMessage({ type: 'sw-measure-read' });
        }),
    );
    console.log(`measure-stages ${JSON.stringify(stageReport)}`);
"""
marker = '    if (profileServer) {\n      const { profile }'
assert spec.count(marker) == 1
spec = spec.replace(marker, report + marker)
open(specp, 'w').write(spec)
