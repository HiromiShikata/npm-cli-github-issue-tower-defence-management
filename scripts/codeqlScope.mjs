import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_FILE_PATTERN = /\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts)$/;
const PROJECT_FILE_PATTERN = /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json)$/;
// CodeQL's JavaScript extractor reads the HTML entry pages of the console UIs.
const HTML_FILE_PATTERN = /\.html$/;
const SCREEN_DIRECTORY_PATTERN =
  /^src\/adapter\/entry-points\/console\/(?:v2\/)?ui\//;
const ENTRY_POINTS_DIRECTORY_PATTERN = /^src\/adapter\/entry-points\//;
const RANGES = ['screen', 'entry-points', 'other'];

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

const listTrackedFiles = (repoRoot) =>
  execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], {
    encoding: 'utf8',
  })
    .split('\0')
    .filter((file) => file !== '')
    .sort();

const listSourceFiles = (trackedFiles) =>
  trackedFiles.filter(
    (file) =>
      SOURCE_FILE_PATTERN.test(file) ||
      PROJECT_FILE_PATTERN.test(file) ||
      HTML_FILE_PATTERN.test(file),
  );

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
    if (HTML_FILE_PATTERN.test(file)) {
      // An HTML entry page's script points at a module under its own directory,
      // which the same scope already lists as a root, so it adds no import edge.
      importsOf.set(file, []);
      continue;
    }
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

const rangeOfRoot = (file) => {
  if (SCREEN_DIRECTORY_PATTERN.test(file)) {
    return 'screen';
  }
  if (ENTRY_POINTS_DIRECTORY_PATTERN.test(file)) {
    return 'entry-points';
  }
  return 'other';
};

export const computeScopes = (repoRoot, prefix) => {
  const ts = loadTypeScript(prefix);
  const trackedFiles = listTrackedFiles(repoRoot);
  const sourceFiles = listSourceFiles(trackedFiles);
  const importsOf = createImportGraph(ts, repoRoot, sourceFiles);
  const roots = Object.fromEntries(RANGES.map((range) => [range, []]));
  for (const file of sourceFiles) {
    roots[rangeOfRoot(file)].push(file);
  }
  const closure = Object.fromEntries(
    RANGES.map((range) => [range, closureOf(roots[range], importsOf)]),
  );

  const startingFileCount = RANGES.reduce(
    (count, range) => count + roots[range].length,
    0,
  );
  const covered = new Set(RANGES.flatMap((range) => closure[range]));
  const missing = sourceFiles.filter((file) => !covered.has(file));

  return {
    universe: sourceFiles.length,
    universeFiles: sourceFiles,
    trackedFiles,
    startingFiles: Object.fromEntries(
      RANGES.map((range) => [range, roots[range].length]),
    ),
    closure,
    unionCount: covered.size,
    missing,
    covered: startingFileCount === sourceFiles.length && missing.length === 0,
  };
};

const ancestorDirectories = (file) => {
  const parts = file.split('/');
  const directories = [];
  for (let depth = 1; depth < parts.length; depth += 1) {
    directories.push(parts.slice(0, depth).join('/'));
  }
  return directories;
};

const countByDirectory = (files) => {
  const counts = new Map();
  for (const file of files) {
    for (const directory of ancestorDirectories(file)) {
      counts.set(directory, (counts.get(directory) ?? 0) + 1);
    }
  }
  return counts;
};

// A directory entry `dir/**` also matches every tracked file under it, so it is
// used only when that directory holds no tracked file outside the analyzed universe.
export const compressPaths = (selected, universe, tracked) => {
  const universeCounts = countByDirectory(universe);
  const trackedCounts = countByDirectory(tracked);
  const selectedCounts = new Map();
  for (const file of selected) {
    for (const directory of ancestorDirectories(file)) {
      selectedCounts.set(directory, (selectedCounts.get(directory) ?? 0) + 1);
    }
  }
  const entries = new Set();
  for (const file of selected) {
    const fullDirectory = ancestorDirectories(file).find(
      (directory) =>
        universeCounts.get(directory) === selectedCounts.get(directory) &&
        trackedCounts.get(directory) === universeCounts.get(directory),
    );
    entries.add(fullDirectory === undefined ? file : `${fullDirectory}/**`);
  }
  return [...entries].sort();
};

const entryMatchesFile = (entry, file) =>
  entry.endsWith('/**')
    ? file.startsWith(entry.slice(0, -'**'.length))
    : file === entry;

export const entriesMatchFiles = (entries, expected, universe) => {
  const selected = universe.filter((file) =>
    entries.some((entry) => entryMatchesFile(entry, file)),
  );
  const wanted = [...new Set(expected)].sort();
  return (
    selected.length === wanted.length &&
    selected.every((file, index) => file === wanted[index])
  );
};

const MAX_CONFIG_PATH_BYTES = 131072;

const writeConfig = (outPath, entries) => {
  const lines = [
    'name: codeql-scope',
    'paths:',
    ...entries.map((entry) => `  - ${JSON.stringify(entry)}`),
  ];
  const text = `${lines.join('\n')}\n`;
  if (Buffer.byteLength(text) > MAX_CONFIG_PATH_BYTES) {
    throw new Error(
      `scope config is ${Buffer.byteLength(text)} bytes, above ${MAX_CONFIG_PATH_BYTES}`,
    );
  }
  writeFileSync(outPath, text);
  return Buffer.byteLength(text);
};

const main = () => {
  const options = parseArguments(process.argv.slice(2));
  if (!options.repo || !options.prefix) {
    throw new Error('--repo and --prefix are required');
  }
  const scopes = computeScopes(options.repo, options.prefix);

  if (options.report) {
    const entryMismatch = RANGES.filter(
      (range) =>
        !entriesMatchFiles(
          compressPaths(
            scopes.closure[range],
            scopes.universeFiles,
            scopes.trackedFiles,
          ),
          scopes.closure[range],
          scopes.universeFiles,
        ),
    );
    const summary = {
      universe: scopes.universe,
      startingFiles: scopes.startingFiles,
      closure: Object.fromEntries(
        RANGES.map((range) => [range, scopes.closure[range].length]),
      ),
      unionCount: scopes.unionCount,
      missing: scopes.missing,
      entryMismatch,
    };
    let extractedOutside = [];
    if (options.extracted) {
      const covered = new Set(RANGES.flatMap((range) => scopes.closure[range]));
      extractedOutside = readFileSync(options.extracted, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !covered.has(line));
      summary.extractedOutside = extractedOutside;
    }
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (
      !scopes.covered ||
      entryMismatch.length > 0 ||
      extractedOutside.length > 0
    ) {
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
  if (!RANGES.includes(options.range)) {
    throw new Error(`Unknown range: ${options.range}`);
  }
  if (!scopes.covered) {
    process.stderr.write(
      'CodeQL scopes do not cover every source file exactly once\n',
    );
    process.exit(1);
  }
  const files = scopes.closure[options.range];
  const entries = compressPaths(
    files,
    scopes.universeFiles,
    scopes.trackedFiles,
  );
  if (!entriesMatchFiles(entries, files, scopes.universeFiles)) {
    process.stderr.write(
      `scope config for ${options.range} does not list exactly the analyzed files\n`,
    );
    process.exit(1);
  }
  const bytes = writeConfig(options.out, entries);
  process.stdout.write(
    `range=${options.range} analyzed_files=${files.length} config_entries=${entries.length} config_bytes=${bytes} universe=${scopes.universe}\n`,
  );
};

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
