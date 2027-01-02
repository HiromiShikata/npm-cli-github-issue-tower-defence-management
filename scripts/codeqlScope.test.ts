import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const scriptPath = path.resolve(__dirname, 'codeqlScope.mjs');
const repoRoot = path.resolve(__dirname, '..');

const fixtureFiles: Record<string, string> = {
  'src/adapter/entry-points/console/ui/page.tsx':
    "import { helper } from '../../../../shared/helper';\nexport const page = helper;\n",
  'src/adapter/entry-points/console/v2/ui/view.ts':
    "import { styles } from '../../../../../shared/styles.js';\nexport const view = styles;\n",
  'src/shared/helper.ts':
    "export const helper = 1;\nexport const lazy = () => import('./deep.js');\n",
  'src/shared/deep.ts': 'export const deep = 2;\n',
  'src/shared/styles.ts': 'export const styles = 3;\n',
  'src/server/index.ts':
    "import '../shared/server-only';\nexport const server = 4;\n",
  'src/shared/server-only.ts': 'export const serverOnly = 5;\n',
  'src/adapter/entry-points/cli/main.ts':
    "import { deep } from '../../../shared/deep.js';\nexport const cli = deep;\n",
  'src/standalone.js': 'module.exports = { standalone: 6 };\n',
  'package.json': '{}\n',
  'tsconfig.json': '{}\n',
  'README.md': '# not a source file\n',
};

const createFixtureRepository = (
  extraFiles: Record<string, string> = {},
): string => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-scope-'));
  for (const [relativePath, content] of Object.entries({
    ...fixtureFiles,
    ...extraFiles,
  })) {
    const absolutePath = path.join(fixtureRoot, relativePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, content);
  }
  execFileSync('git', ['-C', fixtureRoot, 'init', '-q']);
  execFileSync('git', ['-C', fixtureRoot, 'add', '.']);
  return fixtureRoot;
};

const runScript = (args: string[]) =>
  spawnSync('node', [scriptPath, ...args], { encoding: 'utf8' });

describe('codeqlScope.mjs', () => {
  let fixtureRoot: string;
  let outputRoot: string;

  beforeAll(() => {
    fixtureRoot = createFixtureRepository();
    outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-scope-out-'));
  });

  afterAll(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
    fs.rmSync(outputRoot, { recursive: true, force: true });
  });

  it('reports the screen and other closures and confirms every source file is covered', () => {
    const result = runScript([
      '--repo',
      fixtureRoot,
      '--prefix',
      repoRoot,
      '--report',
    ]);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      universe: 11,
      startingFiles: { screen: 2, 'entry-points': 1, other: 8 },
      closure: {
        screen: 5,
        'entry-points': 2,
        other: 8,
      },
      unionCount: 11,
      missing: [],
      entryMismatch: [],
    });
  });

  it('analyzes the HTML files that CodeQL reads in the scope of their directory', () => {
    const htmlRoot = createFixtureRepository({
      'src/adapter/entry-points/console/ui/index.html':
        '<script type="module" src="/src/main.tsx"></script>\n',
    });
    const result = runScript([
      '--repo',
      htmlRoot,
      '--prefix',
      repoRoot,
      '--range',
      'screen',
      '--out',
      path.join(outputRoot, 'html-screen.yml'),
    ]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'range=screen analyzed_files=6 config_entries=',
    );
    expect(result.stdout).toContain('universe=12');
    fs.rmSync(htmlRoot, { recursive: true, force: true });
  });

  it('fails the report when an extracted file is reached by no scope closure', () => {
    const extractedList = path.join(outputRoot, 'extracted-with-gap.txt');
    fs.writeFileSync(
      extractedList,
      'src/shared/helper.ts\nsrc/generated/extra.ts\n',
    );
    const result = runScript([
      '--repo',
      fixtureRoot,
      '--prefix',
      repoRoot,
      '--report',
      '--extracted',
      extractedList,
    ]);

    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).extractedOutside).toEqual([
      'src/generated/extra.ts',
    ]);
  });

  it('passes the report when every extracted file is reached by a scope closure', () => {
    const extractedList = path.join(outputRoot, 'extracted-complete.txt');
    fs.writeFileSync(
      extractedList,
      'src/shared/helper.ts\nsrc/standalone.js\n',
    );
    const result = runScript([
      '--repo',
      fixtureRoot,
      '--prefix',
      repoRoot,
      '--report',
      '--extracted',
      extractedList,
    ]);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).extractedOutside).toEqual([]);
  });

  it('exits with an error for a range it does not know', () => {
    const result = runScript([
      '--repo',
      fixtureRoot,
      '--prefix',
      repoRoot,
      '--range',
      'bogus',
      '--out',
      path.join(outputRoot, 'bogus.yml'),
    ]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Unknown range: bogus');
  });

  it.each([
    {
      range: 'screen',
      analyzedFiles: 5,
      expectedEntries: [
        'src/adapter/entry-points/console/**',
        'src/shared/deep.ts',
        'src/shared/helper.ts',
        'src/shared/styles.ts',
      ],
    },
    {
      range: 'entry-points',
      analyzedFiles: 2,
      expectedEntries: [
        'src/adapter/entry-points/cli/**',
        'src/shared/deep.ts',
      ],
    },
    {
      range: 'other',
      analyzedFiles: 8,
      expectedEntries: [
        'package.json',
        'src/server/**',
        'src/shared/**',
        'src/standalone.js',
        'tsconfig.json',
      ],
    },
  ])(
    'writes the $range config with the directories and files that scope analyzes',
    ({ range, analyzedFiles, expectedEntries }) => {
      const configPath = path.join(outputRoot, `${range}.yml`);
      const result = runScript([
        '--repo',
        fixtureRoot,
        '--prefix',
        repoRoot,
        '--range',
        range,
        '--out',
        configPath,
      ]);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        `range=${range} analyzed_files=${analyzedFiles} config_entries=${expectedEntries.length}`,
      );
      const listed = fs
        .readFileSync(configPath, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('  - '))
        .map((line) => JSON.parse(line.slice('  - '.length)) as string);
      expect(listed).toEqual(expectedEntries);
    },
  );
});

describe('entriesMatchFiles', () => {
  const universe = ['a/x.ts', 'a/y.ts', 'b/z.ts'];
  const cases: {
    name: string;
    entries: string[];
    expected: string[];
    match: boolean;
  }[] = [
    {
      name: 'accepts exact file entries that select the expected files',
      entries: ['a/x.ts', 'a/y.ts'],
      expected: ['a/x.ts', 'a/y.ts'],
      match: true,
    },
    {
      name: 'accepts a directory entry whose files are all expected',
      entries: ['a/**'],
      expected: ['a/x.ts', 'a/y.ts'],
      match: true,
    },
    {
      name: 'rejects a directory entry that selects an unexpected file',
      entries: ['a/**'],
      expected: ['a/x.ts'],
      match: false,
    },
    {
      name: 'rejects a source file that no entry selects',
      entries: ['a/x.ts'],
      expected: ['a/x.ts', 'b/z.ts'],
      match: false,
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      const result = spawnSync(
        'node',
        [
          '--input-type=module',
          '-e',
          'const m = await import(process.argv[1]); console.log(String(m.entriesMatchFiles(JSON.parse(process.argv[2]), JSON.parse(process.argv[3]), JSON.parse(process.argv[4]))));',
          pathToFileURL(scriptPath).href,
          JSON.stringify(testCase.entries),
          JSON.stringify(testCase.expected),
          JSON.stringify(universe),
        ],
        { encoding: 'utf8' },
      );

      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe(String(testCase.match));
    });
  }
});

describe('compressPaths', () => {
  const universe = ['src/ui/a.tsx', 'src/ui/b.tsx', 'src/core/c.ts'];
  const cases: {
    name: string;
    selected: string[];
    tracked: string[];
    entries: string[];
  }[] = [
    {
      name: 'uses a directory entry when every tracked file in it is analyzed',
      selected: ['src/ui/a.tsx', 'src/ui/b.tsx'],
      tracked: ['src/ui/a.tsx', 'src/ui/b.tsx', 'src/core/c.ts'],
      entries: ['src/ui/**'],
    },
    {
      name: 'lists the files when the directory holds a tracked non-analyzed file',
      selected: ['src/ui/a.tsx', 'src/ui/b.tsx'],
      tracked: [
        'src/ui/a.tsx',
        'src/ui/b.tsx',
        'src/ui/index.html',
        'src/core/c.ts',
      ],
      entries: ['src/ui/a.tsx', 'src/ui/b.tsx'],
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      const result = spawnSync(
        'node',
        [
          '--input-type=module',
          '-e',
          'const m = await import(process.argv[1]); console.log(JSON.stringify(m.compressPaths(JSON.parse(process.argv[2]), JSON.parse(process.argv[3]), JSON.parse(process.argv[4]))));',
          pathToFileURL(scriptPath).href,
          JSON.stringify(testCase.selected),
          JSON.stringify(universe),
          JSON.stringify(testCase.tracked),
        ],
        { encoding: 'utf8' },
      );
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout.trim())).toEqual(testCase.entries);
    });
  }
});
