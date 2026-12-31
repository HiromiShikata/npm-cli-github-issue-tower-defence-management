import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findConsoleV1V2Violations,
} from './checkV1V2Isolation';

type Violation = ReturnType<typeof findConsoleV1V2Violations>[number];
type IsolationCase = {
  name: string;
  files: Record<string, string>;
  expected: (root: string) => Violation[];
};

const temporaryDirectories: string[] = [];

const createFixture = (files: Record<string, string | undefined>) => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'console-v1-v2-isolation-'));
  temporaryDirectories.push(fixtureRoot);
  for (const [relativePath, contents] of Object.entries(files)) {
    if (contents === undefined) continue;
    const filePath = join(fixtureRoot, relativePath);
    mkdirSync(join(filePath, '..'), { recursive: true });
    writeFileSync(filePath, contents);
  }
  return {
    consoleDir: join(fixtureRoot, 'console'),
    fixtureRoot,
  };
};

const sortViolations = (violations: Violation[]) =>
  [...violations].sort((left, right) =>
    `${left.kind}:${left.from}:${left.to}`.localeCompare(
      `${right.kind}:${right.from}:${right.to}`,
    ),
  );

describe('findConsoleV1V2Violations', () => {
  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it('finds every cross-version edge and ignores safe or non-code references', () => {
    const cases: IsolationCase[] = [
      {
        name: 'direct imports',
        files: {
          'console/v2/from-v2.ts': `import './inside';\nimport '../ui/from-v1';\n`,
          'console/v2/inside.ts': 'export const inside = true\n',
          'console/ui/from-v1.ts': 'export const fromV1 = true\n',
          'console/ui/from-v1-to-v2.ts': `export { inside } from '../v2/inside';\n`,
          'console/v2/from-v2-to-v1.ts': `export { fromV1 } from '../ui/from-v1';\n`,
        },
        expected: (root: string): Violation[] => [
          {
            kind: 'v2-imports-v1',
            from: join(root, 'console/v2/from-v2-to-v1.ts'),
            to: join(root, 'console/ui/from-v1.ts'),
          },
          {
            kind: 'v2-imports-v1',
            from: join(root, 'console/v2/from-v2.ts'),
            to: join(root, 'console/ui/from-v1.ts'),
          },
          {
            kind: 'v1-imports-v2',
            from: join(root, 'console/ui/from-v1-to-v2.ts'),
            to: join(root, 'console/v2/inside.ts'),
          },
        ],
      },
      {
        name: 'all supported specifier forms and resolution fallbacks',
        files: {
          'console/v2/forms.ts': `export { extensionless } from '../ui/extensionless';\nimport '../ui/indexed';\nconst required = require('../ui/required');\nconst loaded = import('../ui/dynamic-target');\n`,
          'console/ui/extensionless.ts': 'export const extensionless = true\n',
          'console/ui/indexed/index.ts': 'export const indexed = true\n',
          'console/ui/required.ts': 'export const required = true\n',
          'console/ui/dynamic-target.ts': 'export const dynamic = true\n',
        },
        expected: (root: string): Violation[] => [
          ...[
            'extensionless.ts',
            'indexed/index.ts',
            'required.ts',
            'dynamic-target.ts',
          ].map((file) => ({
            kind: 'v2-imports-v1' as const,
            from: join(root, 'console/v2/forms.ts'),
            to: join(root, 'console/ui', file),
          })),
        ],
      },
      {
        name: 'shared module chains in both directions',
        files: {
          'console/v2/from-v2-through-shared.ts': `import '../../../shared/to-v1';\n`,
          'console/ui/from-v1-through-shared.ts': `import '../../shared/to-v2';\n`,
          'shared/to-v1.ts': `import '../console/ui/shared-v1-target';\n`,
          'shared/to-v2.ts': `import '../console/v2/shared-v2-target';\n`,
          'console/ui/shared-v1-target.ts': 'export const sharedV1 = true\n',
          'console/v2/shared-v2-target.ts': 'export const sharedV2 = true\n',
        },
        expected: (root: string): Violation[] => [
          {
            kind: 'v2-imports-v1',
            from: join(root, 'console/v2/from-v2-through-shared.ts'),
            to: join(root, 'console/ui/shared-v1-target.ts'),
          },
          {
            kind: 'v1-imports-v2',
            from: join(root, 'console/ui/from-v1-through-shared.ts'),
            to: join(root, 'console/v2/shared-v2-target.ts'),
          },
        ],
      },
      {
        name: 'dynamic imports and comment-only mentions',
        files: {
          'console/v2/from-v2-dynamically.ts': `const loaded = import('../ui/dynamic-target');\n`,
          'console/v2/comment-only.ts': `// import '../ui/comment-target';\n/* require('../ui/comment-target'); */\nconst text = "import('../ui/comment-target')";\n`,
          'console/ui/dynamic-target.ts': 'export const dynamic = true\n',
          'console/ui/comment-target.ts': 'export const comment = true\n',
        },
        expected: (root: string): Violation[] => [
          {
            kind: 'v2-imports-v1',
            from: join(root, 'console/v2/from-v2-dynamically.ts'),
            to: join(root, 'console/ui/dynamic-target.ts'),
          },
        ],
      },
      {
        name: 'clean V2 edges and outside-console edges',
        files: {
          'console/v2/clean.ts': `import './inside';\nimport '../../../outside';\n`,
          'console/v2/inside.ts': 'export const inside = true\n',
          'outside.ts': 'export const outside = true\n',
        },
        expected: () => [],
      },
    ];

    for (const testCase of cases) {
      const { consoleDir, fixtureRoot } = createFixture(testCase.files);
      expect(sortViolations(findConsoleV1V2Violations({ consoleDir }))).toEqual(
        sortViolations(testCase.expected(fixtureRoot)),
      );
    }
  });

  it('reports a V2 test file that imports a V1 module', () => {
    const { consoleDir, fixtureRoot } = createFixture({
      'console/v2/entry.test.ts': `import '../ui/target';\n`,
      'console/ui/target.ts': 'export const target = true\n',
    });

    expect(findConsoleV1V2Violations({ consoleDir })).toEqual([
      {
        kind: 'v2-imports-v1',
        from: join(fixtureRoot, 'console/v2/entry.test.ts'),
        to: join(fixtureRoot, 'console/ui/target.ts'),
      },
    ]);
  });

  it('allows a V2 file to import a TDPM core module outside the console directory', () => {
    const { consoleDir } = createFixture({
      'console/v2/entry.ts': `import { core } from '../../domain/core';\nexport const entry = core;\n`,
      'domain/core.ts': 'export const core = true\n',
    });

    expect(findConsoleV1V2Violations({ consoleDir })).toEqual([]);
  });

  it('returns absolute paths with the declared violation kinds', () => {
    const { consoleDir, fixtureRoot } = createFixture({
      'console/v2/entry.ts': `import '../ui/target';\n`,
      'console/ui/target.ts': 'export const target = true\n',
    });

    expect(findConsoleV1V2Violations({ consoleDir })).toEqual([
      {
        kind: 'v2-imports-v1',
        from: join(fixtureRoot, 'console/v2/entry.ts'),
        to: join(fixtureRoot, 'console/ui/target.ts'),
      },
    ]);
  });

  it.each([
    {
      name: 'allows a V1 file to import the bridge when the bridge imports V2',
      files: {
        'console/ui/entry.ts': `import '../consoleHttpHost';\n`,
        'console/consoleHttpHost.ts': `import './v2/inside';\n`,
        'console/v2/inside.ts': 'export const inside = true\n',
      },
      expected: [],
    },
    {
      name: 'rejects a V2 file importing the bridge',
      files: {
        'console/v2/entry.ts': `import '../consoleHttpHost';\n`,
        'console/consoleHttpHost.ts': `import './v2/inside';\n`,
        'console/v2/inside.ts': 'export const inside = true\n',
      },
      expected: [
        {
          kind: 'v2-imports-v1',
          from: 'console/v2/entry.ts',
          to: 'console/consoleHttpHost.ts',
        },
      ],
    },
    {
      name: 'rejects a V1 file importing a V2 file',
      files: {
        'console/ui/entry.ts': `import '../v2/inside';\n`,
        'console/v2/inside.ts': 'export const inside = true\n',
      },
      expected: [
        {
          kind: 'v1-imports-v2',
          from: 'console/ui/entry.ts',
          to: 'console/v2/inside.ts',
        },
      ],
    },
  ])('$name', ({ files, expected }) => {
    const { consoleDir, fixtureRoot } = createFixture(files);
    const actual = findConsoleV1V2Violations({ consoleDir });
    expect(
      actual.map((violation) => ({
        kind: violation.kind,
        from: violation.from.slice(fixtureRoot.length + 1),
        to: violation.to.slice(fixtureRoot.length + 1),
      })),
    ).toEqual(expected);
  });

  it('reports no V1/V2 violation for the repository console directory', () => {
    const consoleDir = join(process.cwd(), '../../..');

    expect(findConsoleV1V2Violations({ consoleDir })).toEqual([]);
  });

  it('prints violations and exits nonzero, or prints the clean result and exits zero', () => {
    const scriptPath = join(process.cwd(), 'scripts/checkV1V2Isolation.ts');
    const violatingFixture = createFixture({
      'console/v2/entry.ts': `import '../ui/target';\n`,
      'console/ui/target.ts': 'export const target = true\n',
    });
    const violatingRun = spawnSync(
      process.execPath,
      [scriptPath, violatingFixture.consoleDir],
      {
        encoding: 'utf8',
      },
    );

    expect(violatingRun.status).toBe(1);
    expect(violatingRun.stdout).toContain(
      `v2-imports-v1 ${join(violatingFixture.fixtureRoot, 'console/v2/entry.ts')} -> ${join(violatingFixture.fixtureRoot, 'console/ui/target.ts')}`,
    );

    const cleanFixture = createFixture({
      'console/v2/entry.ts': `import './inside';\n`,
      'console/v2/inside.ts': 'export const inside = true\n',
    });
    const cleanRun = execFileSync(
      process.execPath,
      [scriptPath, cleanFixture.consoleDir],
      {
        encoding: 'utf8',
      },
    );

    expect(cleanRun).toBe('no console V1/V2 import\n');
  });
});
