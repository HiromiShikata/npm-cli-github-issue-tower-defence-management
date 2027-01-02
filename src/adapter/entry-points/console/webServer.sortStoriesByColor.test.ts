import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';
import { startWebServer } from './webServer';

describe('POST /api/sortstoriesbycolor', () => {
  const testToken = 'integration-test-token-value';

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  const request = (
    server: http.Server,
    method: string,
    requestPath: string,
    body?: unknown,
  ): Promise<{ statusCode: number; body: string }> => {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server is not listening on a TCP port');
    }
    const payload = body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const httpRequest = http.request(
        {
          host: '127.0.0.1',
          port: address.port,
          path: requestPath,
          method,
          headers:
            payload === null
              ? {}
              : {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                },
        },
        (response) => {
          const chunks: Uint8Array[] = [];
          response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
            });
          });
        },
      );
      httpRequest.on('error', reject);
      if (payload !== null) {
        httpRequest.write(payload);
      }
      httpRequest.end();
    });
  };

  it('sorts story options by color and calls updateStoryList with the sorted options', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const updateStoryList = jest.fn().mockResolvedValue([]);
    const project: Project = {
      ...mock<Project>(),
      id: 'project-id',
      story: {
        name: 'Story',
        fieldId: 'story-field',
        databaseId: 1,
        stories: [
          { id: 'gray', name: 'Gray', color: 'GRAY', description: '' },
          { id: 'red', name: 'Red', color: 'RED', description: '' },
        ],
        workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
      },
    };
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProjectRepository: () => ({
        updateStoryList,
        getProject: jest.fn().mockResolvedValue(project),
      }),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/sortstoriesbycolor?k=${testToken}`,
        { pjcode: 'acme' },
      );
      expect(response.statusCode).toBe(200);
      expect(updateStoryList).toHaveBeenCalledWith(project, [
        { id: 'red', name: 'Red', color: 'RED', description: '' },
        { id: 'gray', name: 'Gray', color: 'GRAY', description: '' },
      ]);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not call updateStoryList when story options are already sorted by color', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-server-'));
    const updateStoryList = jest.fn().mockResolvedValue([]);
    const project: Project = {
      ...mock<Project>(),
      id: 'project-id',
      story: {
        name: 'Story',
        fieldId: 'story-field',
        databaseId: 1,
        stories: [
          { id: 'red', name: 'Red', color: 'RED', description: '' },
          { id: 'gray', name: 'Gray', color: 'GRAY', description: '' },
        ],
        workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
      },
    };
    const issueRepository = mock<IssueRepository>();
    const server = await startWebServer({
      accessToken: testToken,
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: path.join(tmpDir, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      resolveProject: async (pjcode) =>
        pjcode === 'acme' ? { pjcode, project } : null,
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveProjectRepository: () => ({
        updateStoryList,
        getProject: jest.fn().mockResolvedValue(project),
      }),
      port: 0,
    });
    try {
      const response = await request(
        server,
        'POST',
        `/api/sortstoriesbycolor?k=${testToken}`,
        { pjcode: 'acme' },
      );
      expect(response.statusCode).toBe(200);
      expect(updateStoryList).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
