import { readFileSync } from 'fs';
import { join } from 'path';
import { isMap, isSeq, parseDocument } from 'yaml';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isCommitAnalyzerEntry = (
  plugin: unknown,
): plugin is [string, Record<string, unknown>] =>
  Array.isArray(plugin) &&
  plugin[0] === '@semantic-release/commit-analyzer' &&
  isRecord(plugin[1]);

const readCommitAnalyzerReleaseRules = (): unknown => {
  const raw: unknown = JSON.parse(
    readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
  );
  if (!isRecord(raw) || !isRecord(raw.release)) {
    throw new Error('package.json must declare a release section');
  }
  const plugins = raw.release.plugins;
  if (!Array.isArray(plugins)) {
    throw new Error('package.json must declare release.plugins');
  }
  const entry = plugins.find(isCommitAnalyzerEntry);
  if (entry === undefined) {
    throw new Error(
      'commit-analyzer plugin must be configured with options in package.json',
    );
  }
  return entry[1].releaseRules;
};

const isBranchWriteCommand = (run: string): boolean =>
  /\bgit\s+(push|commit|update-ref)\b/.test(run) ||
  /refs\/heads\//.test(run) ||
  /\bgit\/refs\b/.test(run) ||
  /--method\s+(POST|PUT|PATCH|DELETE)\b/i.test(run);

const readReleasePlugins = (): unknown[] => {
  const raw: unknown = JSON.parse(
    readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
  );
  if (!isRecord(raw) || !isRecord(raw.release)) {
    throw new Error('package.json must declare a release section');
  }
  if (!Array.isArray(raw.release.plugins)) {
    throw new Error('package.json must declare release.plugins');
  }
  return raw.release.plugins;
};

describe('release config', () => {
  it('releases a patch version for a revert commit', () => {
    expect(readCommitAnalyzerReleaseRules()).toEqual(
      expect.arrayContaining([{ type: 'revert', release: 'patch' }]),
    );
  });

  it('creates GitHub releases without commenting on issues or pull requests or adding released labels', () => {
    const githubEntry = readReleasePlugins().find(
      (plugin) =>
        Array.isArray(plugin) && plugin[0] === '@semantic-release/github',
    );
    expect(githubEntry).toEqual([
      '@semantic-release/github',
      {
        successCommentCondition: false,
        failCommentCondition: false,
        releasedLabels: false,
      },
    ]);
  });

  it('does not write a changelog or commit release changes back to main', () => {
    expect(readReleasePlugins()).not.toContain('@semantic-release/changelog');
    const publishJob = parseDocument(
      readFileSync(
        join(__dirname, '..', '.github', 'workflows', 'publish.yml'),
        'utf8',
      ),
    ).getIn(['jobs', 'publish', 'steps']);
    const runCommands = isSeq(publishJob)
      ? publishJob.items.flatMap((step) => {
          const run = isMap(step) ? step.get('run') : undefined;
          return typeof run === 'string' ? [run] : [];
        })
      : [];
    expect(runCommands.length).toBeGreaterThan(0);
    expect(runCommands.filter(isBranchWriteCommand)).toEqual([]);
  });

  it('flags branch writes made by git or by the REST API', () => {
    expect(isBranchWriteCommand('git push origin main')).toBe(true);
    expect(isBranchWriteCommand('git commit -m "autogen: release"')).toBe(true);
    expect(isBranchWriteCommand('git update-ref refs/heads/main HEAD')).toBe(
      true,
    );
    expect(
      isBranchWriteCommand(
        'gh api --method PATCH repos/o/r/git/refs/heads/main -f sha=abc',
      ),
    ).toBe(true);
    expect(
      isBranchWriteCommand(
        'gh api --method PUT repos/o/r/contents/package.json -f branch=main',
      ),
    ).toBe(true);
    expect(isBranchWriteCommand('npx semantic-release')).toBe(false);
  });
});
