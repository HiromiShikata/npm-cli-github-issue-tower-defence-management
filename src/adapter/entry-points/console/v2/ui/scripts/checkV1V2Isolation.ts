import { readdirSync, readFileSync, statSync } from 'node:fs';
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { fileURLToPath } from 'node:url';

export type ConsoleV1V2Violation = {
  kind: 'v2-imports-v1' | 'v1-imports-v2';
  from: string;
  to: string;
};

type ImportCache = Map<string, string[]>;

const supportedExtensions = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];
const skippedDirectoryNames = new Set([
  'node_modules',
  'dist',
  'storybook-static',
  'coverage',
  'playwright-report',
  'test-results',
]);

const collectSourceFiles = (directory: string): string[] => {
  const sourceFiles: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!skippedDirectoryNames.has(entry.name)) {
        sourceFiles.push(...collectSourceFiles(join(directory, entry.name)));
      }
      continue;
    }

    if (entry.isFile() && supportedExtensions.includes(extname(entry.name))) {
      sourceFiles.push(join(directory, entry.name));
    }
  }

  return sourceFiles;
};

const isInsideString = (source: string, position: number): boolean => {
  let quote: string | null = null;
  let escaped = false;

  for (let index = 0; index < position; index += 1) {
    const character = source[index];
    if (escaped) {
      escaped = false;
    } else if (character === '\\' && quote !== null) {
      escaped = true;
    } else if (
      quote === null &&
      (character === "'" || character === '"' || character === '`')
    ) {
      quote = character;
    } else if (quote === character) {
      quote = null;
    }
  }

  return quote !== null;
};

const collectRelativeSpecifiers = (source: string): string[] => {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(?<!:)\/\/.*$/gm, '');
  const specifiers = new Set<string>();
  const patterns = [
    /\bimport\s+(?:[\s\S]*?\s+from\s+)?(['"])(\.{1,2}\/[^'"]+)\1/g,
    /\bexport\s+[\s\S]*?\s+from\s+(['"])(\.{1,2}\/[^'"]+)\1/g,
    /\bimport\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g,
    /\brequire\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g,
  ];

  for (const pattern of patterns) {
    for (const match of withoutComments.matchAll(pattern)) {
      if (
        match.index !== undefined &&
        !isInsideString(withoutComments, match.index)
      ) {
        specifiers.add(match[2]);
      }
    }
  }

  return [...specifiers];
};

const resolveImport = (
  sourceFile: string,
  specifier: string,
): string | null => {
  const unresolvedPaths = [
    resolve(dirname(sourceFile), specifier),
    resolve(sourceFile, specifier),
  ];

  for (const unresolvedPath of unresolvedPaths) {
    const candidates = [unresolvedPath];

    for (const extension of supportedExtensions) {
      candidates.push(`${unresolvedPath}${extension}`);
    }
    for (const extension of supportedExtensions) {
      candidates.push(join(unresolvedPath, `index${extension}`));
    }

    for (const candidate of candidates) {
      if (
        isAbsolute(candidate) &&
        statSync(candidate, { throwIfNoEntry: false })?.isFile()
      ) {
        return candidate;
      }
    }
  }

  return null;
};

const parseImports = (
  sourceFile: string,
  importCache: ImportCache,
): string[] => {
  const cachedImports = importCache.get(sourceFile);
  if (cachedImports) {
    return cachedImports;
  }

  const imports = collectRelativeSpecifiers(readFileSync(sourceFile, 'utf8'))
    .map((specifier) => resolveImport(sourceFile, specifier))
    .filter(
      (resolvedImport): resolvedImport is string => resolvedImport !== null,
    );
  importCache.set(sourceFile, imports);
  return imports;
};

const walkImports = (
  startFile: string,
  startKind: 'v1' | 'v2',
  v1Files: Set<string>,
  v2Files: Set<string>,
  importCache: ImportCache,
  bridgeFile: string,
): ConsoleV1V2Violation[] => {
  const violations: ConsoleV1V2Violation[] = [];
  const visitedFiles = new Set<string>([startFile]);
  const pendingFiles = [...parseImports(startFile, importCache)];

  while (pendingFiles.length > 0) {
    const reachedFile = pendingFiles.shift();
    if (!reachedFile) {
      continue;
    }
    if (visitedFiles.has(reachedFile)) {
      continue;
    }
    visitedFiles.add(reachedFile);

    if (reachedFile === bridgeFile) {
      if (startKind === 'v2') {
        violations.push({
          kind: 'v2-imports-v1',
          from: startFile,
          to: reachedFile,
        });
      }
      continue;
    }

    if (startKind === 'v2' && v1Files.has(reachedFile)) {
      violations.push({
        kind: 'v2-imports-v1',
        from: startFile,
        to: reachedFile,
      });
      continue;
    }
    if (startKind === 'v1' && v2Files.has(reachedFile)) {
      violations.push({
        kind: 'v1-imports-v2',
        from: startFile,
        to: reachedFile,
      });
      continue;
    }

    pendingFiles.push(...parseImports(reachedFile, importCache));
  }

  return violations;
};

export const findConsoleV1V2Violations = ({
  consoleDir,
}: {
  consoleDir: string;
}): ConsoleV1V2Violation[] => {
  const resolvedConsoleDir = resolve(consoleDir);
  const sourceFiles = collectSourceFiles(resolvedConsoleDir);
  const v2Directory = resolve(resolvedConsoleDir, 'v2');
  const v2Files = new Set(
    sourceFiles.filter((sourceFile) => {
      const pathFromV2Directory = relative(v2Directory, sourceFile);
      return (
        pathFromV2Directory === '' ||
        (!pathFromV2Directory.startsWith('..') &&
          !isAbsolute(pathFromV2Directory))
      );
    }),
  );
  const v1Files = new Set(
    sourceFiles.filter(
      (sourceFile) =>
        !v2Files.has(sourceFile) &&
        sourceFile !== resolve(resolvedConsoleDir, 'consoleHttpHost.ts'),
    ),
  );
  const importCache: ImportCache = new Map();
  const violations = new Map<string, ConsoleV1V2Violation>();

  for (const sourceFile of v2Files) {
    for (const violation of walkImports(
      sourceFile,
      'v2',
      v1Files,
      v2Files,
      importCache,
      resolve(resolvedConsoleDir, 'consoleHttpHost.ts'),
    )) {
      violations.set(
        `${violation.kind}:${violation.from}:${violation.to}`,
        violation,
      );
    }
  }
  for (const sourceFile of v1Files) {
    for (const violation of walkImports(
      sourceFile,
      'v1',
      v1Files,
      v2Files,
      importCache,
      resolve(resolvedConsoleDir, 'consoleHttpHost.ts'),
    )) {
      violations.set(
        `${violation.kind}:${violation.from}:${violation.to}`,
        violation,
      );
    }
  }

  return [...violations.values()];
};

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === resolve(modulePath)) {
  const consoleDir =
    process.argv[2] ?? resolve(dirname(modulePath), '..', '..', '..');
  const violations = findConsoleV1V2Violations({ consoleDir });

  if (violations.length === 0) {
    console.log('no console V1/V2 import');
  } else {
    for (const violation of violations) {
      console.log(`${violation.kind} ${violation.from} -> ${violation.to}`);
    }
    process.exitCode = 1;
  }
}
