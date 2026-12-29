import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

jest.mock('./inboundOperations', () => {
  const actual = jest.requireActual<typeof import('./inboundOperations')>('./inboundOperations');
  return {
    ...actual,
    runWakeInboundRecordedIssues: jest.fn(async (_options: unknown, repositories: { issueRepository: { updateStatus: Function } }) => {
      await repositories.issueRepository.updateStatus(
        { id: 'project', status: { fieldId: 'status-field', statuses: [{ id: 'next', name: 'Next' }] } },
        { itemId: 'item', url: 'https://github.com/example/repo/issues/1' },
        'next',
      );
      return { woken: [], skipped: [], failed: [] };
    }),
    runInboundInterimReplyTimer: jest.fn().mockResolvedValue({ sent: [], skipped: [], failed: [] }),
  };
});
jest.mock('../../repositories/GraphqlProjectRepository', () => ({ GraphqlProjectRepository: jest.fn().mockImplementation(() => ({ findProjectIdByUrl: jest.fn(), getProject: jest.fn() })) }));
jest.mock('../../repositories/issue/ApiV3IssueRepository', () => ({ ApiV3IssueRepository: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../repositories/issue/RestIssueRepository', () => ({ RestIssueRepository: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../repositories/issue/GraphqlProjectItemRepository', () => ({ GraphqlProjectItemRepository: jest.fn().mockImplementation(() => ({ updateProjectField: jest.fn().mockResolvedValue('updated') })) }));
jest.mock('../../repositories/ProjectIssuesCacheRepository', () => ({ ProjectIssuesCacheRepository: jest.fn().mockImplementation(() => ({ patchIssueFields: jest.fn().mockResolvedValue(undefined), withoutLock: jest.fn().mockResolvedValue(null), read: jest.fn().mockResolvedValue(null) })) }));
jest.mock('../../repositories/LocalStorageRepository', () => ({ LocalStorageRepository: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../repositories/LocalStorageCacheRepository', () => ({ LocalStorageCacheRepository: jest.fn().mockImplementation(() => ({})) }));

describe('wakeInboundRecordedIssues status-change notification', () => {
  it('executes the command and reports the wake Status write', async () => {
    const requests: string[] = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => { requests.push(body); response.end(); });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('server address missing');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'status-change-inbound-'));
    const configFilePath = path.join(directory, 'config.yml');
    fs.writeFileSync(configFilePath, YAML.stringify({ manager: 'manager', inTmuxConsoleBaseUrl: `http://127.0.0.1:${address.port}`, consoleAccessToken: 'test-console-token', inboundMessageIngest: { projects: [{ projectCode: 'example', projectUrl: 'https://github.com/example/projects/1' }], operations: { stateDirectoryPath: directory } } }));
    process.env.GH_TOKEN = 'test-github-token';
    const { program } = await import('./index');
    try {
      await program.parseAsync(['node', 'test', 'wakeInboundRecordedIssues', '--configFilePath', configFilePath, '--projectCode', 'example']);
      expect(requests).toEqual(['{"urls":["https://github.com/example/repo/issues/1"]}']);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
