import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

const issueUrl = 'https://github.com/example/repo/issues/1';

jest.mock('../../../domain/usecases/ProcessInboundMessagesUseCase', () => ({
  ProcessInboundMessagesUseCase: jest
    .fn()
    .mockImplementation((dependencies) => ({
      execute: jest.fn(async () => {
        if (dependencies.issueStatusRepository !== undefined)
          await dependencies.issueStatusRepository.updateIssueStatus(
            issueUrl,
            'Awaiting Workspace',
          );
        return { outcomes: [], triageUsages: [] };
      }),
    })),
}));

describe('ingestInboundMessages status-change notification', () => {
  it('executes the CLI command and reports its Status write', async () => {
    const requests: Array<{ body: string; token: string | undefined }> = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        requests.push({
          body,
          token:
            typeof request.headers['x-pv-token'] === 'string'
              ? request.headers['x-pv-token']
              : undefined,
        });
        response.end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server address missing');
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-ingest-'),
    );
    const criteriaFilePath = path.join(directory, 'criteria.md');
    const rulesFilePath = path.join(directory, 'rules.md');
    const configFilePath = path.join(directory, 'config.yml');
    const messagesFilePath = path.join(directory, 'messages.json');
    fs.writeFileSync(criteriaFilePath, 'criteria');
    fs.writeFileSync(rulesFilePath, 'rules');
    fs.writeFileSync(messagesFilePath, '[]');
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({
        manager: 'manager',
        inTmuxConsoleBaseUrl: `http://127.0.0.1:${address.port}`,
        consoleAccessToken: 'test-console-token',
        inboundMessageIngest: {
          stateFilePath: path.join(directory, 'state.json'),
          stateDirectoryPath: directory,
          triage: { model: 'model' },
          opusCheck: { model: 'model', rulesFilePath },
          projects: [
            {
              projectCode: 'example',
              criteriaFilePath,
              taskRepository: 'example/repo',
              projectUrl: 'https://github.com/orgs/example/projects/1',
              skipLabelIds: [],
              newTaskLabelNames: [],
            },
          ],
        },
      }),
    );
    process.env.GH_TOKEN = 'test-github-token';
    const { program } = await import('./index');
    try {
      await program.parseAsync([
        'node',
        'test',
        'ingestInboundMessages',
        '--configFilePath',
        configFilePath,
        '--projectCode',
        'example',
        '--messagesFilePath',
        messagesFilePath,
      ]);
      expect(requests).toEqual([
        {
          body: JSON.stringify({ urls: [issueUrl] }),
          token: 'test-console-token',
        },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
