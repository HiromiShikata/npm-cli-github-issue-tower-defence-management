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
  'src/adapter/entry-points/cli/main.ts':
    "import { deep } from '../../../shared/deep.js';\nexport const cli = deep;\n",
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
      universe: 9,
      startingFiles: { screen: 2, 'entry-points': 1, other: 6 },
      closure: {
        screen: 5,
        'entry-points': 2,
        other: 6,
      },
      unionCount: 9,
      missing: [],
    });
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
      analyzedFiles: 6,
      expectedEntries: ['src/server/**', 'src/shared/**', 'src/standalone.js'],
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
