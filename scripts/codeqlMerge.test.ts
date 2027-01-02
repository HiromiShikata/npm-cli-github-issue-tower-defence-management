import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const scriptPath = path.resolve(__dirname, 'codeqlMerge.mjs');

const result = (
  ruleId: string,
  uri: string,
  region: Record<string, number>,
  text: string,
) => ({
  ruleId,
  message: { text },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri },
        region,
      },
    },
  ],
});

const document = (results: unknown[]) => ({
  $schema: 'https://example.invalid/sarif-schema.json',
  version: '2.1.0',
  runs: [{ tool: { driver: { name: 'CodeQL' } }, results }],
});

const mergeWith = (documents: unknown[]) => {
  const run = spawnSync(
    'node',
    [
      '--input-type=module',
      '-e',
      'const m = await import(process.argv[1]); console.log(JSON.stringify(m.mergeScopeResults(JSON.parse(process.argv[2]))));',
      pathToFileURL(scriptPath).href,
      JSON.stringify(documents),
    ],
    { encoding: 'utf8' },
  );
  expect(run.status).toBe(0);
  return JSON.parse(run.stdout) as {
    version: string;
    runs: { results: { ruleId: string }[] }[];
  };
};

const sameSpot = { startLine: 50, startColumn: 3, endLine: 50, endColumn: 9 };

describe('mergeScopeResults', () => {
  const cases: {
    name: string;
    documents: unknown[];
    expectedCount: number;
  }[] = [
    {
      name: 'keeps one copy of a result reported by two scopes',
      documents: [
        document([result('r', 'a.ts', sameSpot, 'm')]),
        document([result('r', 'a.ts', sameSpot, 'm')]),
      ],
      expectedCount: 1,
    },
    {
      name: 'keeps two alerts of the same rule on the same start line',
      documents: [
        document([
          result('r', 'a.ts', sameSpot, 'first'),
          result('r', 'a.ts', { ...sameSpot, startColumn: 20 }, 'second'),
        ]),
      ],
      expectedCount: 2,
    },
    {
      name: 'keeps alerts that differ only in message text',
      documents: [
        document([
          result('r', 'a.ts', sameSpot, 'first'),
          result('r', 'a.ts', sameSpot, 'second'),
        ]),
      ],
      expectedCount: 2,
    },
    {
      name: 'keeps alerts of different files or rules',
      documents: [
        document([result('r', 'a.ts', sameSpot, 'm')]),
        document([
          result('r', 'b.ts', sameSpot, 'm'),
          result('s', 'a.ts', sameSpot, 'm'),
        ]),
      ],
      expectedCount: 3,
    },
    {
      name: 'returns no results when every scope is empty',
      documents: [document([]), document([])],
      expectedCount: 0,
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      const merged = mergeWith(testCase.documents);
      expect(merged.runs[0].results).toHaveLength(testCase.expectedCount);
      expect(merged.version).toBe('2.1.0');
    });
  }
});
