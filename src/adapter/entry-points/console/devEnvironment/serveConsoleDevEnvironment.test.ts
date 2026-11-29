import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { handleCreateIssue } from '../consoleOperationApi';
import { CONSOLE_LIST_TAB_NAMES } from '../consoleTabNames';
import { createConsoleDevIssueRepository } from './consoleDevBoard';
import {
  resolveConsoleDevServeOptions,
  startConsoleDevEnvironment,
} from './serveConsoleDevEnvironment';

declare module './serveConsoleDevEnvironment' {
  export function resolveConsoleDevServeOptions(input: {
    port: string;
    dataDir: string | undefined;
  }): { port: number; dataDir: string };
}

const temporaryDirectories: string[] = [];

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
      const resolve = () =>
        resolveConsoleDevServeOptions({
          port: testCase.input,
          dataDir: '/provided/data',
        });

      if (testCase.expectedErrorText === null) {
        expect(resolve().port).toBe(testCase.expectedPort);
      } else {
        expect(resolve).toThrow(testCase.expectedErrorText);
      }
    }
  });

  test('keeps a provided data directory unchanged without creating it', () => {
    const parentDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-dev-options-'),
    );
    const dataDir = path.join(parentDirectory, 'provided');

    try {
      const options = resolveConsoleDevServeOptions({
        port: '9981',
        dataDir,
      });

      expect(options.dataDir).toBe(dataDir);
      expect(fs.existsSync(dataDir)).toBe(false);
    } finally {
      fs.rmSync(parentDirectory, { recursive: true, force: true });
    }
  });

  test('creates a temporary data directory when none is provided', () => {
    const options = resolveConsoleDevServeOptions({
      port: '9981',
      dataDir: undefined,
    });

    try {
      expect(path.dirname(options.dataDir)).toBe(os.tmpdir());
      expect(fs.existsSync(options.dataDir)).toBe(true);
    } finally {
      fs.rmSync(options.dataDir, { recursive: true, force: true });
    }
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
      const content = CONSOLE_LIST_TAB_NAMES
        .map((tab) =>
          fs.readFileSync(
            path.join(
              environment.board.consoleDataOutputDir,
              'dev',
              tab,
              'list.json',
            ),
            'utf8',
          ),
        )
        .join('\n');

      expect(content).toContain('served offline task');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await environment.stop();
      if (previousToken === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousToken;
    }
  });
});
