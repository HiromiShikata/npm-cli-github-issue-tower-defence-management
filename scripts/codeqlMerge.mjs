import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const resultIdentity = (result) => {
  const location = result.locations?.[0]?.physicalLocation ?? {};
  const region = location.region ?? {};
  return JSON.stringify([
    result.ruleId ?? null,
    location.artifactLocation?.uri ?? null,
    region.startLine ?? null,
    region.startColumn ?? null,
    region.endLine ?? null,
    region.endColumn ?? null,
    result.message?.text ?? null,
  ]);
};

export const mergeScopeResults = (documents) => {
  if (documents.length === 0) {
    throw new Error('no SARIF document to merge');
  }
  const seen = new Set();
  const results = [];
  for (const document of documents) {
    for (const run of document.runs ?? []) {
      for (const result of run.results ?? []) {
        const identity = resultIdentity(result);
        if (!seen.has(identity)) {
          seen.add(identity);
          results.push(result);
        }
      }
    }
  }
  const first = documents[0];
  return {
    $schema: first.$schema,
    version: first.version,
    runs: [{ tool: first.runs[0].tool, results }],
  };
};

const main = () => {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  if (outIndex === -1 || args[outIndex + 1] === undefined) {
    throw new Error('usage: codeqlMerge.mjs --out <file> <input.sarif>...');
  }
  const out = args[outIndex + 1];
  const inputs = args.filter(
    (_, index) => index !== outIndex && index !== outIndex + 1,
  );
  const documents = inputs.map((file) =>
    JSON.parse(fs.readFileSync(file, 'utf8')),
  );
  const merged = mergeScopeResults(documents);
  fs.writeFileSync(out, JSON.stringify(merged));
  console.log(`merged results: ${merged.runs[0].results.length}`);
};

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
