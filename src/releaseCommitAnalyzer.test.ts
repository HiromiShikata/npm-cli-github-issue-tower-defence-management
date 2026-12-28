import { execFileSync } from 'node:child_process';
import { readFileSync } from 'fs';
import { join } from 'path';

type ReleaseType = 'major' | 'minor' | 'patch' | null;

type CommitAnalyzerCase = {
  message: string;
  expectedReleaseType: ReleaseType;
};

const isReleaseType = (value: unknown): value is ReleaseType =>
  value === 'major' || value === 'minor' || value === 'patch' || value === null;

const isReleaseTypeArray = (value: unknown): value is ReleaseType[] =>
  Array.isArray(value) && value.every(isReleaseType);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isCommitAnalyzerEntry = (
  plugin: unknown,
): plugin is [string, Record<string, unknown>] =>
  Array.isArray(plugin) &&
  plugin[0] === '@semantic-release/commit-analyzer' &&
  isRecord(plugin[1]);

const readCommitAnalyzerOptions = (): Record<string, unknown> => {
  const packageJson: unknown = JSON.parse(
    readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
  );
  if (!isRecord(packageJson) || !isRecord(packageJson.release)) {
    throw new Error('package.json must declare a release section');
  }
  if (!Array.isArray(packageJson.release.plugins)) {
    throw new Error('package.json must declare release.plugins');
  }
  const entry = packageJson.release.plugins.find(isCommitAnalyzerEntry);
  if (entry === undefined) {
    throw new Error(
      'commit-analyzer plugin must be configured with options in package.json',
    );
  }
  return entry[1];
};

const commitAnalyzerScript = `
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const { options, cases } = JSON.parse(readFileSync(0, 'utf8'));
const { analyzeCommits } = await import(
  pathToFileURL(
    join(root, 'node_modules', '@semantic-release', 'commit-analyzer', 'index.js'),
  ).href,
);
const releaseTypes = [];
for (const { message } of cases) {
  releaseTypes.push(
    await analyzeCommits(options, {
      commits: [{ hash: 'test-hash', message }],
      logger: { log: () => undefined },
      cwd: root,
    }),
  );
}
process.stdout.write(JSON.stringify(releaseTypes));
`;

describe('release commit analyzer', () => {
  it('determines release types for commit messages', async () => {
    const cases: CommitAnalyzerCase[] = [
      {
        message:
          'chore(voice-console): launch the voice console with the new default model',
        expectedReleaseType: 'patch',
      },
      {
        message:
          'chore(voice-console)!: drop the legacy launch option\n\nBREAKING CHANGE: the legacy launch option is removed.',
        expectedReleaseType: 'major',
      },
      {
        message: 'chore(deps): bump a development dependency',
        expectedReleaseType: null,
      },
      {
        message: 'chore: tidy the release notes wording',
        expectedReleaseType: null,
      },
      {
        message: 'chore(voice-console-legacy): keep the old launcher path',
        expectedReleaseType: null,
      },
      {
        message: 'docs(readme): describe the voice console',
        expectedReleaseType: null,
      },
      {
        message: 'fix(voice-console): keep the model id after restart',
        expectedReleaseType: 'patch',
      },
      {
        message: 'feat(voice-console): add a model selector',
        expectedReleaseType: 'minor',
      },
      {
        message:
          'feat(api)!: remove the legacy endpoint\n\nBREAKING CHANGE: the legacy endpoint is removed.',
        expectedReleaseType: 'major',
      },
      {
        message:
          'revert: feat(voice-console): add a model selector\n\nThis reverts commit 0123456789abcdef0123456789abcdef01234567.',
        expectedReleaseType: 'patch',
      },
    ];

    const options = readCommitAnalyzerOptions();
    const repositoryRoot = join(__dirname, '..');
    const parsedReleaseTypes: unknown = JSON.parse(
      execFileSync(
        process.execPath,
        ['--input-type=module', '-e', commitAnalyzerScript],
        {
          input: JSON.stringify({
            options,
            cases: cases.map(({ message }) => ({ message })),
          }),
          encoding: 'utf8',
          cwd: repositoryRoot,
        },
      ),
    );
    if (!isReleaseTypeArray(parsedReleaseTypes)) {
      throw new Error('child process must return an array of release types');
    }
    const releaseTypes = parsedReleaseTypes;
    const actualResults = cases.map((testCase, index) => ({
      message: testCase.message,
      releaseType: releaseTypes[index],
    }));

    expect(actualResults).toEqual(
      cases.map((testCase) => ({
        message: testCase.message,
        releaseType: testCase.expectedReleaseType,
      })),
    );
  });
});
