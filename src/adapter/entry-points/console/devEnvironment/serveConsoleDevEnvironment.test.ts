import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { handleCreateIssue } from '../consoleOperationApi';
import { CONSOLE_LIST_TAB_NAMES } from '../consoleTabNames';
import { createConsoleDevIssueRepository } from './consoleDevBoard';
import * as webServerModule from '../webServer';
import {
  createConsoleDevAccessToken,
  formatConsoleDevStartupLines,
  makeConsoleDevDataDir,
  resolveConsoleDevPort,
  runServeConsoleDevCommand,
  runConsoleDevEnvironment,
  startConsoleDevEnvironment,
  waitForConsoleDevShutdown,
} from './serveConsoleDevEnvironment';

declare module './serveConsoleDevEnvironment' {
  export function makeConsoleDevDataDir(): string;
  export function resolveConsoleDevPort(port: string): number;
  export function formatConsoleDevStartupLines(url: string): string[];
  export function waitForConsoleDevShutdown(): Promise<void>;
  export function runServeConsoleDevCommand(
    options: { port: string },
    dependencies?: {
      makeDataDir: () => string;
      waitForShutdown: () => Promise<void>;
      log: (line: string) => void;
      exit: (code: number) => void;
    },
  ): Promise<void>;
}

const temporaryDirectories: string[] = [];
const realFetch = globalThis.fetch;
const nonLoopbackIPv4Addresses = Object.values(os.networkInterfaces())
  .flatMap((interfaces) => interfaces ?? [])
  .filter(
    (networkInterface) =>
      networkInterface.family === 'IPv4' && !networkInterface.internal,
  )
  .map((networkInterface) => networkInterface.address);
const bindingTest = nonLoopbackIPv4Addresses.length === 0 ? test.skip : test;

afterEach(() => {
  jest.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const createTemporaryDirectory = (): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-dev-server-'),
  );
  temporaryDirectories.push(directory);
  return directory;
};

const createFreePort = async (): Promise<number> => {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('free port server is not listening on a TCP port');
  }
  const port = address.port;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  return port;
};

const requestWithNodeHttp = async (
  url: string,
  options: {
    method?: string;
    body?: string;
    headers?: http.OutgoingHttpHeaders;
  } = {},
): Promise<{
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}> =>
  new Promise((resolve, reject) => {
    const request = http.request(
      url,
      { method: options.method ?? 'GET', headers: options.headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: response.headers,
          }),
        );
      },
    );
    request.once('error', reject);
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });

describe('served console development environment', () => {
  test('resolves console development server ports', () => {
    const cases = [
      { input: '9981', expectedPort: 9981, expectedErrorText: null },
      { input: '1', expectedPort: 1, expectedErrorText: null },
      { input: '65535', expectedPort: 65535, expectedErrorText: null },
      { input: '9980', expectedPort: null, expectedErrorText: '9980' },
      { input: '0', expectedPort: null, expectedErrorText: '0' },
      { input: '65536', expectedPort: null, expectedErrorText: '65536' },
      { input: '1.5', expectedPort: null, expectedErrorText: '1.5' },
      { input: 'abc', expectedPort: null, expectedErrorText: 'abc' },
    ];

    for (const testCase of cases) {
      const resolve = () => resolveConsoleDevPort(testCase.input);

      if (testCase.expectedErrorText === null) {
        expect(resolve()).toBe(testCase.expectedPort);
      } else {
        expect(resolve).toThrow(
          testCase.input === '9980'
            ? '9980'
            : 'Invalid console development port',
        );
      }
    }
  });

  test('creates unique console development access tokens', () => {
    const firstToken = createConsoleDevAccessToken();
    const secondToken = createConsoleDevAccessToken();

    expect(firstToken).toMatch(/^[0-9a-f]{48}$/);
    expect(secondToken).toMatch(/^[0-9a-f]{48}$/);
    expect(secondToken).not.toBe(firstToken);
  });

  test('formats console development startup lines', () => {
    expect(formatConsoleDevStartupLines('http://127.0.0.1:1/x')).toEqual([
      'Console development environment: http://127.0.0.1:1/x',
      'Mock stand-ins only: no GitHub access, no production data.',
    ]);
  });

  test('creates a console development data directory', () => {
    const directory = makeConsoleDevDataDir();

    try {
      expect(fs.statSync(directory).isDirectory()).toBe(true);
      expect(path.dirname(directory)).toBe(os.tmpdir());
      expect(path.basename(directory)).toMatch(/^console-dev-/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('waits for the next SIGINT to shut down', async () => {
    const listenerCount = process.listenerCount('SIGINT');
    const shutdown = waitForConsoleDevShutdown();

    process.emit('SIGINT');

    await expect(shutdown).resolves.toBeUndefined();
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });

  test('rejects an invalid serve console development port before starting', async () => {
    const makeDataDir = jest.fn(() => createTemporaryDirectory());

    await expect(
      runServeConsoleDevCommand(
        { port: '9980' },
        {
          makeDataDir,
          waitForShutdown: jest.fn(async () => undefined),
          log: jest.fn(),
          exit: jest.fn(),
        },
      ),
    ).rejects.toThrow('9980');
    expect(makeDataDir).not.toHaveBeenCalled();
  });

  test('starts concurrent development environments without a port option on distinct ports', async () => {
    const instanceCount = 2;
    let runningCount = 0;
    let markAllRunning: () => void = () => undefined;
    const allRunning = new Promise<void>((resolve) => {
      markAllRunning = resolve;
    });
    const startedUrls: string[] = [];
    const statusCodes: number[] = [];

    const runInstance = async (): Promise<void> => {
      const loggedLines: string[] = [];
      await runServeConsoleDevCommand(
        {},
        {
          makeDataDir: () => createTemporaryDirectory(),
          waitForShutdown: async () => {
            runningCount += 1;
            if (runningCount === instanceCount) {
              markAllRunning();
            }
            await allRunning;
            const startupLine = loggedLines.find((line) =>
              line.startsWith('Console development environment: '),
            );
            if (startupLine === undefined) {
              throw new Error('console development URL was not logged');
            }
            const url = startupLine.replace(
              'Console development environment: ',
              '',
            );
            startedUrls.push(url);
            const response = await requestWithNodeHttp(url);
            statusCodes.push(response.status);
          },
          log: (line: string) => loggedLines.push(line),
          exit: jest.fn<(code: number) => void>(),
        },
      );
    };

    await Promise.all(
      Array.from({ length: instanceCount }, () => runInstance()),
    );

    const ports = startedUrls.map((url) => new URL(url).port);
    expect(new Set(ports).size).toBe(instanceCount);
    expect(ports.every((port) => Number(port) > 0)).toBe(true);
    expect(statusCodes).toEqual([302, 302]);
  });

  test('runs the serve console development command through shutdown', async () => {
    const dataDirectory = createTemporaryDirectory();
    const port = await createFreePort();
    const loggedLines: string[] = [];
    const exit = jest.fn<(code: number) => void>();
    let redirectStatus = 0;
    let redirectLocation: string | undefined;

    await runServeConsoleDevCommand(
      { port: String(port) },
      {
        makeDataDir: () => dataDirectory,
        waitForShutdown: async () => {
          const startupLine = loggedLines.find((line) =>
            line.startsWith('Console development environment: '),
          );
          if (startupLine === undefined) {
            throw new Error('console development URL was not logged');
          }
          const url = startupLine.replace(
            'Console development environment: ',
            '',
          );
          const response = await requestWithNodeHttp(url);
          redirectStatus = response.status;
          redirectLocation = response.headers.location;
        },
        log: (line: string) => loggedLines.push(line),
        exit,
      },
    );

    expect(redirectStatus).toBe(302);
    expect(redirectLocation).toEqual(expect.any(String));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(loggedLines[0]).toMatch(
      /Console development environment: http:\/\/127\.0\.0\.1:\d+\/projects\/dev\?k=[0-9a-f]{48}$/,
    );
    expect(loggedLines[1]).toBe(
      'Mock stand-ins only: no GitHub access, no production data.',
    );
    expect(loggedLines).toHaveLength(2);
  });

  test('runs the console development environment through shutdown', async () => {
    const dataDirectory = createTemporaryDirectory();
    const uiDistDirectory = createTemporaryDirectory();
    fs.writeFileSync(path.join(uiDistDirectory, 'index.html'), '<html></html>');
    const port = await createFreePort();
    const loggedLines: string[] = [];
    const exit = jest.fn<(code: number) => void>();
    let statusCode = 0;
    let environmentUrl = '';

    await Reflect.apply(runConsoleDevEnvironment, undefined, [
      { port, uiDistDir: uiDistDirectory },
      {
        makeDataDir: () => dataDirectory,
        waitForShutdown: async () => {
          environmentUrl = loggedLines[0].replace(
            'Console development environment: ',
            '',
          );
          const redirectResponse = await requestWithNodeHttp(environmentUrl);
          expect(redirectResponse.status).toBe(302);
          const location = redirectResponse.headers.location;
          const setCookie = redirectResponse.headers['set-cookie']?.[0];
          expect(location).toEqual(expect.any(String));
          expect(setCookie).toEqual(expect.any(String));
          if (location === undefined || setCookie === undefined) {
            throw new Error(
              'development environment redirect headers are missing',
            );
          }
          const cookie = setCookie.split(';', 1)[0];
          statusCode = (
            await requestWithNodeHttp(
              new URL(location, environmentUrl).toString(),
              {
                headers: { Cookie: cookie },
              },
            )
          ).status;
        },
        log: (line: string) => loggedLines.push(line),
        exit,
      },
    ]);

    expect(statusCode).toBe(200);
    expect(loggedLines[0]).toMatch(
      /Console development environment: http:\/\/127\.0\.0\.1:\d+\/projects\/dev\?k=[0-9a-f]{48}$/,
    );
    expect(loggedLines).toHaveLength(2);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    await expect(requestWithNodeHttp(environmentUrl)).rejects.toBeDefined();
  });

  test('serves the board without GH_TOKEN and stops on request', async () => {
    const previousToken = process.env.GH_TOKEN;
    delete process.env.GH_TOKEN;
    const environment = await startConsoleDevEnvironment({
      port: 0,
      uiDistDir: path.resolve(__dirname, '..', 'ui-dist'),
      dataDir: createTemporaryDirectory(),
      accessToken: 'console-dev-token',
    });

    try {
      const response = await fetch(environment.url);
      expect(response.status).toBe(200);
    } finally {
      await environment.stop();
      if (previousToken === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousToken;
    }
  });

  test('rejects a port that is already in use', async () => {
    const dataDirectory = createTemporaryDirectory();
    const uiDistDirectory = createTemporaryDirectory();
    fs.writeFileSync(path.join(uiDistDirectory, 'index.html'), '<html></html>');
    const occupyingServer = net.createServer();

    await new Promise<void>((resolve, reject) => {
      occupyingServer.once('error', reject);
      occupyingServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = occupyingServer.address();
    if (address === null || typeof address === 'string') {
      await new Promise<void>((resolve, reject) => {
        occupyingServer.close((error) =>
          error === undefined ? resolve() : reject(error),
        );
      });
      throw new Error('occupying server is not listening on a TCP port');
    }

    try {
      await expect(
        startConsoleDevEnvironment({
          port: address.port,
          uiDistDir: uiDistDirectory,
          dataDir: dataDirectory,
          accessToken: 'console-dev-port-conflict-token',
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await new Promise<void>((resolve, reject) => {
        occupyingServer.close((error) =>
          error === undefined ? resolve() : reject(error),
        );
      });
    }
  });

  test('rejects a development server without a TCP address', async () => {
    const server = new http.Server();
    const startWebServer = jest
      .spyOn(webServerModule, 'startWebServer')
      .mockResolvedValue(server);
    jest.spyOn(webServerModule, 'stopWebServer').mockResolvedValue();

    await expect(
      startConsoleDevEnvironment({
        port: 1,
        uiDistDir: createTemporaryDirectory(),
        dataDir: createTemporaryDirectory(),
        accessToken: 'console-dev-non-tcp-token',
      }),
    ).rejects.toThrow(
      'console development server is not listening on a TCP port',
    );
    expect(startWebServer).toHaveBeenCalledWith(
      expect.objectContaining({ repositoryNameWithOwner: 'acme/tasks' }),
    );
  });

  bindingTest('binds the development server to loopback only', async () => {
    const environment = await startConsoleDevEnvironment({
      port: 0,
      uiDistDir: path.resolve(__dirname, '..', 'ui-dist'),
      dataDir: createTemporaryDirectory(),
      accessToken: 'console-dev-binding-token',
    });
    const environmentUrl = new URL(environment.url);
    const nonLoopbackUrl = new URL(environment.url);
    const nonLoopbackAddress = nonLoopbackIPv4Addresses[0];
    nonLoopbackUrl.hostname = nonLoopbackAddress;

    try {
      expect(environmentUrl.hostname).toBe('127.0.0.1');
      const redirectResponse = await requestWithNodeHttp(environment.url);
      expect(redirectResponse.status).toBe(302);
      const location = redirectResponse.headers.location;
      const setCookie = redirectResponse.headers['set-cookie']?.[0];
      expect(location).toEqual(expect.any(String));
      expect(setCookie).toEqual(expect.any(String));
      if (location === undefined || setCookie === undefined) {
        throw new Error('development environment redirect headers are missing');
      }
      const cookie = setCookie.split(';', 1)[0];
      await expect(
        requestWithNodeHttp(new URL(location, environment.url).toString(), {
          headers: { Cookie: cookie },
        }),
      ).resolves.toEqual(expect.objectContaining({ status: 200 }));
      await expect(
        requestWithNodeHttp(nonLoopbackUrl.toString()),
      ).rejects.toThrow();
    } finally {
      await environment.stop();
    }
  });

  test('runs the create flow offline while GH_TOKEN is absent', async () => {
    const previousToken = process.env.GH_TOKEN;
    delete process.env.GH_TOKEN;
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('fetch must not be called');
    });
    const environment = await startConsoleDevEnvironment({
      port: 0,
      uiDistDir: path.resolve(__dirname, '..', 'ui-dist'),
      dataDir: createTemporaryDirectory(),
      accessToken: 'console-dev-token',
    });

    try {
      const repository = createConsoleDevIssueRepository(environment.board);
      await handleCreateIssue(
        {
          resolveIssueRepository: () => repository,
          resolveProject: async () => ({
            pjcode: 'dev',
            project: environment.board.project,
          }),
          isPjcodeConfigured: () => true,
          isRepositoryConfigured: () => true,
          consoleDataOutputDir: null,
          createdIssueListingDelaysMs: [],
          issueAttachmentRepository: null,
          resolveProjectRepository: null,
          invalidateProject: null,
          updateProjectCacheEntry: null,
          patchItemIntoQueuedTab: null,
          resolveWorkflowProjectBinding: null,
          workflowRepositoryNameWithOwner: null,
        },
        {
          actionId: 'served-console-dev-create',
          pjcode: 'dev',
          title: 'served offline task',
          nameWithOwner: 'acme/tasks',
          storyName: '',
        },
      );
      const content = CONSOLE_LIST_TAB_NAMES.map((tab) =>
        fs.readFileSync(
          path.join(
            environment.board.consoleDataOutputDir,
            'dev',
            tab,
            'list.json',
          ),
          'utf8',
        ),
      ).join('\n');

      expect(content).toContain('served offline task');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await environment.stop();
      if (previousToken === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousToken;
    }
  });

  test('creates a task over HTTP without calling GitHub', async () => {
    const uiDistDirectory = createTemporaryDirectory();
    fs.writeFileSync(path.join(uiDistDirectory, 'index.html'), '<html></html>');
    const environment = await startConsoleDevEnvironment({
      port: 0,
      uiDistDir: uiDistDirectory,
      dataDir: createTemporaryDirectory(),
      accessToken: 'console-dev-fixture-token',
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('fetch must not be called');
    });
    const title = 'HTTP offline development task';

    try {
      const boardResponse = await realFetch(environment.url);
      const createResponse = await realFetch(
        `${new URL(environment.url).origin}/api/createissue?k=console-dev-fixture-token`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            actionId: 'http-offline-create',
            pjcode: 'dev',
            title,
            body: 'Created through the HTTP handler.',
            nameWithOwner: 'acme/tasks',
            destination: 'Project',
            storyName: '',
            agentOptionId: '',
          }),
        },
      );
      const startupRouteResponses = await Promise.all(
        ['/api/airplanesync', '/api/img'].map((requestPath) =>
          realFetch(
            `${new URL(environment.url).origin}${requestPath}?k=console-dev-fixture-token`,
          ),
        ),
      );
      const content = CONSOLE_LIST_TAB_NAMES.map((tab) =>
        fs.readFileSync(
          path.join(
            environment.board.consoleDataOutputDir,
            'dev',
            tab,
            'list.json',
          ),
          'utf8',
        ),
      ).join('\n');

      expect(boardResponse.status).toBe(200);
      expect(createResponse.ok).toBe(true);
      expect(startupRouteResponses).toHaveLength(2);
      expect(content).toContain(title);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await environment.stop();
    }
  });
});
