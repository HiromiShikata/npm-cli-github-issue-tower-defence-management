import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  createConsoleDevBoard,
  createConsoleDevIssueRepository,
  createConsoleDevProjectRepository,
  CONSOLE_DEV_REPOSITORY_NAME,
  CONSOLE_DEV_REPOSITORY_OWNER,
  writeConsoleDevBoardLists,
  type ConsoleDevBoard,
} from './consoleDevBoard';
import { startWebServer, stopWebServer } from '../webServer';

export function resolveConsoleDevPort(port: string): number {
  const resolvedPort = Number(port);
  if (
    !Number.isInteger(resolvedPort) ||
    resolvedPort < 1 ||
    resolvedPort > 65535
  ) {
    throw new Error(`Invalid console development port: ${port}`);
  }
  if (resolvedPort === 9980) {
    throw new Error(
      '9980 is the production console port and must not be used by the development environment',
    );
  }
  return resolvedPort;
}

export const startConsoleDevEnvironment = async (input: {
  port: number;
  uiDistDir: string;
  dataDir: string;
  accessToken: string;
}): Promise<{
  url: string;
  board: ConsoleDevBoard;
  stop: () => Promise<void>;
}> => {
  const board = createConsoleDevBoard({
    pjcode: 'dev',
    consoleDataOutputDir: input.dataDir,
    devLogin: 'console-dev-user',
  });
  const issueRepository = createConsoleDevIssueRepository(board);
  const projectRepository = createConsoleDevProjectRepository(board);
  writeConsoleDevBoardLists(board);
  const server = await startWebServer({
    port: input.port,
    listenHost: '127.0.0.1',
    accessToken: input.accessToken,
    repositoryNameWithOwner: `${CONSOLE_DEV_REPOSITORY_OWNER}/${CONSOLE_DEV_REPOSITORY_NAME}`,
    uiDistDir: input.uiDistDir,
    consoleDataOutputDir: input.dataDir,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [board.pjcode],
    resolveGithubToken: null,
    issueRepository,
    resolveIssueRepository: () => issueRepository,
    resolveProject: async (pjcode) =>
      pjcode === board.pjcode ? { pjcode, project: board.project } : null,
    isPjcodeConfigured: (pjcode) => pjcode === board.pjcode,
    isRepositoryConfigured: (owner, repository) =>
      owner === CONSOLE_DEV_REPOSITORY_OWNER &&
      repository === CONSOLE_DEV_REPOSITORY_NAME,
    resolveProjectRepository: () => projectRepository,
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    await stopWebServer(server);
    throw new Error(
      'console development server is not listening on a TCP port',
    );
  }
  return {
    url: `http://127.0.0.1:${address.port}/projects/${board.pjcode}?k=${input.accessToken}`,
    board,
    stop: () => stopWebServer(server),
  };
};

export const createConsoleDevAccessToken = (): string =>
  randomBytes(24).toString('hex');

export function formatConsoleDevStartupLines(url: string): string[] {
  return [
    `Console development environment: ${url}`,
    'Mock stand-ins only: no GitHub access, no production data.',
  ];
}

export function makeConsoleDevDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'console-dev-'));
}

export function waitForConsoleDevShutdown(): Promise<void> {
  return new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
  });
}

const OS_ASSIGNED_PORT = 0;

export async function runServeConsoleDevCommand(
  options: { port?: string },
  dependencies?: {
    makeDataDir: () => string;
    waitForShutdown: () => Promise<void>;
    log: (line: string) => void;
    exit: (code: number) => void;
  },
): Promise<void> {
  const port =
    options.port === undefined
      ? OS_ASSIGNED_PORT
      : resolveConsoleDevPort(options.port);
  await runConsoleDevEnvironment(
    {
      port,
      uiDistDir: path.join(__dirname, '..', 'ui-dist'),
    },
    dependencies,
  );
}

export const runConsoleDevEnvironment = async (
  options: {
    port: number;
    uiDistDir: string;
  },
  dependencies?: {
    makeDataDir: () => string;
    waitForShutdown: () => Promise<void>;
    log: (line: string) => void;
    exit: (code: number) => void;
  },
): Promise<void> => {
  const resolvedDependencies = {
    makeDataDir: makeConsoleDevDataDir,
    waitForShutdown: waitForConsoleDevShutdown,
    log: (line: string) => console.log(line),
    exit: (code: number) => process.exit(code),
    ...dependencies,
  };
  const dataDir = resolvedDependencies.makeDataDir();
  const environment = await startConsoleDevEnvironment({
    port: options.port,
    uiDistDir: options.uiDistDir,
    dataDir,
    accessToken: createConsoleDevAccessToken(),
  });
  for (const line of formatConsoleDevStartupLines(environment.url)) {
    resolvedDependencies.log(line);
  }
  await resolvedDependencies.waitForShutdown();
  await environment.stop();
  resolvedDependencies.exit(0);
};
