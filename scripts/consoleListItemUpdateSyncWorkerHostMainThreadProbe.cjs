const fs = require('node:fs');
const workerThreads = require('node:worker_threads');
const typescript = require('typescript');

function installTypeScriptLoader(fsModule, typescriptModule) {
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
}

function delayFsMethods(fsModule) {
  const names = [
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
  const originals = new Map();
  for (const name of names) {
    const original = fsModule[name];
    originals.set(name, original);
    fsModule[name] = function (...args) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      return original.apply(this, args);
    };
  }
  return () => {
    for (const [name, original] of originals) fsModule[name] = original;
  };
}

const workerSource = `
${installTypeScriptLoader.toString()}
${delayFsMethods.toString()}
const fsModule = require('node:fs');
installTypeScriptLoader(fsModule, require('typescript'));
delayFsMethods(fsModule);
require(process.env.CONSOLE_SYNC_PROBE_WORKER_PATH);
`;

const RealWorker = workerThreads.Worker;
workerThreads.Worker = class extends RealWorker {
  constructor(fileName, options) {
    super(workerSource, {
      ...options,
      eval: true,
      env: { ...process.env, CONSOLE_SYNC_PROBE_WORKER_PATH: String(fileName) },
    });
  }
};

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
  installTypeScriptLoader(fs, typescript);
  const { createConsoleListItemUpdateSyncWorkerHost } = require(
    input.hostModulePath,
  );
  const runInProcess = input.mode === 'mainThread';
  const host = createConsoleListItemUpdateSyncWorkerHost({
    consoleDataOutputDir: input.consoleDataOutputDir,
    workerFilePath: input.workerFilePath,
    runInProcess,
  });
  const repository = host.repositoryForPjcode('board');
  const updatedAt = new Date(input.updatedAt);
  const updates = [{ url: input.url, updatedAt, commentCount: 2 }];
  const watermarks = new Map([['example/project', updatedAt]]);
  const operation = async () => {
    await repository.patchIssueUpdates(updates);
    await repository.writeIssueUpdateWatermarks(watermarks);
  };
  if (!runInProcess) {
    await repository.readIssueUpdateWatermark('example/project');
  }
  const largestGapMs = await probe(async () => {
    if (!runInProcess) {
      await operation();
      return;
    }
    const restore = delayFsMethods(fs);
    try {
      await operation();
    } finally {
      restore();
    }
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
