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

export function resolveConsoleDevServeOptions(input: {
  port: string;
  dataDir: string | undefined;
}): { port: number; dataDir: string } {
  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid console development port: ${input.port}`);
  }
  if (port === 9980) {
    throw new Error(
      '9980 is the production console port and must not be used by the development environment',
    );
  }
  return {
    port,
    dataDir:
      input.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'console-dev-')),
  };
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
    accessToken: input.accessToken,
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

export const runConsoleDevEnvironment = async (options: {
  port: number;
  dataDir: string;
  uiDistDir: string;
}): Promise<never> => {
  const environment = await startConsoleDevEnvironment({
    ...options,
    accessToken: createConsoleDevAccessToken(),
  });
  console.log(`Console development environment: ${environment.url}`);
  console.log('Mock stand-ins only: no GitHub access, no production data.');
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
  });
  await environment.stop();
  process.exit(0);
};
