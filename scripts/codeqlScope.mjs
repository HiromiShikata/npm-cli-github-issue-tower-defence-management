import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_FILE_PATTERN = /\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts)$/;
const SCREEN_DIRECTORY_PATTERN =
  /^src\/adapter\/entry-points\/console\/(?:v2\/)?ui\//;

const parseArguments = (argv) => {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === '--report') {
      options.report = true;
      continue;
    }
    if (!name.startsWith('--') || index + 1 >= argv.length) {
      throw new Error(`Unknown or incomplete argument: ${name}`);
    }
    options[name.slice(2)] = argv[index + 1];
    index += 1;
  }
  return options;
};

const loadTypeScript = (prefix) => {
  const requireFromPrefix = createRequire(path.join(prefix, 'package.json'));
  return requireFromPrefix('typescript');
};

const listSourceFiles = (repoRoot) =>
  execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], {
    encoding: 'utf8',
  })
    .split('\0')
    .filter((file) => SOURCE_FILE_PATTERN.test(file))
    .sort();

const loadCompilerOptions = (ts, repoRoot) => {
  const defaults = {
    allowJs: true,
    resolveJsonModule: true,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  };
  const tsconfigPath = path.join(repoRoot, 'tsconfig.json');
  if (!ts.sys.fileExists(tsconfigPath)) {
    return defaults;
  }
  const read = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(
      ts.flattenDiagnosticMessageText(read.error.messageText, '\n'),
    );
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, repoRoot);
  return {
    ...defaults,
    ...parsed.options,
    allowJs: true,
    resolveJsonModule: true,
  };
};

const createImportGraph = (ts, repoRoot, sourceFiles) => {
  const universe = new Set(sourceFiles);
  const compilerOptions = loadCompilerOptions(ts, repoRoot);
  const importsOf = new Map();

  for (const file of sourceFiles) {
    const absoluteFile = path.join(repoRoot, file);
    const text = ts.sys.readFile(absoluteFile) ?? '';
    const preprocessed = ts.preProcessFile(text, true, true);
    const targets = new Set();
    for (const imported of preprocessed.importedFiles) {
      const resolved = ts.resolveModuleName(
        imported.fileName,
        absoluteFile,
        compilerOptions,
        ts.sys,
      ).resolvedModule;
      if (resolved === undefined) {
        continue;
      }
      const relative = path.relative(repoRoot, resolved.resolvedFileName);
      if (universe.has(relative)) {
        targets.add(relative);
      }
    }
    importsOf.set(file, [...targets].sort());
  }
  return importsOf;
};

const closureOf = (roots, importsOf) => {
  const reached = new Set(roots);
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop();
    for (const target of importsOf.get(file) ?? []) {
      if (!reached.has(target)) {
        reached.add(target);
        queue.push(target);
      }
    }
  }
  return [...reached].sort();
};

export const computeScopes = (repoRoot, prefix) => {
  const ts = loadTypeScript(prefix);
  const sourceFiles = listSourceFiles(repoRoot);
  const importsOf = createImportGraph(ts, repoRoot, sourceFiles);
  const screenRoots = sourceFiles.filter((file) =>
    SCREEN_DIRECTORY_PATTERN.test(file),
  );
  const screenRootSet = new Set(screenRoots);
  const otherRoots = sourceFiles.filter((file) => !screenRootSet.has(file));
  const screen = closureOf(screenRoots, importsOf);
  const other = closureOf(otherRoots, importsOf);

  const startingFiles = [...screenRoots, ...otherRoots].sort();
  const covered = new Set([...screen, ...other]);
  const missing = sourceFiles.filter((file) => !covered.has(file));
  const startingMatchesUniverse =
    startingFiles.length === sourceFiles.length &&
    startingFiles.every((file, index) => file === sourceFiles[index]);

  return {
    universe: sourceFiles.length,
    startingFiles: {
      screen: screenRoots.length,
      other: otherRoots.length,
    },
    closure: {
      screen,
      other,
    },
    unionCount: covered.size,
    missing,
    covered: startingMatchesUniverse && missing.length === 0,
  };
};

const writeConfig = (outPath, files) => {
  const lines = [
    'name: codeql-scope',
    'paths:',
    ...files.map((file) => `  - ${JSON.stringify(file)}`),
  ];
  writeFileSync(outPath, `${lines.join('\n')}\n`);
};

const main = () => {
  const options = parseArguments(process.argv.slice(2));
  if (!options.repo || !options.prefix) {
    throw new Error('--repo and --prefix are required');
  }
  const scopes = computeScopes(options.repo, options.prefix);

  if (options.report) {
    const summary = {
      universe: scopes.universe,
      startingFiles: scopes.startingFiles,
      closure: {
        screen: scopes.closure.screen.length,
        other: scopes.closure.other.length,
      },
      unionCount: scopes.unionCount,
      missing: scopes.missing,
    };
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (!scopes.covered) {
      process.stderr.write(
        'CodeQL scopes do not cover every source file exactly once\n',
      );
      process.exit(1);
    }
    return;
  }

  if (!options.range || !options.out) {
    throw new Error('--range and --out are required without --report');
  }
  if (options.range !== 'screen' && options.range !== 'other') {
    throw new Error(`Unknown range: ${options.range}`);
  }
  if (!scopes.covered) {
    process.stderr.write(
      'CodeQL scopes do not cover every source file exactly once\n',
    );
    process.exit(1);
  }
  const files = scopes.closure[options.range];
  writeConfig(options.out, files);
  process.stdout.write(
    `range=${options.range} analyzed_files=${files.length} universe=${scopes.universe}\n`,
  );
};

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
