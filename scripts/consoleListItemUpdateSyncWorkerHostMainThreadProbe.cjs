// Measures the largest main-thread event-loop gap of the console sync host
// while its worker performs delayed file operations. It runs as a plain Node
// process, not inside Jest, so the Jest heap and its garbage collection do not
// count toward the gap. The stall test runs it and reads the JSON it prints.

const fs = require('node:fs');
const workerThreads = require('node:worker_threads');
const typescript = require('typescript');

const installTypeScriptLoader = () => {
  const originalRead = fs.readFileSync;
  require.extensions['.ts'] = (loadedModule, sourceFileName) => {
    const source = originalRead(sourceFileName, 'utf8');
    const output = typescript.transpileModule(source, {
      compilerOptions: {
        module: typescript.ModuleKind.CommonJS,
        target: typescript.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;
    loadedModule._compile(output, sourceFileName);
  };
};

const workerBootstrap = (workerFilePath) => {
  const delayedMethods = [
    'readFileSync',
    'writeFileSync',
    'renameSync',
    'unlinkSync',
    'openSync',
    'existsSync',
    'statSync',
    'mkdirSync',
    'readdirSync',
  ];
  const fsModule = require('node:fs');
  const typescriptModule = require('typescript');
  const originalRead = fsModule.readFileSync;
  require.extensions['.ts'] = (loadedModule, sourceFileName) => {
    const source = originalRead(sourceFileName, 'utf8');
    const output = typescriptModule.transpileModule(source, {
      compilerOptions: {
        module: typescriptModule.ModuleKind.CommonJS,
        target: typescriptModule.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;
    loadedModule._compile(output, sourceFileName);
  };
  for (const name of delayedMethods) {
    const original = fsModule[name];
    fsModule[name] = function (...args) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      return original.apply(this, args);
    };
  }
  require(workerFilePath);
};

const RealWorker = workerThreads.Worker;
workerThreads.Worker = class extends RealWorker {
  constructor(fileName, options) {
    super(
      `(${workerBootstrap.toString()})(${JSON.stringify(String(fileName))});`,
      { ...options, eval: true },
    );
  }
};

installTypeScriptLoader();

const probe = async (operation) => {
  let last = performance.now();
  let largest = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    largest = Math.max(largest, now - last);
    last = now;
  }, 20);
  try {
    await new Promise((resolve) => setTimeout(resolve, 40));
    await operation();
    await new Promise((resolve) => setTimeout(resolve, 40));
    return largest;
  } finally {
    clearInterval(timer);
  }
};

const main = async () => {
  const input = JSON.parse(process.env.CONSOLE_SYNC_PROBE_INPUT);
  const { createConsoleListItemUpdateSyncWorkerHost } = require(
    input.hostModulePath,
  );
  const host = createConsoleListItemUpdateSyncWorkerHost({
    consoleDataOutputDir: input.consoleDataOutputDir,
    workerFilePath: input.workerFilePath,
  });
  const repository = host.repositoryForPjcode('board');
  const updatedAt = new Date(input.updatedAt);
  const updates = [{ url: input.url, updatedAt, commentCount: 2 }];
  const watermarks = new Map([['example/project', updatedAt]]);
  // The first call starts the worker and transpiles its modules. It runs
  // before the measurement starts, so the start-up cost is not counted.
  await repository.readIssueUpdateWatermark('example/project');
  const largestGapMs = await probe(async () => {
    await repository.patchIssueUpdates(updates);
    await repository.writeIssueUpdateWatermarks(watermarks);
  });
  await host.terminate();
  process.stdout.write(`${JSON.stringify({ largestGapMs })}\n`);
};

main().catch((error) => {
  process.stderr.write(
    `${String(error && error.stack ? error.stack : error)}\n`,
  );
  process.exit(1);
});
