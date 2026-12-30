import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(path.join(dir, entry.name))
      : [path.join(dir, entry.name)],
  );
const rows = (kind) =>
  files(process.argv[2])
    .filter((f) => new RegExp(`/${kind}-s\\d+[^/]*\\.jsonl$`).test(f))
    .flatMap((f) => readFileSync(f, 'utf8').trim().split('\n'))
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const quantile = (values, q) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const low = sorted[Math.floor(at)];
  const high = sorted[Math.ceil(at)];
  return low === high ? low : Math.round(low + (high - low) * (at % 1));
};
const summary = (values) => ({
  n: values.length,
  median: quantile(values, 0.5),
  p90: quantile(values, 0.9),
  max: values.length ? Math.max(...values) : null,
});

const logFactorial = (n) => {
  let sum = 0;
  for (let i = 2; i <= n; i += 1) sum += Math.log(i);
  return sum;
};
const fisher = (a, b, c, d) => {
  const [r1, r2, c1, n] = [a + b, c + d, a + c, a + b + c + d];
  const logP = (x) =>
    logFactorial(r1) -
    logFactorial(x) -
    logFactorial(r1 - x) +
    logFactorial(r2) -
    logFactorial(c1 - x) -
    logFactorial(r2 - c1 + x) -
    (logFactorial(n) - logFactorial(c1) - logFactorial(n - c1));
  const observed = logP(a);
  let p = 0;
  for (let x = Math.max(0, c1 - r2); x <= Math.min(c1, r1); x += 1) {
    if (logP(x) <= observed + 1e-7) p += Math.exp(logP(x));
  }
  return Math.min(1, p);
};

const cpu = rows('cpu');
const counts = {};
for (const side of ['before', 'after']) {
  const all = cpu.filter((r) => r.side === side);
  const failed = all.filter((r) => r.outcome !== 'pass');
  const final = all.filter((r) => r.stage === 'enlarged');
  const finalFailed = final.filter((r) => r.outcome !== 'pass');
  counts[side] = {
    failed: failed.length,
    total: all.length,
    finalFailed: finalFailed.length,
    final: final.length,
  };
  console.log(
    'cpu',
    side,
    JSON.stringify({
      runs: all.length,
      failedAnyStage: failed.length,
      reachedFinalWait: final.length,
      failedFinalWait: finalFailed.length,
      failureRate: finalFailed.length / final.length,
      seenMs: summary(
        final.filter((r) => r.seenMs !== undefined).map((r) => r.seenMs),
      ),
      neverSeen: final.filter((r) => r.seenMs === undefined).length,
      seenOver3000: final.filter((r) => r.seenMs > 3000).length,
      expectMsOfPassed: summary(
        final.filter((r) => r.expectMs !== undefined).map((r) => r.expectMs),
      ),
      dispatchMs: summary(final.map((r) => r.dispatchMs)),
    }),
  );
  for (const r of failed)
    console.log(
      '  failure',
      side,
      r.shard,
      r.block,
      r.repeat,
      r.stage,
      r.seenMs,
      r.error?.replace(/\s+/g, ' ').slice(0, 160),
    );
}
const { before: b, after: a } = counts;
console.log(
  'fisher final wait',
  fisher(
    b.finalFailed,
    b.final - b.finalFailed,
    a.finalFailed,
    a.final - a.finalFailed,
  ),
);
console.log(
  'fisher any stage',
  fisher(b.failed, b.total - b.failed, a.failed, a.total - a.failed),
);

const open = rows('open');
for (const phase of ['first', 'again']) {
  for (const side of ['before', 'after']) {
    const all = open.filter((r) => r.side === side && r.phase === phase);
    console.log(
      'open',
      phase,
      side,
      JSON.stringify({
        runs: all.length,
        failed: all.filter((r) => r.outcome !== 'pass').length,
        openToSvgMs: summary(
          all.filter((r) => r.ms !== undefined).map((r) => r.ms),
        ),
        navigationToSvgMs: summary(
          all.filter((r) => r.ms !== undefined).map((r) => r.fromNavigationMs),
        ),
      }),
    );
    for (const r of all.filter((x) => x.outcome !== 'pass'))
      console.log('  failure', r.shard, r.pair, r.error?.slice(0, 200));
  }
}
