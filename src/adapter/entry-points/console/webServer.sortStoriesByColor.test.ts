import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';
import { startWebServer } from './webServer';

describe('POST /api/sortstoriesbycolor', () => {
  it('dispatches the sort stories by color operation', async () => {
    const project: Project = { ...mock<Project>(), id: 'project-id', story: {
      name: 'Story', fieldId: 'story-field', databaseId: 1, stories: [
        { id: 'red', name: 'Red', color: 'RED', description: '' },
        { id: 'gray', name: 'Gray', color: 'GRAY', description: '' },
      ], workflowManagementStory: { id: 'workflow-id', name: 'Workflow' },
    } };
    const updateStoryList = jest.fn().mockResolvedValue([]);
    const temporaryDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'console-sort-'));
    const server = await startWebServer({
      accessToken: 'test-token', uiDistDir: path.join(temporaryDirectory, 'ui-dist'), consoleDataOutputDir: null,
      inTmuxDataDir: null, dashboardDir: null, dashboardDataDir: null, dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(), resolveProject: async () => ({ pjcode: 'acme', project }),
      resolveProjectRepository: () => ({ getProject: async () => project, updateStoryList }), port: 0,
    });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('server is not listening');
      const response = await new Promise<{ statusCode: number }>((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port: address.port, path: '/api/sortstoriesbycolor?k=test-token', method: 'POST', headers: { 'content-type': 'application/json' } }, (incoming) => {
          incoming.resume();
          incoming.on('end', () => resolve({ statusCode: incoming.statusCode ?? 0 }));
        });
        request.on('error', reject);
        request.end(JSON.stringify({ pjcode: 'acme' }));
      });
      expect(response.statusCode).toBe(200);
      expect(updateStoryList).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await fs.promises.rm(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
