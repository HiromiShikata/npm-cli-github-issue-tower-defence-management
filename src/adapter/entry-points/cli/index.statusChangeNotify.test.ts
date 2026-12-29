import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import YAML from 'yaml';
import { loadConfigFile, mergeConfigs } from './index';

type ConfigWithConsoleUrl = { inTmuxConsoleBaseUrl?: string };

const realFetch = global.fetch;
beforeEach(() => {
  global.fetch = jest.fn((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    return Promise.resolve(new Response(JSON.stringify({ data: { organization: { projectV2: { readme: null } } } }), { status: 200 }));
  });
});
afterAll(() => { global.fetch = realFetch; });

const statusWrite = async (
  issueRepository: { updateStatus: Function },
): Promise<void> => {
  await issueRepository.updateStatus(
    {
      id: 'project',
      status: { fieldId: 'status-field', statuses: [{ id: 'next', name: 'Next' }] },
    },
    { itemId: 'item', url: 'https://github.com/example/repo/issues/1' },
    'next',
  );
};

jest.mock('../../../domain/usecases/StartPreparationUseCase', () => ({
  StartPreparationUseCase: jest.fn().mockImplementation((_project, issueRepository) => ({
    run: jest.fn(async () => {
      await statusWrite(issueRepository);
      return { launchedWorkerCount: 0, rotationOrder: null };
    }),
  })),
}));
jest.mock('../../../domain/usecases/NotifyFinishedIssuePreparationUseCase', () => ({
  NotifyFinishedIssuePreparationUseCase: jest.fn().mockImplementation((_project, issueRepository) => ({
    run: jest.fn(() => statusWrite(issueRepository)),
  })),
}));
jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({
    findProjectIdByUrl: jest.fn().mockResolvedValue('project'),
    getProject: jest.fn().mockResolvedValue({ id: 'project', status: { fieldId: 'status-field', statuses: [] } }),
  })),
}));
jest.mock('../../repositories/issue/ApiV3IssueRepository', () => ({
  ApiV3IssueRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/RestIssueRepository', () => ({
  RestIssueRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/GraphqlProjectItemRepository', () => ({
  GraphqlProjectItemRepository: jest.fn().mockImplementation(() => ({
    updateProjectField: jest.fn().mockResolvedValue('updated'),
  })),
}));
jest.mock('../../repositories/ProjectIssuesCacheRepository', () => ({
  ProjectIssuesCacheRepository: jest.fn().mockImplementation(() => ({
    patchIssueFields: jest.fn().mockResolvedValue(undefined),
    withoutLock: jest.fn().mockResolvedValue(null),
    read: jest.fn().mockResolvedValue(null),
    withLock: jest.fn(async (_key: string, callback: (session: unknown) => unknown) => callback({})),
  })),
}));
jest.mock('../../repositories/LocalStorageRepository', () => ({
  LocalStorageRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/LocalStorageCacheRepository', () => ({
  LocalStorageCacheRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/FileSystemAgentDefinitionRepository', () => {
  const actual = jest.requireActual<typeof import('../../repositories/FileSystemAgentDefinitionRepository')>('../../repositories/FileSystemAgentDefinitionRepository');
  return { ...actual, FileSystemAgentDefinitionRepository: jest.fn().mockImplementation(() => ({})) };
});
jest.mock('../console/ensureConsoleRunning', () => ({ ensureConsoleRunning: jest.fn().mockResolvedValue(null) }));

const loopbackServer = async (): Promise<{
  url: string;
  requests: Array<{ body: string; token: string | undefined }>;
  close: () => Promise<void>;
}> => {
  const requests: Array<{ body: string; token: string | undefined }> = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const token = request.headers['x-pv-token'];
      requests.push({ body, token: typeof token === 'string' ? token : undefined });
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server address missing');
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
};

describe('CLI status-change notification configuration', () => {
  it('keeps inTmuxConsoleBaseUrl through file loading and config merging', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'status-change-'));
    const file = path.join(directory, 'config.yml');
    fs.writeFileSync(
      file,
      YAML.stringify({ inTmuxConsoleBaseUrl: 'http://127.0.0.1:12345' }),
    );

    try {
      const loaded = loadConfigFile(file);
      const merged = mergeConfigs(loaded, {}, {});
      expect((loaded as ConfigWithConsoleUrl).inTmuxConsoleBaseUrl).toBe('http://127.0.0.1:12345');
      expect((merged as ConfigWithConsoleUrl).inTmuxConsoleBaseUrl).toBe('http://127.0.0.1:12345');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('runs startDaemon and reports the Status write to the loopback console', async () => {
    const server = await loopbackServer();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'status-change-daemon-'));
    const file = path.join(directory, 'config.yml');
    fs.writeFileSync(file, YAML.stringify({
      projectUrl: 'https://github.com/example/projects/1',
      manager: 'manager',
      defaultAgentName: 'agent',
      inTmuxConsoleBaseUrl: server.url,
      consoleAccessToken: 'test-console-token',
    }));
    process.env.GH_TOKEN = 'test-github-token';
    const { program } = await import('./index');
    try {
      await program.parseAsync(['node', 'test', 'startDaemon', '--configFilePath', file]);
      expect(server.requests).toEqual([{ body: '{"urls":["https://github.com/example/repo/issues/1"]}', token: 'test-console-token' }]);
    } finally {
      await server.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('runs notifyFinishedIssuePreparation and reports its Status write', async () => {
    const server = await loopbackServer();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'status-change-finished-'));
    const file = path.join(directory, 'config.yml');
    fs.writeFileSync(file, YAML.stringify({
      projectUrl: 'https://github.com/example/projects/1',
      projectName: 'example',
      inTmuxConsoleBaseUrl: server.url,
      consoleAccessToken: 'test-console-token',
    }));
    process.env.GH_TOKEN = 'test-github-token';
    const { program } = await import('./index');
    try {
      await program.parseAsync(['node', 'test', 'notifyFinishedIssuePreparation', '--configFilePath', file, '--issueUrl', 'https://github.com/example/repo/issues/1']);
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
