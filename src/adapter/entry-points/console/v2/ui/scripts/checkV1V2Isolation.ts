import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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

export type ConsoleV1V2SharedImport = {
  from: string;
  to: string;
};

const isTestFile = (sourceFile: string): boolean =>
  /\.test\.[cm]?[jt]sx?$/.test(sourceFile) ||
  /\.spec\.[cm]?[jt]sx?$/.test(sourceFile);

const stripTypeOnlyImports = (source: string): string =>
  source
    .replace(/\bimport\s+type\s+[\s\S]*?\sfrom\s+(['"])[^'"]+\1\s*;?/g, '')
    .replace(/\bexport\s+type\s+[\s\S]*?\sfrom\s+(['"])[^'"]+\1\s*;?/g, '');

const parseRuntimeImports = (sourceFile: string): string[] =>
  collectRelativeSpecifiers(
    stripTypeOnlyImports(readFileSync(sourceFile, 'utf8')),
  )
    .map((specifier) => resolveImport(sourceFile, specifier))
    .filter(
      (resolvedImport): resolvedImport is string => resolvedImport !== null,
    );

export const consoleV1V2TdpmCoreModules = [
  'src/adapter/entry-points/cli/projectConfig.ts',
  'src/adapter/repositories/githubGraphqlClient.ts',
  'src/adapter/repositories/GraphqlProjectRepository.ts',
  'src/adapter/repositories/LocalStorageRepository.ts',
  'src/adapter/repositories/LocalStorageCacheRepository.ts',
  'src/adapter/repositories/localStorageCacheDirectory.ts',
  'src/adapter/repositories/issue/githubRateLimitRetry.ts',
  'src/adapter/http/boundedRequestBody.ts',
];

export const findConsoleV1V2SharedImports = ({
  consoleDir,
  sharedImportExceptions = [],
}: {
  consoleDir: string;
  sharedImportExceptions?: string[];
}): ConsoleV1V2SharedImport[] => {
  const resolvedConsoleDir = resolve(consoleDir);
  const v2Directory = resolve(resolvedConsoleDir, 'v2');
  const domainDirectory = resolve(
    resolvedConsoleDir,
    '..',
    '..',
    '..',
    'domain',
  );
  const dispatcherFile = resolve(resolvedConsoleDir, 'consoleHttpHost.ts');
  const exceptions = new Set(
    sharedImportExceptions.map((file) => resolve(file)),
  );
  const sourceFiles = collectSourceFiles(resolvedConsoleDir).filter(
    (sourceFile) => !isTestFile(sourceFile),
  );
  const isUnder = (directory: string, file: string): boolean => {
    const pathFromDirectory = relative(directory, file);
    return (
      !pathFromDirectory.startsWith('..') && !isAbsolute(pathFromDirectory)
    );
  };
  const v2Files = sourceFiles.filter((sourceFile) =>
    isUnder(v2Directory, sourceFile),
  );
  const v1Files = sourceFiles.filter(
    (sourceFile) =>
      !isUnder(v2Directory, sourceFile) && sourceFile !== dispatcherFile,
  );
  const v1ImportedFiles = new Set<string>();
  for (const v1File of v1Files) {
    for (const imported of parseRuntimeImports(v1File)) {
      v1ImportedFiles.add(imported);
    }
  }
  const shared = new Map<string, ConsoleV1V2SharedImport>();
  const wiredFiles = [
    ...v2Files,
    ...(existsSync(dispatcherFile) ? [dispatcherFile] : []),
  ];
  for (const v2File of wiredFiles) {
    for (const imported of parseRuntimeImports(v2File)) {
      if (
        !v1ImportedFiles.has(imported) ||
        isUnder(domainDirectory, imported) ||
        exceptions.has(imported)
      )
        continue;
      shared.set(`${v2File}:${imported}`, { from: v2File, to: imported });
    }
  }
  return [...shared.values()];
};

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === resolve(modulePath)) {
  const consoleDir =
    process.argv[2] ?? resolve(dirname(modulePath), '..', '..', '..');
  const violations = findConsoleV1V2Violations({ consoleDir });
  const repositoryRoot = resolve(consoleDir, '..', '..', '..', '..');
  const sharedImports = findConsoleV1V2SharedImports({
    consoleDir,
    sharedImportExceptions: consoleV1V2TdpmCoreModules.map((file) =>
      join(repositoryRoot, file),
    ),
  });

  if (violations.length === 0 && sharedImports.length === 0) {
    console.log('no console V1/V2 import');
  } else {
    for (const violation of violations) {
      console.log(`${violation.kind} ${violation.from} -> ${violation.to}`);
    }
    for (const sharedImport of sharedImports) {
      console.log(
        `v2-shares-v1-module ${sharedImport.from} -> ${sharedImport.to}`,
      );
    }
    process.exitCode = 1;
  }
}
