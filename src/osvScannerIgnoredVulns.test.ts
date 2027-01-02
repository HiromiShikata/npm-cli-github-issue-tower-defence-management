import { readFileSync } from 'fs';
import { join } from 'path';

type IgnoredVuln = {
  id: string;
  ignoreUntil: string;
  reason: string;
};

const repositoryRoot = join(__dirname, '..');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readIgnoredVulns = (): IgnoredVuln[] => {
  const text = readFileSync(join(repositoryRoot, 'osv-scanner.toml'), 'utf8');
  return text
    .split('[[IgnoredVulns]]')
    .slice(1)
    .map((block) => {
      const id = /^id\s*=\s*"([^"]*)"/m.exec(block)?.[1];
      const ignoreUntil = /^ignoreUntil\s*=\s*(\S+)/m.exec(block)?.[1];
      const reason = /^reason\s*=\s*"([^\n]*)"\s*$/m.exec(block)?.[1];
      if (
        id === undefined ||
        ignoreUntil === undefined ||
        reason === undefined
      ) {
        throw new Error(
          `osv-scanner.toml has an [[IgnoredVulns]] block without id, ignoreUntil or reason: ${block}`,
        );
      }
      return { id, ignoreUntil, reason };
    });
};

const readJsonRecord = (relativePath: string): Record<string, unknown> => {
  const raw: unknown = JSON.parse(
    readFileSync(join(repositoryRoot, relativePath), 'utf8'),
  );
  if (!isRecord(raw)) {
    throw new Error(`${relativePath} must be a JSON object`);
  }
  return raw;
};

const readLockfilePackages = (
  relativePath: string,
): Record<string, unknown> => {
  const raw = readJsonRecord(relativePath);
  if (!isRecord(raw.packages)) {
    throw new Error(`${relativePath} must declare a packages map`);
  }
  return raw.packages;
};

const isVersionAtLeast = (actual: string, required: string): boolean => {
  const a = actual.split('.').map(Number);
  const r = required.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > r[i]) return true;
    if (a[i] < r[i]) return false;
  }
  return true;
};

const isVulnerablePostcssSelectorParserVersion = (version: string): boolean =>
  (isVersionAtLeast(version, '4.0.0') && !isVersionAtLeast(version, '6.1.6')) ||
  (isVersionAtLeast(version, '7.0.0') && !isVersionAtLeast(version, '7.1.8'));

const lockfiles = ['package-lock.json', 'scripts/typescript/package-lock.json'];

describe('npm is replaced by an empty package that ships no bin', () => {
  it('depends on the local empty package lib/npm-stub and overrides npm with it', () => {
    const pkg = readJsonRecord('package.json');
    const overrides = isRecord(pkg.overrides) ? pkg.overrides : {};
    const devDependencies = isRecord(pkg.devDependencies)
      ? pkg.devDependencies
      : {};

    expect(devDependencies.npm).toBe('file:./lib/npm-stub');
    expect(overrides.npm).toBe('$npm');
  });

  it('declares no bin and no dependencies in lib/npm-stub', () => {
    const stub = readJsonRecord('lib/npm-stub/package.json');

    expect(stub.bin).toBeUndefined();
    expect(stub.dependencies).toBeUndefined();
  });

  it.each(lockfiles)(
    '%s has no installed copy of npm or of the packages npm bundles',
    (lockfile) => {
      const packages = readLockfilePackages(lockfile);
      const npmEntries = Object.keys(packages).filter((key) =>
        /(^|\/)node_modules\/npm(\/|$)/.test(key),
      );
      const installedCopies = npmEntries.filter((key) => {
        const entry = packages[key];
        return !(isRecord(entry) && entry.link === true);
      });

      expect(installedCopies).toEqual([]);
    },
  );
});

describe('osv-scanner.toml excludes no advisory of copies bundled inside npm', () => {
  it('has no [[IgnoredVulns]] entries', () => {
    const text = readFileSync(join(repositoryRoot, 'osv-scanner.toml'), 'utf8');
    const ignoredVulnBlocks = text.match(/^\[\[IgnoredVulns\]\]/gm) ?? [];
    const ignoredVulns = readIgnoredVulns();

    expect(ignoredVulnBlocks).toHaveLength(0);
    expect(ignoredVulns).toHaveLength(0);
  });
});

describe('vulnerable postcss-selector-parser copies are not outside npm', () => {
  it.each(lockfiles)(
    '%s has no vulnerable postcss-selector-parser copy',
    (lockfile) => {
      const packages = readLockfilePackages(lockfile);
      const vulnerable = Object.keys(packages)
        .filter((key) =>
          /(^|\/)node_modules\/postcss-selector-parser$/.test(key),
        )
        .map((key) => {
          const entry = packages[key];
          const version =
            isRecord(entry) && typeof entry.version === 'string'
              ? entry.version
              : '';
          return { key, version };
        })
        .filter(({ version }) =>
          isVulnerablePostcssSelectorParserVersion(version),
        );

      expect(vulnerable).toEqual([]);
    },
  );
});

describe('every non-bundled copy is at or above the fixed version', () => {
  const minimumVersions = [
    { name: 'glob', minimum: '14.0.6' },
    { name: 'minimatch', minimum: '11.0.8' },
    { name: 'tar', minimum: '8.0.0' },
  ];

  it.each(
    lockfiles.flatMap((lockfile) =>
      minimumVersions.map((m) => ({ lockfile, ...m })),
    ),
  )(
    '$lockfile has no $name copy below $minimum',
    ({ lockfile, name, minimum }) => {
      const packages = readLockfilePackages(lockfile);
      const outdated = Object.keys(packages)
        .filter((key) => new RegExp(`(^|/)node_modules/${name}$`).test(key))
        .map((key) => {
          const entry = packages[key];
          const version =
            isRecord(entry) && typeof entry.version === 'string'
              ? entry.version
              : '';
          return { key, version };
        })
        .filter(({ version }) => !isVersionAtLeast(version, minimum));

      expect(outdated).toEqual([]);
    },
  );
});
