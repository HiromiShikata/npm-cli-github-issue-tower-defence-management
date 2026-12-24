import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const scriptPath = path.resolve(__dirname, 'verifyConsoleUiDist.mjs');

const cases = [
  {
    packageVersion: '2.262.11',
    stampVersion: '2.262.11',
    expectedExitStatus: 0,
    expectedMessageFragment: 'Served console UI bundle matches source build',
  },
  {
    packageVersion: '2.262.11',
    stampVersion: '2.262.10',
    expectedExitStatus: 1,
    expectedMessageFragment:
      'Console UI bundle version 2.262.10 does not match package version 2.262.11',
  },
  {
    packageVersion: '2.262.11',
    stampVersion: '2.262.11',
    v2Source: 'v2-source',
    v2Served: 'v2-served',
    expectedExitStatus: 1,
    expectedMessageFragment: 'content differs: app.js',
  },
];

describe('verifyConsoleUiDist.mjs', () => {
  it.each(cases)(
    'returns status $expectedExitStatus for package version $packageVersion and stamp version $stampVersion',
    (testCase) => {
      const fixtureRoot = fs.mkdtempSync(
        path.join(os.tmpdir(), 'verify-console-ui-dist-'),
      );

      try {
        const fixtureScriptsDirectory = path.join(fixtureRoot, 'scripts');
        const sourceDirectory = path.join(
          fixtureRoot,
          'src/adapter/entry-points/console/ui-dist',
        );
        const servedDirectory = path.join(
          fixtureRoot,
          'bin/adapter/entry-points/console/ui-dist',
        );
        const v2SourceDirectory = path.join(
          fixtureRoot,
          'src/adapter/entry-points/console/v2/ui/dist',
        );
        const v2ServedDirectory = path.join(
          fixtureRoot,
          'bin/adapter/entry-points/console/v2-ui-dist',
        );
        fs.mkdirSync(fixtureScriptsDirectory, { recursive: true });
        fs.mkdirSync(sourceDirectory, { recursive: true });
        fs.mkdirSync(servedDirectory, { recursive: true });
        fs.mkdirSync(v2SourceDirectory, { recursive: true });
        fs.mkdirSync(v2ServedDirectory, { recursive: true });
        fs.copyFileSync(
          scriptPath,
          path.join(fixtureScriptsDirectory, 'verifyConsoleUiDist.mjs'),
        );
        fs.writeFileSync(
          path.join(fixtureRoot, 'package.json'),
          JSON.stringify({ version: testCase.packageVersion }),
        );
        const indexHtml = `<meta name="tdpm-console-bundle-version" content="${testCase.stampVersion}">\n`;
        fs.writeFileSync(path.join(sourceDirectory, 'index.html'), indexHtml);
        fs.writeFileSync(path.join(servedDirectory, 'index.html'), indexHtml);
        fs.writeFileSync(
          path.join(v2SourceDirectory, 'app.js'),
          testCase.v2Source ?? 'v2',
        );
        fs.writeFileSync(
          path.join(v2ServedDirectory, 'app.js'),
          testCase.v2Served ?? testCase.v2Source ?? 'v2',
        );

        const result = spawnSync(
          process.execPath,
          [path.join(fixtureScriptsDirectory, 'verifyConsoleUiDist.mjs')],
          { encoding: 'utf8' },
        );

        expect(result.status).toBe(testCase.expectedExitStatus);
        expect(`${result.stdout}${result.stderr}`).toContain(
          testCase.expectedMessageFragment,
        );
      } finally {
        fs.rmSync(fixtureRoot, { recursive: true, force: true });
      }
    },
  );
});
