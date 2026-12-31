import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import { loadConfigFile, mergeConfigs, program } from './index';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';

const issueUrl = 'https://github.com/example/repo/issues/1';
const realFetch = global.fetch;
const project: Project = {
  id: 'project',
  url: 'https://github.com/example/projects/1',
  databaseId: 1,
  name: 'Example project',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const updateStatus = async (issueRepository: {
  updateStatus: IssueRepository['updateStatus'];
}) =>
  issueRepository.updateStatus(
    {
      ...project,
      status: {
        name: 'Status',
        fieldId: 'status-field',
        statuses: [
          { id: 'next', name: 'Next', color: 'GRAY', description: '' },
        ],
      },
    },
    { ...mock<Issue>(), itemId: 'item', url: issueUrl },
    'next',
  );

jest.mock('../../../domain/usecases/StartPreparationUseCase', () => ({
  StartPreparationUseCase: jest
    .fn()
    .mockImplementation(
      (
        _project: unknown,
        issueRepository: { updateStatus: IssueRepository['updateStatus'] },
      ) => ({
        run: jest.fn(async () => {
          await updateStatus(issueRepository);
          return { launchedWorkerCount: 0, rotationOrder: null };
        }),
      }),
    ),
}));
jest.mock(
  '../../../domain/usecases/NotifyFinishedIssuePreparationUseCase',
  () => ({
    NotifyFinishedIssuePreparationUseCase: jest
      .fn()
      .mockImplementation(
        (
          _project: unknown,
          issueRepository: { updateStatus: IssueRepository['updateStatus'] },
        ) => ({
          run: jest.fn(async () => {
            await Promise.all([
              updateStatus(issueRepository),
              updateStatus(issueRepository),
            ]);
          }),
        }),
      ),
  }),
);
jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({
    findProjectIdByUrl: jest.fn().mockResolvedValue('project'),
    getProject: jest.fn().mockResolvedValue(project),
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
jest.mock('../../repositories/LocalStorageRepository', () => ({
  LocalStorageRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/LocalStorageCacheRepository', () => ({
  LocalStorageCacheRepository: jest.fn().mockImplementation(() => ({
    getSingleFingerprint: jest.fn().mockResolvedValue(null),
    getSingle: jest.fn().mockResolvedValue(null),
    setSingle: jest.fn().mockResolvedValue(undefined),
    withLock: jest.fn(async (_key: string, callback: () => unknown) =>
      callback(),
    ),
    appendPendingPatch: jest.fn().mockResolvedValue(undefined),
    listPendingPatches: jest.fn().mockResolvedValue([]),
    removePendingPatches: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('../console/ensureConsoleRunning', () => ({
  ensureConsoleRunning: jest.fn().mockResolvedValue(null),
}));

const loopbackServer = async (respond: boolean) => {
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
      if (respond) response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server address missing');
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
};

const configFile = (directory: string, values: Record<string, unknown>) => {
  const file = path.join(directory, 'config.yml');
  fs.writeFileSync(file, YAML.stringify(values));
  return file;
};

describe('CLI status-change notification wiring', () => {
  beforeEach(() => {
    process.env.GH_TOKEN = 'test-github-token';
    global.fetch = jest.fn((input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: { organization: { projectV2: { readme: null } } },
          }),
          { status: 200 },
        ),
      );
    });
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('keeps inTmuxConsoleBaseUrl through file loading and config merging', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-config-'),
    );
    const file = configFile(directory, {
      inTmuxConsoleBaseUrl: 'http://127.0.0.1:12345',
    });
    try {
      expect(loadConfigFile(file).inTmuxConsoleBaseUrl).toBe(
        'http://127.0.0.1:12345',
      );
      expect(
        mergeConfigs(loadConfigFile(file), {}, {}).inTmuxConsoleBaseUrl,
      ).toBe('http://127.0.0.1:12345');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps inTmuxConsoleToken through file loading and config merging', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-token-config-'),
    );
    const file = configFile(directory, {
      inTmuxConsoleToken: 'test-console-token',
    });
    try {
      expect(loadConfigFile(file)).toMatchObject({
        inTmuxConsoleToken: 'test-console-token',
      });
      expect(mergeConfigs(loadConfigFile(file), {}, {})).toMatchObject({
        inTmuxConsoleToken: 'test-console-token',
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('runs startDaemon and reports its Status write', async () => {
    const server = await loopbackServer(true);
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-daemon-'),
    );
    const file = configFile(directory, {
      projectUrl: 'https://github.com/example/projects/1',
      manager: 'manager',
      defaultAgentName: 'agent',
      inTmuxConsoleBaseUrl: server.url,
      inTmuxConsoleToken: 'test-console-token',
    });
    try {
      jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        file,
      ]);
      expect(server.requests).toEqual([
        {
          body: JSON.stringify({ urls: [issueUrl] }),
          token: 'test-console-token',
        },
      ]);
    } finally {
      await server.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('runs notifyFinishedIssuePreparation and waits for two timed-out notifications', async () => {
    const server = await loopbackServer(false);
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-finished-'),
    );
    const file = configFile(directory, {
      projectUrl: 'https://github.com/example/projects/1',
      inTmuxConsoleBaseUrl: server.url,
      inTmuxConsoleToken: 'test-console-token',
    });
    try {
      jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        file,
        '--issueUrl',
        issueUrl,
      ]);
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('ends notifyFinishedIssuePreparation the same way with the console up and down', async () => {
    const server = await loopbackServer(true);
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-exit-'),
    );
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const run = async () => {
      exitSpy.mockClear();
      const file = configFile(directory, {
        projectUrl: 'https://github.com/example/projects/1',
        inTmuxConsoleBaseUrl: server.url,
        inTmuxConsoleToken: 'test-console-token',
      });
      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        file,
        '--issueUrl',
        issueUrl,
      ]);
      return { exitCalls: exitSpy.mock.calls, exitCode: process.exitCode };
    };
    try {
      const resultWithServerUp = structuredClone(await run());
      expect(server.requests).toHaveLength(2);
      expect(errorSpy).not.toHaveBeenCalled();
      await server.close();

      const resultWithServerDown = await run();

      expect(resultWithServerDown).toEqual(resultWithServerUp);
      expect(errorSpy).toHaveBeenCalledTimes(2);
    } finally {
      exitSpy.mockRestore();
      errorSpy.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not send when the console URL is absent', async () => {
    const server = await loopbackServer(true);
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-no-url-'),
    );
    const file = configFile(directory, {
      projectUrl: 'https://github.com/example/projects/1',
      manager: 'manager',
      defaultAgentName: 'agent',
      inTmuxConsoleToken: 'test-console-token',
    });
    try {
      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        file,
      ]);
      expect(server.requests).toHaveLength(0);
    } finally {
      await server.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
