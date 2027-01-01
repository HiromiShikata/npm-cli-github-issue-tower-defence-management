import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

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
  'src/standalone.js': 'module.exports = { standalone: 6 };\n',
  'README.md': '# not a source file\n',
};

const createFixtureRepository = (): string => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-scope-'));
  for (const [relativePath, content] of Object.entries(fixtureFiles)) {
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
      universe: 8,
      startingFiles: { screen: 2, other: 6 },
      closure: {
        screen: 5,
        other: 6,
      },
      unionCount: 8,
      missing: [],
    });
  });

  it.each([
    {
      range: 'screen',
      expectedFiles: [
        'src/adapter/entry-points/console/ui/page.tsx',
        'src/adapter/entry-points/console/v2/ui/view.ts',
        'src/shared/deep.ts',
        'src/shared/helper.ts',
        'src/shared/styles.ts',
      ],
    },
    {
      range: 'other',
      expectedFiles: [
        'src/server/index.ts',
        'src/shared/deep.ts',
        'src/shared/helper.ts',
        'src/shared/server-only.ts',
        'src/shared/styles.ts',
        'src/standalone.js',
      ],
    },
  ])(
    'writes the $range config with the files that scope analyzes',
    ({ range, expectedFiles }) => {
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
        `range=${range} analyzed_files=${expectedFiles.length} universe=8`,
      );
      const listed = fs
        .readFileSync(configPath, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('  - '))
        .map((line) => JSON.parse(line.slice('  - '.length)) as string);
      expect(listed).toEqual(expectedFiles);
    },
  );
});
