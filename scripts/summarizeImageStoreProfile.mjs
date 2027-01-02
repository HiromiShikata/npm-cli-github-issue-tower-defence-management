// Measurement-only helper. Never merged.
// Usage: node scripts/summarizeImageStoreProfile.mjs <report-dir> [<report-dir> ...]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const reportDirs = process.argv.slice(2);
const topN = 30;

const summarizeCpuProfile = (file) => {
  const profile = JSON.parse(readFileSync(file, 'utf8'));
  const nodeById = new Map(profile.nodes.map((node) => [node.id, node]));
  const selfMicros = new Map();
  profile.samples.forEach((nodeId, index) => {
    const delta = profile.timeDeltas[index + 1] ?? 0;
    selfMicros.set(nodeId, (selfMicros.get(nodeId) ?? 0) + delta);
  });
  const byFunction = new Map();
  let total = 0;
  for (const [nodeId, micros] of selfMicros) {
    const frame = nodeById.get(nodeId).callFrame;
    const key = `${frame.functionName || '(anonymous)'} ${frame.url}:${frame.lineNumber}`;
    byFunction.set(key, (byFunction.get(key) ?? 0) + micros);
    total += micros;
  }
  return { total, byFunction };
};

for (const reportDir of reportDirs) {
const profileFiles = readdirSync(reportDir).filter((name) =>
  name.endsWith('.cpuprofile'),
);
const cpuFiles = readdirSync(reportDir).filter(
  (name) => name.startsWith('cpu-') && name.endsWith('.json'),
);

for (const name of profileFiles) {
  const { total, byFunction } = summarizeCpuProfile(join(reportDir, name));
  console.log(`\n## ${name}: total self time ${(total / 1e6).toFixed(2)} s`);
  console.log('| self seconds | function and location |');
  console.log('| --- | --- |');
  [...byFunction.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .forEach(([key, micros]) => {
      console.log(`| ${(micros / 1e6).toFixed(3)} | ${key} |`);
    });
}

for (const name of cpuFiles) {
  const windows = JSON.parse(readFileSync(join(reportDir, name), 'utf8'));
  console.log(`\n## ${name}`);
  console.log('| pid | type | cpu seconds |');
  console.log('| --- | --- | --- |');
  for (const window of windows) {
    console.log(
      `| ${window.pid} | ${window.type} | ${window.cpuSeconds.toFixed(2)} |`,
    );
  }
}
}
