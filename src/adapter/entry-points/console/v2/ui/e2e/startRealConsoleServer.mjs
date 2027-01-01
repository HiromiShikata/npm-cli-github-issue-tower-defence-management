import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const uiDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const repositoryRoot = path.resolve(uiDirectory, '../../../../../..');
const accessToken = process.env.CONSOLE_V2_E2E_ACCESS_TOKEN;
const port = process.env.CONSOLE_V2_E2E_PORT;
if (!accessToken || !port) {
  throw new Error(
    'CONSOLE_V2_E2E_ACCESS_TOKEN and CONSOLE_V2_E2E_PORT are required',
  );
}
if (!process.env.GH_TOKEN) {
  throw new Error('GH_TOKEN is required to start the real console server');
}

execFileSync('npm', ['run', 'build'], { cwd: uiDirectory, stdio: 'inherit' });
execFileSync('npx', ['tsc', '-p', './tsconfig.build.json'], {
  cwd: repositoryRoot,
  stdio: 'inherit',
});
cpSync(
  path.join(uiDirectory, 'dist'),
  path.join(repositoryRoot, 'bin/adapter/entry-points/console/v2-ui-dist'),
  { recursive: true },
);

const workDirectory = mkdtempSync(path.join(tmpdir(), 'console-v2-e2e-'));
const configFilePath = path.join(workDirectory, 'serveWeb.config.yaml');
writeFileSync(
  configFilePath,
  JSON.stringify({
    consoleAccessToken: accessToken,
    projectUrl: 'https://github.com/users/HiromiShikata/projects/49',
    projectName: 'acme',
  }),
  { mode: 0o600 },
);

const environment = {
  ...process.env,
  XDG_CACHE_HOME: path.join(workDirectory, 'cache'),
  XDG_STATE_HOME: path.join(workDirectory, 'state'),
};
delete environment.TDPM_FLEET_CONFIG;

const server = spawn(
  process.execPath,
  [
    path.join(repositoryRoot, 'bin/adapter/entry-points/cli/index.js'),
    'serveWeb',
    '--configFilePath',
    configFilePath,
    '--port',
    port,
    '--dashboardProjectNames',
    'acme',
    '--consoleDataOutputDir',
    path.join(workDirectory, 'console-data'),
    '--inTmuxDataDir',
    path.join(workDirectory, 'in-tmux'),
    '--dashboardDir',
    path.join(workDirectory, 'dashboard'),
  ],
  { cwd: workDirectory, env: environment, stdio: 'inherit' },
);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.kill(signal));
}
server.on('exit', (code) => {
  rmSync(workDirectory, { recursive: true, force: true });
  process.exit(code ?? 0);
});
