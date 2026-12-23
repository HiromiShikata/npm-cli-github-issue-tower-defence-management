import { readFileSync } from 'fs';
import { join } from 'path';

type IgnoredVuln = {
  id: string;
  ignoreUntil: string;
  reason: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readIgnoredVulns = (): IgnoredVuln[] => {
  const text = readFileSync(join(__dirname, '..', 'osv-scanner.toml'), 'utf8');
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

const readLockfilePackages = (
  relativePath: string,
): Record<string, unknown> => {
  const raw: unknown = JSON.parse(
    readFileSync(join(__dirname, '..', relativePath), 'utf8'),
  );
  if (!isRecord(raw) || !isRecord(raw.packages)) {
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

const bundledAdvisoryIds = {
  glob: ['GHSA-3g3m-2fjr-6pw4', 'GHSA-qxr8-q827-836c', 'GHSA-c6wh-w8c3-cv3g'],
  minimatch: ['GHSA-c859-jr93-m5j4', 'GHSA-g3hv-75wg-m249'],
  tar: [
    'GHSA-25mm-r35j-6hgm',
    'GHSA-343g-5v7x-x325',
    'GHSA-3wwj-8j6r-q339',
    'GHSA-4pf9-5fpx-xmr6',
    'GHSA-5qxq-cgm8-6j7r',
    'GHSA-6wwr-g865-f46r',
    'GHSA-72fp-85cc-g945',
    'GHSA-7c32-79xj-j3jp',
    'GHSA-9239-v992-p74f',
    'GHSA-98v3-7xjr-fg83',
    'GHSA-9hmx-4f52-v64x',
    'GHSA-ffhw-4r4q-5cwv',
    'GHSA-gvrf-jx37-rjv5',
    'GHSA-hqgx-p3r3-2cfg',
    'GHSA-jmj2-9c5q-vw73',
    'GHSA-mhqm-9wj8-w7r4',
    'GHSA-mpg7-vg3p-wc3m',
    'GHSA-p96f-8xj2-g85p',
    'GHSA-ph3c-p786-j4rp',
    'GHSA-qv2w-fc3h-pm27',
    'GHSA-rgjp-p5j7-w36x',
    'GHSA-wpwg-r92p-fjjh',
    'GHSA-xm6h-2993-3ch9',
  ],
};

describe('osv-scanner.toml ignores for copies bundled inside npm', () => {
  const allBundledIds = Object.values(bundledAdvisoryIds).flat();

  it('lists 28 distinct bundled advisory ids', () => {
    expect(new Set(allBundledIds).size).toBe(28);
  });

  it.each(allBundledIds)(
    'ignores %s until 2027-01-06 with a reason naming the bundled npm copy',
    (id) => {
      const entries = readIgnoredVulns().filter((entry) => entry.id === id);

      expect(entries).toHaveLength(1);
      expect(entries[0].ignoreUntil).toBe('2027-01-06');
      expect(entries[0].reason).toContain('bundled');
      expect(entries[0].reason).toContain('npm');
    },
  );

  it.each(allBundledIds)(
    'time-boxes the ignore of %s with a valid date',
    (id) => {
      const entry = readIgnoredVulns().find((e) => e.id === id);

      expect(entry).toBeDefined();
      expect(entry?.ignoreUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(`${entry?.ignoreUntil}T00:00:00Z`))).toBe(
        false,
      );
    },
  );

  it.each(['GHSA-gcqx-w48m-w2h4', 'GHSA-fc5q-39xc-vjpf'])(
    'keeps the existing ignore of %s until 2026-12-10',
    (id) => {
      const entries = readIgnoredVulns().filter((entry) => entry.id === id);

      expect(entries).toHaveLength(1);
      expect(entries[0].ignoreUntil).toBe('2026-12-10');
    },
  );
});

describe('osv-scanner.toml ignore for the bundled postcss-selector-parser copy', () => {
  const postcssSelectorParserAdvisoryIds = ['GHSA-67xj-gfww-g738'];

  it.each(postcssSelectorParserAdvisoryIds)(
    'ignores %s until 2027-01-06 with a reason naming the bundled npm copy and its first fixed version',
    (id) => {
      const entries = readIgnoredVulns().filter((entry) => entry.id === id);

      expect(entries).toHaveLength(1);
      expect(entries[0].ignoreUntil).toBe('2027-01-06');
      expect(entries[0].reason).toContain('bundled');
      expect(entries[0].reason).toContain('npm');
      expect(entries[0].reason).toContain('7.1.8');
    },
  );
});

describe('vulnerable postcss-selector-parser copies are only the bundled npm copy', () => {
  const lockfiles = [
    'package-lock.json',
    'scripts/typescript/package-lock.json',
  ];

  it.each(lockfiles)(
    '%s has no vulnerable postcss-selector-parser copy outside node_modules/npm',
    (lockfile) => {
      const packages = readLockfilePackages(lockfile);
      const outsideBundledNpm = Object.keys(packages)
        .filter(
          (key) =>
            /(^|\/)node_modules\/postcss-selector-parser$/.test(key) &&
            !key.startsWith('node_modules/npm/node_modules/'),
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

      expect(outsideBundledNpm).toEqual([]);
    },
  );
});

describe('every non-bundled copy justifies ignoring the bundled npm advisories', () => {
  const lockfiles = [
    'package-lock.json',
    'scripts/typescript/package-lock.json',
  ];
  const bundledPrefix = 'node_modules/npm/node_modules/';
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
    '$lockfile has no $name copy outside npm below $minimum',
    ({ lockfile, name, minimum }) => {
      const packages = readLockfilePackages(lockfile);
      const outdated = Object.keys(packages)
        .filter(
          (key) =>
            new RegExp(`(^|/)node_modules/${name}$`).test(key) &&
            !key.startsWith(bundledPrefix),
        )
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
