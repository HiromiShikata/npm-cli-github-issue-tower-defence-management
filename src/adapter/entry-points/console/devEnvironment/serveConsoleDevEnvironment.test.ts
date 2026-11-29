import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { handleCreateIssue } from '../consoleOperationApi';
import { createConsoleDevIssueRepository } from './consoleDevBoard';
import { startConsoleDevEnvironment } from './serveConsoleDevEnvironment';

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
      const lists = fs.readdirSync(
        path.join(environment.board.consoleDataOutputDir, 'dev'),
      );
      const content = lists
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
