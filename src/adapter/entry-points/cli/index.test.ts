import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { format, inspect } from 'util';
import YAML from 'yaml';

jest.mock('fs', () => {
  const actualFs: typeof fs = jest.requireActual('fs');
  return {
    ...actualFs,
    readFileSync: jest.fn(actualFs.readFileSync),
    existsSync: jest.fn(actualFs.existsSync),
  };
});
import {
  program,
  loadConfigFile,
  parseProjectReadmeConfig,
  mergeConfigs,
  fetchProjectReadme,
  runCliProgram,
  reportFatalErrorAndExit,
  extractOwnerRepoFromGithubUrl,
  parseDashboardProjectNames,
} from './index';
import { StartPreparationUseCase } from '../../../domain/usecases/StartPreparationUseCase';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { mock } from 'jest-mock-extended';
import { NotifyFinishedIssuePreparationUseCase } from '../../../domain/usecases/NotifyFinishedIssuePreparationUseCase';
import { RevertOrphanedPreparationUseCase } from '../../../domain/usecases/RevertOrphanedPreparationUseCase';
import { RevertOrphanedWaitConditionUseCase } from '../../../domain/usecases/RevertOrphanedWaitConditionUseCase';
import { CheckIssueReviewReadinessUseCase } from '../../../domain/usecases/CheckIssueReviewReadinessUseCase';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { ownerCallFileRelativePath } from '../../../domain/usecases/intmux/OwnerCallFile';
import { toTmuxSessionName } from '../../../domain/usecases/intmux/InTmuxByHumanSessionReconcileUseCase';
import {
  PullRequestProjectItemRemoveUseCase,
  PullRequestProjectItemBackupRecord,
} from '../../../domain/usecases/PullRequestProjectItemRemoveUseCase';
import { ScheduledEventHandlerInputValidationError } from '../handlers/HandleScheduledEventUseCaseHandler';
import { FileSystemAgentDefinitionRepository } from '../../repositories/FileSystemAgentDefinitionRepository';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';

jest.mock('../../../domain/usecases/StartPreparationUseCase');
jest.mock('../../../domain/usecases/NotifyFinishedIssuePreparationUseCase');
jest.mock('../../../domain/usecases/CheckIssueReviewReadinessUseCase');
jest.mock('../../../domain/usecases/RevertOrphanedPreparationUseCase');
jest.mock('../../../domain/usecases/RevertOrphanedWaitConditionUseCase');
jest.mock('../handlers/FileSystemConsoleTabsRepository');
jest.mock('../../../domain/usecases/PullRequestProjectItemRemoveUseCase');
jest.mock('../../repositories/FileSystemAgentDefinitionRepository', () => ({
  ...jest.requireActual<
    typeof import('../../repositories/FileSystemAgentDefinitionRepository')
  >('../../repositories/FileSystemAgentDefinitionRepository'),
  FileSystemAgentDefinitionRepository: jest.fn(),
}));
const mockLocalStorageRepositoryWrite = jest.fn<void, [string, string]>();
jest.mock('../../repositories/LocalStorageRepository', () => ({
  LocalStorageRepository: jest.fn().mockImplementation(() => ({
    write: mockLocalStorageRepositoryWrite,
  })),
}));
jest.mock('../../repositories/LocalStorageCacheRepository', () => ({
  LocalStorageCacheRepository: jest.fn().mockImplementation(() => ({
    getSingleFingerprint: jest.fn().mockResolvedValue(null),
    getSingle: jest.fn().mockResolvedValue(undefined),
    setSingle: jest.fn().mockResolvedValue(undefined),
    withLock: jest.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
    appendPendingPatch: jest.fn().mockResolvedValue(undefined),
    listPendingPatches: jest.fn().mockResolvedValue([]),
    removePendingPatches: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('../../repositories/GraphqlProjectRepository', () => ({
  GraphqlProjectRepository: jest.fn().mockImplementation(() => ({
    findProjectIdByUrl: jest.fn().mockResolvedValue('PVT_kwHOtest456'),
    getProject: jest.fn().mockResolvedValue({
      id: 'PVT_kwHOtest456',
      url: 'https://github.com/orgs/test/projects/1',
      databaseId: 1,
      name: 'test-project',
      status: { name: 'Status', fieldId: 'statusField', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
    }),
  })),
}));
jest.mock('../../repositories/issue/ApiV3IssueRepository', () => ({
  ApiV3IssueRepository: jest.fn().mockImplementation(() => ({})),
}));
const mockCreateNewIssue = jest.fn().mockResolvedValue(1);
jest.mock('../../repositories/issue/RestIssueRepository', () => ({
  RestIssueRepository: jest.fn().mockImplementation(() => ({
    createNewIssue: mockCreateNewIssue,
  })),
}));
jest.mock('../../repositories/issue/GraphqlProjectItemRepository', () => ({
  GraphqlProjectItemRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/issue/ApiV3CheerioRestIssueRepository', () => ({
  ApiV3CheerioRestIssueRepository: jest.fn().mockImplementation(() => ({
    getCachedProject: jest.fn().mockResolvedValue(null),
  })),
}));
const mockRunCommand = jest.fn<
  Promise<{ stdout: string; stderr: string; exitCode: number }>,
  [string, string[]]
>();
const mockSpawnInteractive = jest.fn<void, [string, string[]]>();
jest.mock('../../repositories/NodeLocalCommandRunner', () => ({
  NodeLocalCommandRunner: jest.fn().mockImplementation(() => ({
    runCommand: mockRunCommand,
    spawnInteractive: mockSpawnInteractive,
  })),
}));
jest.mock('../../repositories/OauthAPIClaudeRepository', () => ({
  OauthAPIClaudeRepository: jest.fn().mockImplementation(() => ({
    getUsage: jest.fn(),
    isClaudeAvailable: jest.fn(),
  })),
}));
jest.mock('../../repositories/GitHubIssueCommentRepository', () => ({
  GitHubIssueCommentRepository: jest.fn().mockImplementation(() => ({
    getCommentsFromIssue: jest.fn().mockResolvedValue([]),
  })),
}));
jest.mock('../../repositories/FetchWebhookRepository', () => ({
  FetchWebhookRepository: jest.fn().mockImplementation(() => ({
    sendGetRequest: jest.fn(),
  })),
}));
const mockScheduleHandle = jest.fn().mockResolvedValue(null);
jest.mock('../handlers/HandleScheduledEventUseCaseHandler', () => {
  const actual = jest.requireActual<
    typeof import('../handlers/HandleScheduledEventUseCaseHandler')
  >('../handlers/HandleScheduledEventUseCaseHandler');
  return {
    ...actual,
    HandleScheduledEventUseCaseHandler: jest.fn().mockImplementation(() => ({
      handle: mockScheduleHandle,
    })),
  };
});
const mockLiveSessionOauthTokenSelectHandlerHandle = jest.fn().mockReturnValue({
  selectedToken: null,
  selectedName: null,
  diagnostics: [],
});
jest.mock('../handlers/LiveSessionOauthTokenSelectHandler', () => ({
  LiveSessionOauthTokenSelectHandler: jest.fn().mockImplementation(() => ({
    handle: mockLiveSessionOauthTokenSelectHandlerHandle,
  })),
}));
jest.mock('../console/ensureConsoleRunning', () => ({
  ensureConsoleRunning: jest.fn().mockResolvedValue(null),
}));
import * as ensureConsoleRunningModule from '../console/ensureConsoleRunning';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';

import type { StartWebServerOptions } from '../console/webServer';
import type { registerConsoleStopSignalHandlers } from '../console/consoleStopSignalHandlers';
import { LETS_ENCRYPT_PRODUCTION_DIRECTORY_URL } from '../console/dockerLegoCertificate';

const mockStartWebServer = jest
  .fn<Promise<unknown>, [StartWebServerOptions]>()
  .mockResolvedValue({
    close: jest.fn(),
    address: jest.fn().mockReturnValue({ port: 9980 }),
  });
const mockDrainWebServer = jest
  .fn<Promise<void>, [unknown, { timeoutMs: number }]>()
  .mockResolvedValue(undefined);
const mockRegisterConsoleStopSignalHandlers = jest.fn<
  void,
  [Parameters<typeof registerConsoleStopSignalHandlers>[0]]
>();
jest.mock('../console/webServer', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '../console/webServer',
  );
  return {
    ...actual,
    drainWebServer: (...args: Parameters<typeof mockDrainWebServer>) =>
      mockDrainWebServer(...args),
    startWebServer: (options: StartWebServerOptions): Promise<unknown> =>
      mockStartWebServer(options),
  };
});
jest.mock(
  '../console/consoleStopSignalHandlers',
  () => ({
    CONSOLE_STOP_DRAIN_TIMEOUT_MS: 60000,
    registerConsoleStopSignalHandlers: (
      ...args: Parameters<typeof mockRegisterConsoleStopSignalHandlers>
    ) => mockRegisterConsoleStopSignalHandlers(...args),
  }),
  { virtual: true },
);
jest.mock('../console/readOnlyTokenRotator', () => {
  const actual = jest.requireActual<
    typeof import('../console/readOnlyTokenRotator')
  >('../console/readOnlyTokenRotator');
  return {
    ...actual,
    buildReadIssueRepositoryResolver: jest.fn(
      actual.buildReadIssueRepositoryResolver,
    ),
  };
});
jest.mock('./githubAppTokenMinter', () => {
  const actual = jest.requireActual<typeof import('./githubAppTokenMinter')>(
    './githubAppTokenMinter',
  );
  return {
    ...actual,
    mintReadOnlyTokensFromKeyPaths: jest.fn(
      actual.mintReadOnlyTokensFromKeyPaths,
    ),
  };
});
import { buildReadIssueRepositoryResolver } from '../console/readOnlyTokenRotator';
import { mintReadOnlyTokensFromKeyPaths } from './githubAppTokenMinter';

const anyEpochMilliseconds: unknown = expect.any(Number);

describe('CLI', () => {
  const originalEnv = process.env;
  const tmpDir = path.join(__dirname, '../../../../tmp/test-cli');
  const configFilePath = path.join(tmpDir, 'config.yml');
  const cacheHomeDir = path.join(tmpDir, 'cache-home');

  const defaultConfig = {
    projectUrl: 'https://github.com/orgs/test/projects/1',
    defaultAgentName: 'agent1',
    projectName: 'test-project',
    manager: 'test-manager',
  };

  const writeConfig = (config: Record<string, unknown>): void => {
    fs.writeFileSync(configFilePath, YAML.stringify(config));
  };

  const mockFetchReturningReadme = (readme: string | null): void => {
    const responseBody = { data: { organization: { projectV2: { readme } } } };
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(responseBody), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };

  beforeAll(() => {
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    process.setMaxListeners(1000);
  });

  afterAll(() => {
    if (fs.existsSync(configFilePath)) {
      fs.unlinkSync(configFilePath);
    }
    if (fs.existsSync(cacheHomeDir)) {
      fs.rmSync(cacheHomeDir, { recursive: true, force: true });
    }
    if (fs.existsSync(tmpDir)) {
      fs.rmdirSync(tmpDir);
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchReturningReadme(null);
    mockRunCommand.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
    process.env = {
      ...originalEnv,
      GH_TOKEN: 'test-token',
      XDG_CACHE_HOME: cacheHomeDir,
    };
    delete process.env.TDPM_ERROR_REPORT_REPOSITORY;
    delete process.env.TDPM_FLEET_CONFIG;
    writeConfig(defaultConfig);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should export program', () => {
    expect(program).toBeDefined();
  });

  describe('schedule --inTmuxProjectOrder', () => {
    it('should pass the parsed, trimmed project order to the handler', async () => {
      await program.parseAsync([
        'node',
        'test',
        'schedule',
        '-t',
        'schedule',
        '-c',
        configFilePath,
        '--inTmuxProjectOrder',
        'alpha, beta ,gamma',
      ]);

      expect(mockScheduleHandle).toHaveBeenCalledWith(
        configFilePath,
        undefined,
        ['alpha', 'beta', 'gamma'],
      );
    });

    it('should pass null when --inTmuxProjectOrder is omitted', async () => {
      await program.parseAsync([
        'node',
        'test',
        'schedule',
        '-t',
        'schedule',
        '-c',
        configFilePath,
      ]);

      expect(mockScheduleHandle).toHaveBeenCalledWith(
        configFilePath,
        undefined,
        null,
      );
    });

    it('sets TDPM_ERROR_REPORT_REPOSITORY from fleet config when schedule trigger runs', async () => {
      const fleetConfigPath = path.join(tmpDir, 'fleet-schedule.config.yaml');
      fs.writeFileSync(
        fleetConfigPath,
        'errorReportingRepository: fleet-owner/fleet-repo\n',
      );
      const originalFleetConfig = process.env.TDPM_FLEET_CONFIG;
      const originalErrRepo = process.env.TDPM_ERROR_REPORT_REPOSITORY;
      process.env.TDPM_FLEET_CONFIG = fleetConfigPath;
      writeConfig({
        ...defaultConfig,
        errorReportingRepository: 'project/repo',
      });

      await program.parseAsync([
        'node',
        'test',
        'schedule',
        '-t',
        'schedule',
        '-c',
        configFilePath,
      ]);

      expect(process.env.TDPM_ERROR_REPORT_REPOSITORY).toBe(
        'fleet-owner/fleet-repo',
      );
      process.env.TDPM_FLEET_CONFIG = originalFleetConfig;
      process.env.TDPM_ERROR_REPORT_REPOSITORY = originalErrRepo ?? '';
      fs.unlinkSync(fleetConfigPath);
    });

    it('preserves shell-set TDPM_ERROR_REPORT_REPOSITORY when no config provides errorReportingRepository in schedule', async () => {
      const originalErrRepo = process.env.TDPM_ERROR_REPORT_REPOSITORY;
      process.env.TDPM_ERROR_REPORT_REPOSITORY = 'shell-set-value';
      process.env.TDPM_FLEET_CONFIG = '';
      writeConfig(defaultConfig);

      await program.parseAsync([
        'node',
        'test',
        'schedule',
        '-t',
        'schedule',
        '-c',
        configFilePath,
      ]);

      expect(process.env.TDPM_ERROR_REPORT_REPOSITORY).toBe('shell-set-value');
      process.env.TDPM_ERROR_REPORT_REPOSITORY = originalErrRepo ?? '';
    });
  });

  describe('schedule fleet config validation', () => {
    it('exits with code 1 and reports the duplicate key error when the fleet map has two identical literal keys (AC-39)', async () => {
      const fleetConfigFilePath = path.join(
        tmpDir,
        'fleet-duplicate-map-key.config.yaml',
      );
      fs.writeFileSync(
        fleetConfigFilePath,
        [
          'startPreparation:',
          '  llmModelNameByAgentName:',
          '    triager: a',
          '    triager: a',
        ].join('\n'),
      );
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();
      const originalFleetConfig = process.env.TDPM_FLEET_CONFIG;
      process.env.TDPM_FLEET_CONFIG = fleetConfigFilePath;

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).toHaveBeenCalledWith(1);
        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map(String)
          .join('');
        expect(errorOutput).toContain('Map keys must be unique');
        expect(mockScheduleHandle).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        process.env.TDPM_FLEET_CONFIG = originalFleetConfig;
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });

    it('reports an error and exits without calling handleFatalError when errorReportingRepository in fleet config is invalid', async () => {
      const fleetConfigFilePath = path.join(
        tmpDir,
        'fleet-schedule-invalid.config.yaml',
      );
      fs.writeFileSync(
        fleetConfigFilePath,
        YAML.stringify({ errorReportingRepository: 123 }),
      );
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();
      const originalFleetConfig = process.env.TDPM_FLEET_CONFIG;
      process.env.TDPM_FLEET_CONFIG = fleetConfigFilePath;

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).toHaveBeenCalledWith(1);
        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map(String)
          .join('');
        expect(errorOutput).toContain('errorReportingRepository');
        expect(mockScheduleHandle).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        process.env.TDPM_FLEET_CONFIG = originalFleetConfig;
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });

    it('proceeds normally when errorReportingRepository in fleet config is valid', async () => {
      const fleetConfigFilePath = path.join(
        tmpDir,
        'fleet-schedule-valid.config.yaml',
      );
      fs.writeFileSync(
        fleetConfigFilePath,
        YAML.stringify({ errorReportingRepository: 'fleet-owner/fleet-repo' }),
      );
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();
      const originalFleetConfig = process.env.TDPM_FLEET_CONFIG;
      process.env.TDPM_FLEET_CONFIG = fleetConfigFilePath;

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).not.toHaveBeenCalled();
        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(mockScheduleHandle).toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        process.env.TDPM_FLEET_CONFIG = originalFleetConfig;
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });
  });

  describe('schedule issue trigger', () => {
    it('exits with code 1 and runs nothing because the issue trigger is not implemented', async () => {
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        await runCliProgram(
          [
            'node',
            'test',
            'schedule',
            '-t',
            'issue',
            '-c',
            configFilePath,
            '-i',
            'https://github.com/user/repo/issues/1',
          ],
          jest.fn(),
        );

        expect(processExitSpy).toHaveBeenCalledWith(1);
        expect(
          consoleErrorSpy.mock.calls.flat().map(String).join(''),
        ).toContain('not implemented');
        expect(mockScheduleHandle).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });

    it('exits with code 1 for an upper-case issue trigger too', async () => {
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        await runCliProgram(
          [
            'node',
            'test',
            'schedule',
            '-t',
            'ISSUE',
            '-c',
            configFilePath,
            '-i',
            'https://github.com/user/repo/issues/1',
          ],
          jest.fn(),
        );

        expect(processExitSpy).toHaveBeenCalledWith(1);
        expect(
          consoleErrorSpy.mock.calls.flat().map(String).join(''),
        ).toContain('not implemented');
        expect(mockScheduleHandle).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });
  });

  describe('schedule handler error guard', () => {
    it('sanitizes a ky-shaped HTTPError logged by the CLI runner', async () => {
      const token = 'ghs_' + 'TESTSYNTHETIC0123456789abcdef';
      const request = new Request('https://api.github.com/graphql', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
        },
      });
      const httpError = Object.assign(
        new Error(
          'Request failed with status code 401: POST https://api.github.com/graphql',
        ),
        {
          name: 'HTTPError',
          request,
          response: new Response(null, {
            status: 401,
            statusText: 'Unauthorized',
          }),
          options: {
            method: 'POST',
            headers: request.headers,
          },
        },
      );
      mockScheduleHandle.mockRejectedValueOnce(httpError);
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          (error) => console.error(error),
        );

        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map((argument) => inspect(argument, { depth: null }))
          .join('');
        expect(errorOutput).not.toContain(token);
        expect(errorOutput).not.toContain('authorization');
        expect(errorOutput).toContain(
          'Request failed with status code 401: POST',
        );
        expect(errorOutput).toContain('https://api.github.com/graphql');
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });

    it('writes the error to stderr and exits 1 without calling the global fatal error handler when handler.handle rejects with a validation-style error', async () => {
      const validationErrorMessage =
        'Invalid input: required credential fields are missing. Got: {}';
      mockScheduleHandle.mockRejectedValueOnce(
        new ScheduledEventHandlerInputValidationError(validationErrorMessage),
      );
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map(String)
          .join('');
        expect(errorOutput).toContain(validationErrorMessage);
        expect(processExitSpy).toHaveBeenCalledWith(1);
        expect(handleFatalError).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });

    it('redacts a secret-shaped substring from the validation error message before writing it to stderr', async () => {
      const secret = 'ghp_' + 'cliIndexRealisticToken443322DD';
      mockScheduleHandle.mockRejectedValueOnce(
        new ScheduledEventHandlerInputValidationError(
          `Invalid input: required credential fields are missing or invalid: credentials.manager.slack.userToken (example secret that must not leak: ${secret})`,
        ),
      );
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map(String)
          .join('');
        expect(errorOutput).not.toContain(secret);
        expect(errorOutput).toContain('credentials.manager.slack.userToken');
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });

    it('proceeds normally and calls handler.handle when it resolves (non-regression)', async () => {
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        expect(mockScheduleHandle).toHaveBeenCalled();
        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });

    it('propagates an error from handler.handle that is not the validation error to the global fatal error handler', async () => {
      const unrelatedError = new Error('unrelated failure');
      mockScheduleHandle.mockRejectedValueOnce(unrelatedError);
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        expect(handleFatalError).toHaveBeenCalledWith(unrelatedError);
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });

    it('propagates a plain Error whose message happens to match the validation message text, because it is not an instance of the validation error class', async () => {
      const validationErrorMessage =
        'Invalid input: required credential fields are missing. Got: {}';
      const lookalikeError = new Error(validationErrorMessage);
      mockScheduleHandle.mockRejectedValueOnce(lookalikeError);
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          ['node', 'test', 'schedule', '-t', 'schedule', '-c', configFilePath],
          handleFatalError,
        );

        expect(handleFatalError).toHaveBeenCalledWith(lookalikeError);
        expect(processExitSpy).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });
  });

  describe('standard stream errors', () => {
    const epipe = (): Error =>
      Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });

    it('exits 1 without creating an error report when the stdout reader has gone', async () => {
      process.env = {
        ...originalEnv,
        GH_TOKEN: 'test-token',
        TDPM_ERROR_REPORT_REPOSITORY: 'test-owner/test-repo',
      };
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const exitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const fetchSpy = jest.spyOn(global, 'fetch');
      await runCliProgram(
        [
          'node',
          'cli',
          'recordLiveSessionOauthTokenDispatchEnd',
          '--sessionName',
          'stdout-epipe-test',
          '--cacheDir',
          tmpDir,
        ],
        reportFatalErrorAndExit,
      );

      expect(() => process.stdout.emit('error', epipe())).not.toThrow();

      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('loadConfigFile', () => {
    it('should load config from YAML file', () => {
      const config = {
        projectUrl: 'https://github.com/orgs/test/projects/1',
        defaultAgentName: 'agent1',
        defaultLlmModelName: 'claude-opus-4-5',
        defaultLlmAgentName: 'aw',
        maximumPreparingIssuesCount: 10,
        utilizationPercentageThreshold: 80,
        allowedIssueAuthors: 'user1,user2',
        thresholdForAutoReject: 5,
        workflowBlockerResolvedWebhookUrl: 'https://example.com/webhook',
        projectName: 'test-project',
        codexHomeCandidates: ['.codex-dev1', '.codex-main'],
      };
      writeConfig(config);

      const result = loadConfigFile(configFilePath);

      expect(result).toEqual(config);
    });

    it('should load codexHomeCandidates string array from config file', () => {
      const config = {
        ...defaultConfig,
        codexHomeCandidates: ['.codex-dev1', '.codex-dev2', '.codex-main'],
      };
      writeConfig(config);

      const result = loadConfigFile(configFilePath);

      expect(result.codexHomeCandidates).toEqual([
        '.codex-dev1',
        '.codex-dev2',
        '.codex-main',
      ]);
    });

    it('should return undefined codexHomeCandidates when not in config', () => {
      writeConfig(defaultConfig);

      const result = loadConfigFile(configFilePath);

      expect(result.codexHomeCandidates).toBeUndefined();
    });

    it('should return undefined codexHomeCandidates when array contains non-string items', () => {
      const config = {
        ...defaultConfig,
        codexHomeCandidates: ['.codex-dev1', 123],
      };
      writeConfig(config);

      const result = loadConfigFile(configFilePath);

      expect(result.codexHomeCandidates).toBeUndefined();
    });

    it('should return empty config for empty YAML', () => {
      fs.writeFileSync(configFilePath, '');

      const result = loadConfigFile(configFilePath);

      expect(result).toEqual({});
    });

    it('should ignore non-string values for string fields', () => {
      const config = {
        projectUrl: 123,
        defaultAgentName: true,
      };
      writeConfig(config);

      const result = loadConfigFile(configFilePath);

      expect(result.projectUrl).toBeUndefined();
      expect(result.defaultAgentName).toBeUndefined();
    });

    it('should ignore non-number values for number fields', () => {
      const config = {
        maximumPreparingIssuesCount: 'abc',
        utilizationPercentageThreshold: 'ghi',
        thresholdForAutoReject: 'jkl',
      };
      writeConfig(config);

      const result = loadConfigFile(configFilePath);

      expect(result.maximumPreparingIssuesCount).toBeUndefined();
      expect(result.utilizationPercentageThreshold).toBeUndefined();
      expect(result.thresholdForAutoReject).toBeUndefined();
    });

    it('should return empty config for array YAML', () => {
      fs.writeFileSync(configFilePath, '- item1\n- item2\n');

      const result = loadConfigFile(configFilePath);

      expect(result).toEqual({});
    });

    it('should exit with error when config file does not exist', () => {
      const nonExistentPath = path.join(tmpDir, 'nonexistent-config.yml');
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      expect(() => loadConfigFile(nonExistentPath)).toThrow(
        'process.exit called',
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          `Failed to load configuration file "${nonExistentPath}"`,
        ),
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });
  });

  describe('parseProjectReadmeConfig', () => {
    it('should parse YAML from details/summary config section', () => {
      const readme = `# Project
Some description
<details>
<summary>config</summary>
defaultAgentName: 'readme-agent'
defaultLlmModelName: 'claude-opus-4-5'
</details>`;

      const result = parseProjectReadmeConfig(readme);

      expect(Object.keys(result)).not.toContain('defaultAgentName');
      expect(Object.keys(result)).not.toContain('defaultLlmModelName');
    });

    it('should return empty config when no details/summary section exists', () => {
      const readme = '# Project\nSome description without config section';

      const result = parseProjectReadmeConfig(readme);

      expect(result).toEqual({});
    });

    it('should return empty config when details section has empty content', () => {
      const readme = '<details>\n<summary>config</summary>\n</details>';

      const result = parseProjectReadmeConfig(readme);

      expect(result).toEqual({});
    });

    it('should return empty config when YAML content is not a record', () => {
      const readme =
        '<details>\n<summary>config</summary>\n- item1\n- item2\n</details>';

      const result = parseProjectReadmeConfig(readme);

      expect(result).toEqual({});
    });

    it('should throw on invalid YAML instead of ignoring the config section', () => {
      const readme =
        '<details>\n<summary>config</summary>\ninvalid: [unclosed\n</details>';

      expect(() => parseProjectReadmeConfig(readme)).toThrow(
        'Failed to parse YAML from project README config section',
      );
    });

    it('should parse number fields from README config', () => {
      const readme = `<details>
<summary>config</summary>
maximumPreparingIssuesCount: 15
utilizationPercentageThreshold: 80
thresholdForAutoReject: 5
</details>`;

      const result = parseProjectReadmeConfig(readme);

      expect(result.maximumPreparingIssuesCount).toBe(15);
      expect(result.utilizationPercentageThreshold).toBe(80);
      expect(result.thresholdForAutoReject).toBe(5);
    });

    it('should be case-insensitive for the summary tag', () => {
      const readme = `<details>
<SUMMARY>config</SUMMARY>
maximumPreparingIssuesCount: 4
</details>`;

      const result = parseProjectReadmeConfig(readme);

      expect(result.maximumPreparingIssuesCount).toBe(4);
    });

    it('should not return codexHomeCandidates from README config and should warn that it is unknown', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const readme = `<details>
<summary>config</summary>
codexHomeCandidates:
  - .codex-dev1
  - .codex-dev2
  - .codex-main
</details>`;

      const result = parseProjectReadmeConfig(readme, 'https://example.com/p');

      expect(result).not.toHaveProperty('codexHomeCandidates');
      expect(warnSpy).toHaveBeenCalledWith(
        'Unknown key "codexHomeCandidates" in project README config section (project URL: https://example.com/p)',
      );
      warnSpy.mockRestore();
    });

    it('should parse changeTargetPathAliases map from README config', () => {
      const readme = `<details>
<summary>config</summary>
changeTargetPathAliases:
  adapters: src/domain/usecases/adapter-interfaces
  domain: src/domain
</details>`;

      const result = parseProjectReadmeConfig(readme);

      expect(result.changeTargetPathAliases).toEqual({
        adapters: 'src/domain/usecases/adapter-interfaces',
        domain: 'src/domain',
      });
    });

    it('should not warn when only known top-level keys are present', () => {
      const readme = `<details>
<summary>config</summary>
maximumPreparingIssuesCount: 5
</details>`;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

      const result = parseProjectReadmeConfig(
        readme,
        'https://github.com/orgs/example/projects/1',
      );

      expect(result.maximumPreparingIssuesCount).toBe(5);
      expect(consoleWarnSpy).not.toHaveBeenCalled();

      consoleWarnSpy.mockRestore();
    });

    it('should warn for each unknown top-level key with project URL', () => {
      const readme = `<details>
<summary>config</summary>
unknownOne: 'value-one'
unknownTwo: 42
</details>`;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

      parseProjectReadmeConfig(
        readme,
        'https://github.com/orgs/example/projects/1',
      );

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'Unknown key "unknownOne" in project README config section (project URL: https://github.com/orgs/example/projects/1)',
      );
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'Unknown key "unknownTwo" in project README config section (project URL: https://github.com/orgs/example/projects/1)',
      );
      expect(consoleWarnSpy).toHaveBeenCalledTimes(2);

      consoleWarnSpy.mockRestore();
    });

    it('should warn only for unknown keys in a mixed config', () => {
      const readme = `<details>
<summary>config</summary>
maximumPreparingIssuesCount: 5
unexpectedKey: 'oops'
</details>`;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

      const result = parseProjectReadmeConfig(
        readme,
        'https://github.com/orgs/example/projects/2',
      );

      expect(result.maximumPreparingIssuesCount).toBe(5);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'Unknown key "unexpectedKey" in project README config section (project URL: https://github.com/orgs/example/projects/2)',
      );

      consoleWarnSpy.mockRestore();
    });

    it('should warn for a typo of a known key (maximumPreparingIssueCount missing trailing s)', () => {
      const readme = `<details>
<summary>config</summary>
maximumPreparingIssueCount: 9
</details>`;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

      const result = parseProjectReadmeConfig(
        readme,
        'https://github.com/orgs/example/projects/3',
      );

      expect(result.maximumPreparingIssuesCount).toBeUndefined();
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'Unknown key "maximumPreparingIssueCount" in project README config section (project URL: https://github.com/orgs/example/projects/3)',
      );

      consoleWarnSpy.mockRestore();
    });

    it('should warn without project URL suffix when projectUrl is not provided', () => {
      const readme = `<details>
<summary>config</summary>
mysteryKey: 'value'
</details>`;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

      parseProjectReadmeConfig(readme);

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'Unknown key "mysteryKey" in project README config section',
      );

      consoleWarnSpy.mockRestore();
    });

    it('should treat the removed model setting as an unknown key', () => {
      const removedSettingName = ['fallback', 'LlmModelName'].join('');
      const readme = `<details>
<summary>config</summary>
${removedSettingName}: 'claude-sonnet-4-6'
</details>`;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();

      const result = parseProjectReadmeConfig(
        readme,
        'https://github.com/orgs/example/projects/4',
      );

      expect(result).not.toHaveProperty(removedSettingName);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        `Unknown key "${removedSettingName}" in project README config section (project URL: https://github.com/orgs/example/projects/4)`,
      );
      consoleWarnSpy.mockRestore();
    });
  });

  describe('mergeConfigs', () => {
    it('should use configFile values when no overrides', () => {
      const configFile = {
        projectUrl: 'https://github.com/config/project',
        defaultAgentName: 'config-agent',
      };

      const result = mergeConfigs(configFile, {}, {});

      expect(result.projectUrl).toBe('https://github.com/config/project');
      expect(result.defaultAgentName).toBe('config-agent');
    });

    it('should use CLI overrides over configFile', () => {
      const configFile = {
        projectUrl: 'https://github.com/config/project',
        defaultAgentName: 'config-agent',
      };
      const cliOverrides = {
        defaultAgentName: 'cli-agent',
      };

      const result = mergeConfigs(configFile, cliOverrides, {});

      expect(result.projectUrl).toBe('https://github.com/config/project');
      expect(result.defaultAgentName).toBe('cli-agent');
    });

    it('should ignore README defaultAgentName and use CLI overrides over configFile', () => {
      const configFile = {
        projectUrl: 'https://github.com/config/project',
        defaultAgentName: 'config-agent',
      };
      const cliOverrides = {
        defaultAgentName: 'cli-agent',
      };
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const readmeOverrides = parseProjectReadmeConfig(
        `<details>\n<summary>config</summary>\ndefaultAgentName: readme-agent\n</details>`,
      );
      consoleWarnSpy.mockRestore();

      const result = mergeConfigs(configFile, cliOverrides, readmeOverrides);

      expect(result.projectUrl).toBe('https://github.com/config/project');
      expect(result.defaultAgentName).toBe('cli-agent');
    });

    it('should preserve projectName from configFile', () => {
      const configFile = {
        projectName: 'my-project',
        projectUrl: 'https://github.com/config/project',
      };

      const result = mergeConfigs(configFile, {}, {});

      expect(result.projectName).toBe('my-project');
    });
  });

  describe('fetchProjectReadme', () => {
    it('should fetch README from GitHub GraphQL API', async () => {
      const responseBody = {
        data: {
          organization: {
            projectV2: { readme: '# Project README' },
          },
        },
      };
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(responseBody), { status: 200 }),
        );

      const result = await fetchProjectReadme(
        'https://github.com/orgs/test-org/projects/1',
        'test-token',
      );

      expect(result).toBe('# Project README');
    });

    it('should try user if organization readme is null', async () => {
      const responseBody = {
        data: {
          organization: { projectV2: { readme: null } },
          user: { projectV2: { readme: '# User Project README' } },
        },
      };
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(responseBody), { status: 200 }),
        );

      const result = await fetchProjectReadme(
        'https://github.com/users/test-user/projects/1',
        'test-token',
      );

      expect(result).toBe('# User Project README');
    });

    it('should fetch README for user-owned project when organization is null in response', async () => {
      const responseBody = {
        data: {
          organization: null,
          user: { projectV2: { readme: '# User Owned Project README' } },
        },
        errors: [
          {
            type: 'NOT_FOUND',
            message:
              "Could not resolve to an Organization with the login of 'test-user'.",
          },
        ],
      };
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(responseBody), { status: 200 }),
        );

      const result = await fetchProjectReadme(
        'https://github.com/users/test-user/projects/1',
        'test-token',
      );

      expect(result).toBe('# User Owned Project README');
    });

    it('should throw when the request itself fails', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Network error'));

      await expect(
        fetchProjectReadme(
          'https://github.com/orgs/test/projects/1',
          'test-token',
        ),
      ).rejects.toThrow('Network error');
    });

    it('should throw a description of the failure for every response that does not carry the project README', async () => {
      const jsonResponse = (body: unknown): Response =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      const failureCases: {
        name: string;
        response: Response;
        expectedMessage: string;
      }[] = [
        {
          name: 'non-ok HTTP status',
          response: new Response('', { status: 502 }),
          expectedMessage: 'GraphQL request failed: HTTP 502',
        },
        {
          name: 'rate limit error without data',
          response: jsonResponse({
            errors: [
              { type: 'RATE_LIMIT', message: 'API rate limit exceeded' },
            ],
          }),
          expectedMessage: 'API rate limit exceeded',
        },
        {
          name: 'body without data',
          response: jsonResponse({}),
          expectedMessage: 'has no data',
        },
        {
          name: 'neither organization nor user resolved',
          response: jsonResponse({
            data: { organization: null, user: null },
            errors: [
              {
                type: 'NOT_FOUND',
                message:
                  "Could not resolve to an Organization with the login of 'test-user'.",
              },
            ],
          }),
          expectedMessage:
            "Could not resolve to an Organization with the login of 'test-user'.",
        },
        {
          name: 'neither organization nor user resolved without errors',
          response: jsonResponse({ data: { organization: null, user: null } }),
          expectedMessage: 'did not resolve the project',
        },
      ];
      for (const failureCase of failureCases) {
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(failureCase.response);
        let message = 'resolved without error';
        try {
          await fetchProjectReadme(
            'https://github.com/orgs/test/projects/1',
            'test-token',
          );
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect(`${failureCase.name}: ${message}`).toContain(
          failureCase.expectedMessage,
        );
      }
    });

    it('should throw a JSON parse error for a response body that is not JSON', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(new Response('not json', { status: 200 }));

      await expect(
        fetchProjectReadme(
          'https://github.com/orgs/test/projects/1',
          'test-token',
        ),
      ).rejects.toMatchObject({ name: 'SyntaxError' });
    });

    it('should return null for a project found with an empty README', async () => {
      const responseBodies = [
        { data: { organization: { projectV2: { readme: null } } } },
        { data: { organization: null, user: { projectV2: { readme: null } } } },
      ];
      const results: (string | null)[] = [];
      for (const responseBody of responseBodies) {
        jest
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(
            new Response(JSON.stringify(responseBody), { status: 200 }),
          );
        results.push(
          await fetchProjectReadme(
            'https://github.com/users/test-user/projects/1',
            'test-token',
          ),
        );
      }

      expect(results).toEqual([null, null]);
    });

    it('should reflect maximumPreparingIssuesCount from user-owned project README in merged config', async () => {
      const readmeWithConfig = [
        '# User Project',
        '<details>',
        '<summary>config</summary>',
        'maximumPreparingIssuesCount: 7',
        '</details>',
      ].join('\n');
      const responseBody = {
        data: {
          organization: null,
          user: { projectV2: { readme: readmeWithConfig } },
        },
        errors: [
          {
            type: 'NOT_FOUND',
            message:
              "Could not resolve to an Organization with the login of 'test-user'.",
          },
        ],
      };
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(responseBody), { status: 200 }),
        );

      const readme = await fetchProjectReadme(
        'https://github.com/users/test-user/projects/1',
        'test-token',
      );
      const readmeOverrides = parseProjectReadmeConfig(readme ?? '');
      const merged = mergeConfigs({}, {}, readmeOverrides);

      expect(merged.maximumPreparingIssuesCount).toBe(7);
    });
  });

  describe('startDaemon', () => {
    it('passes the configured console tabs repository to orphaned preparation reversion', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      jest.mocked(StartPreparationUseCase).mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      jest.mocked(RevertOrphanedPreparationUseCase).mockImplementation(() =>
        mock<RevertOrphanedPreparationUseCase>({
          run: jest.fn().mockResolvedValue(undefined),
        }),
      );
      jest.mocked(RevertOrphanedWaitConditionUseCase).mockImplementation(() =>
        mock<RevertOrphanedWaitConditionUseCase>({
          run: jest.fn().mockResolvedValue(undefined),
        }),
      );
      writeConfig({
        ...defaultConfig,
        preparationProcessCheckCommand: 'pgrep -fa "agent.*{URL}"',
        consoleDataOutputDir: '/tmp/console-data',
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      const revertConstructor = jest.mocked(RevertOrphanedPreparationUseCase);
      expect(revertConstructor.mock.calls[0]?.[5]).toEqual(
        expect.any(FileSystemConsoleTabsRepository),
      );
    });

    it('should omit the removed model option from startDaemon help output', () => {
      const removedOptionName = `--${['fallback', 'LlmModelName'].join('')}`;
      const startDaemonCommand = program.commands.find(
        (command) => command.name() === 'startDaemon',
      );

      expect(startDaemonCommand?.helpInformation()).not.toContain(
        removedOptionName,
      );
    });

    it('should read parameters from config file', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(mockRun).toHaveBeenCalledWith({
        projectUrl: 'https://github.com/orgs/test/projects/1',
        defaultAgentName: 'agent1',
        defaultLlmModelName: null,
        defaultLlmAgentName: null,
        configFilePath: configFilePath,
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: null,
        defaultTaskNameWithOwner: null,
        manager: 'test-manager',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: null,
        normalConcurrentLimit: 60,
        maxConcurrentWorkers: 100,
        graphqlRateLimitFloor: 500,
      });
    });

    it('should construct FileSystemAgentDefinitionRepository with the default agent definitions directory path when agentDefinitionsDirectoryPath is not configured', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(
        jest.mocked(FileSystemAgentDefinitionRepository).mock.calls[0][0],
      ).toBe(path.join(os.homedir(), '.claude', 'agents'));
    });

    it('should pass the configured agent definitions to start preparation', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      writeConfig({
        ...defaultConfig,
        agents: ['impl', 'chore', 'accounting'],
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({ agents: ['impl', 'chore', 'accounting'] }),
      );
    });

    it('should allow CLI args to override config file values', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
        '--projectUrl',
        'https://github.com/orgs/override/projects/2',
        '--defaultAgentName',
        'override-agent',
      ]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(mockRun).toHaveBeenCalledWith({
        projectUrl: 'https://github.com/orgs/override/projects/2',
        defaultAgentName: 'override-agent',
        defaultLlmModelName: null,
        defaultLlmAgentName: null,
        configFilePath: configFilePath,
        maximumPreparingIssuesCount: null,
        allowedIssueAuthors: null,
        defaultTaskNameWithOwner: null,
        manager: 'test-manager',
        codexHomeCandidates: null,
        labelsAsLlmAgentName: null,
        agents: null,
        normalConcurrentLimit: 60,
        maxConcurrentWorkers: 100,
        graphqlRateLimitFloor: 500,
      });
    });

    it('should pass defaultLlmModelName and allowedIssueAuthors from config file', async () => {
      const configWithLlm = {
        ...defaultConfig,
        defaultLlmModelName: 'claude-opus-4-5',
        allowedIssueAuthors: 'user1,user2',
      };
      writeConfig(configWithLlm);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultLlmModelName: 'claude-opus-4-5',
          allowedIssueAuthors: ['user1', 'user2'],
        }),
      );
    });

    it('should pass maximumPreparingIssuesCount from config file', async () => {
      const configWithCount = {
        ...defaultConfig,
        maximumPreparingIssuesCount: 10,
      };
      writeConfig(configWithCount);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          maximumPreparingIssuesCount: 10,
        }),
      );
    });

    it('should pass maximumPreparingIssuesCount from CLI overriding config', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
        '--maximumPreparingIssuesCount',
        '20',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          maximumPreparingIssuesCount: 20,
        }),
      );
    });

    it('should exit with error for non-numeric maximumPreparingIssuesCount', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'startDaemon',
          '--configFilePath',
          configFilePath,
          '--maximumPreparingIssuesCount',
          'abc',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Invalid value for --maximumPreparingIssuesCount. It must be a positive integer.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error for negative maximumPreparingIssuesCount', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'startDaemon',
          '--configFilePath',
          configFilePath,
          '--maximumPreparingIssuesCount',
          '-5',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Invalid value for --maximumPreparingIssuesCount. It must be a positive integer.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error when GH_TOKEN is missing', async () => {
      delete process.env.GH_TOKEN;
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'startDaemon',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'GH_TOKEN environment variable is required',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error when projectUrl is missing from both CLI and config', async () => {
      const configWithoutProjectUrl = {
        defaultAgentName: 'agent1',
      };
      writeConfig(configWithoutProjectUrl);

      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'startDaemon',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'projectUrl is required. Provide via --projectUrl, config file, or project README.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error when defaultAgentName is missing', async () => {
      const configMissing = {
        projectUrl: 'https://github.com/orgs/test/projects/1',
      };
      writeConfig(configMissing);

      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'startDaemon',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'defaultAgentName is required. Provide via --defaultAgentName or config file.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error when manager is missing', async () => {
      const configMissing = {
        projectUrl: 'https://github.com/orgs/test/projects/1',
        defaultAgentName: 'agent1',
      };
      writeConfig(configMissing);

      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'startDaemon',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'manager is required. Provide via the config file so that only issues assigned to the manager are picked up.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should log maximumPreparingIssuesCount before calling useCase.run', async () => {
      const configWithValues = {
        ...defaultConfig,
        maximumPreparingIssuesCount: 10,
      };
      writeConfig(configWithValues);

      const callOrder: string[] = [];
      const consoleLogSpy = jest
        .spyOn(console, 'log')
        .mockImplementation(() => {
          callOrder.push('console.log');
        });
      const mockRun = jest.fn().mockImplementation(() => {
        callOrder.push('useCase.run');
        return Promise.resolve({ rotationOrder: null });
      });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(consoleLogSpy).toHaveBeenCalledWith(
        'maximumPreparingIssuesCount: 10',
      );
      expect(mockRun).toHaveBeenCalledTimes(1);
      const logIndex = callOrder.indexOf('console.log');
      const runIndex = callOrder.indexOf('useCase.run');
      expect(logIndex).toBeLessThan(runIndex);

      consoleLogSpy.mockRestore();
    });

    it('should not apply README defaultAgentName and pass the config file value', async () => {
      const readmeContent = [
        '# Project',
        '<details>',
        '<summary>config</summary>',
        'defaultAgentName: readme-agent',
        '</details>',
      ].join('\n');
      mockFetchReturningReadme(readmeContent);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultAgentName: 'agent1',
        }),
      );
    });

    it('should pass codexHomeCandidates from config file', async () => {
      const configWithCandidates = {
        ...defaultConfig,
        codexHomeCandidates: ['.codex-dev1', '.codex-dev2', '.codex-main'],
      };
      writeConfig(configWithCandidates);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          codexHomeCandidates: ['.codex-dev1', '.codex-dev2', '.codex-main'],
        }),
      );
    });

    it('should pass codexHomeCandidates as null when not in config', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          codexHomeCandidates: null,
        }),
      );
    });

    it('should not pass codexHomeCandidates from README config', async () => {
      const readmeContent = [
        '# Project',
        '<details>',
        '<summary>config</summary>',
        'codexHomeCandidates:',
        '  - .codex-readme1',
        '  - .codex-readme2',
        '</details>',
      ].join('\n');
      mockFetchReturningReadme(readmeContent);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );

      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          codexHomeCandidates: null,
        }),
      );
    });

    it('should start web console before preparation cycle when consoleAccessToken is provided', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );
      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      const mockKill = jest.fn();
      const callOrder: string[] = [];
      jest
        .mocked(ensureConsoleRunningModule.ensureConsoleRunning)
        .mockImplementationOnce(async () => {
          callOrder.push('ensureWebConsoleRunning');
          return { kill: mockKill };
        });
      mockRun.mockImplementationOnce(async () => {
        callOrder.push('preparationRun');
        return { rotationOrder: null };
      });

      writeConfig({
        ...defaultConfig,
        consoleAccessToken: 'test-key-abc',
        consoleProjects: {
          acme: 'https://github.com/orgs/acme/projects/1',
          globex: 'https://github.com/orgs/globex/projects/1',
        },
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(callOrder).toEqual(['ensureWebConsoleRunning', 'preparationRun']);
      expect(
        ensureConsoleRunningModule.ensureConsoleRunning,
      ).toHaveBeenCalledWith(configFilePath, 9980, ['acme', 'globex']);
    });

    it('should not start web console when consoleAccessToken is not provided', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );
      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      jest.mocked(ensureConsoleRunningModule.ensureConsoleRunning).mockClear();

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(
        ensureConsoleRunningModule.ensureConsoleRunning,
      ).not.toHaveBeenCalled();
    });

    it('should register SIGTERM and SIGINT handlers when a new web console process is started', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );
      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      const mockKill = jest.fn();
      jest
        .mocked(ensureConsoleRunningModule.ensureConsoleRunning)
        .mockResolvedValueOnce({ kill: mockKill });

      const processOnceSpy = jest.spyOn(process, 'once');
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      writeConfig({ ...defaultConfig, consoleAccessToken: 'test-key-sigterm' });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      const sigtermCall = processOnceSpy.mock.calls.find(
        ([event]) => event === 'SIGTERM',
      );
      const sigintCall = processOnceSpy.mock.calls.find(
        ([event]) => event === 'SIGINT',
      );
      expect(sigtermCall).toBeDefined();
      expect(sigintCall).toBeDefined();

      processOnceSpy.mockRestore();

      const rawSigtermHandler = sigtermCall?.[1];
      const rawSigintHandler = sigintCall?.[1];
      if (typeof rawSigtermHandler !== 'function') {
        throw new Error('Expected SIGTERM handler to be a function');
      }
      if (typeof rawSigintHandler !== 'function') {
        throw new Error('Expected SIGINT handler to be a function');
      }
      expect(() => rawSigtermHandler()).toThrow('process.exit called');
      expect(mockKill).toHaveBeenCalledTimes(1);
      expect(processExitSpy).toHaveBeenCalledWith(0);
      expect(() => rawSigintHandler()).toThrow('process.exit called');
      expect(mockKill).toHaveBeenCalledTimes(2);
      expect(processExitSpy).toHaveBeenCalledTimes(2);

      processExitSpy.mockRestore();
    });

    it('sets TDPM_ERROR_REPORT_REPOSITORY from fleet config with priority over project config', async () => {
      const fleetConfigPath = path.join(
        tmpDir,
        'fleet-startdaemon.config.yaml',
      );
      fs.writeFileSync(
        fleetConfigPath,
        'errorReportingRepository: fleet-owner/fleet-repo\n',
      );
      writeConfig({
        ...defaultConfig,
        errorReportingRepository: 'project-owner/project-repo',
      });
      const originalErrRepo = process.env.TDPM_ERROR_REPORT_REPOSITORY;
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      jest.mocked(StartPreparationUseCase).mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
        '--fleetConfigFilePath',
        fleetConfigPath,
      ]);

      expect(process.env.TDPM_ERROR_REPORT_REPOSITORY).toBe(
        'fleet-owner/fleet-repo',
      );
      process.env.TDPM_ERROR_REPORT_REPOSITORY = originalErrRepo ?? '';
      fs.unlinkSync(fleetConfigPath);
    });

    it('preserves shell-set TDPM_ERROR_REPORT_REPOSITORY when no config provides errorReportingRepository', async () => {
      const originalErrRepo = process.env.TDPM_ERROR_REPORT_REPOSITORY;
      process.env.TDPM_ERROR_REPORT_REPOSITORY = 'shell-set-value';
      writeConfig(defaultConfig);
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      jest.mocked(StartPreparationUseCase).mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'startDaemon',
        '--configFilePath',
        configFilePath,
      ]);

      expect(process.env.TDPM_ERROR_REPORT_REPOSITORY).toBe('shell-set-value');
      process.env.TDPM_ERROR_REPORT_REPOSITORY = originalErrRepo ?? '';
    });
  });

  describe('startDaemon fleet config validation', () => {
    const writeFleetConfig = (
      name: string,
      content: Record<string, unknown>,
    ): string => {
      const fleetConfigFilePath = path.join(tmpDir, name);
      fs.writeFileSync(fleetConfigFilePath, YAML.stringify(content));
      return fleetConfigFilePath;
    };

    it('reports an error and exits without calling handleFatalError when errorReportingRepository in fleet config is invalid', async () => {
      const fleetConfigFilePath = writeFleetConfig(
        'fleet-startdaemon-error-repo-invalid.config.yaml',
        { errorReportingRepository: 123 },
      );
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      jest.mocked(StartPreparationUseCase).mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          [
            'node',
            'test',
            'startDaemon',
            '--configFilePath',
            configFilePath,
            '--fleetConfigFilePath',
            fleetConfigFilePath,
          ],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).toHaveBeenCalledWith(1);
        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map(String)
          .join('');
        expect(errorOutput).toContain('errorReportingRepository');
        expect(mockRun).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });

    it('proceeds normally when errorReportingRepository in fleet config is valid', async () => {
      const fleetConfigFilePath = writeFleetConfig(
        'fleet-startdaemon-error-repo-valid.config.yaml',
        { errorReportingRepository: 'fleet-owner/fleet-repo' },
      );
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      jest.mocked(StartPreparationUseCase).mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          [
            'node',
            'test',
            'startDaemon',
            '--configFilePath',
            configFilePath,
            '--fleetConfigFilePath',
            fleetConfigFilePath,
          ],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).not.toHaveBeenCalled();
        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(mockRun).toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });

    it('reports an error and exits without calling handleFatalError when preparationWorker settings in fleet config are invalid', async () => {
      const fleetConfigFilePath = writeFleetConfig(
        'fleet-startdaemon-prep-worker-invalid.config.yaml',
        { preparationWorker: { normalConcurrentLimit: 0 } },
      );
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      jest.mocked(StartPreparationUseCase).mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          [
            'node',
            'test',
            'startDaemon',
            '--configFilePath',
            configFilePath,
            '--fleetConfigFilePath',
            fleetConfigFilePath,
          ],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).toHaveBeenCalledWith(1);
        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map(String)
          .join('');
        expect(errorOutput).toContain('normalConcurrentLimit');
        expect(mockRun).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });

    it('proceeds normally when preparationWorker settings in fleet config are valid', async () => {
      const fleetConfigFilePath = writeFleetConfig(
        'fleet-startdaemon-prep-worker-valid.config.yaml',
        { preparationWorker: { normalConcurrentLimit: 3 } },
      );
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      jest.mocked(StartPreparationUseCase).mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const handleFatalError = jest.fn();

      try {
        await runCliProgram(
          [
            'node',
            'test',
            'startDaemon',
            '--configFilePath',
            configFilePath,
            '--fleetConfigFilePath',
            fleetConfigFilePath,
          ],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).not.toHaveBeenCalled();
        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(mockRun).toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });
  });

  describe('notifyFinishedIssuePreparation', () => {
    jest.setTimeout(300000);

    it('should read parameters from config file', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          projectUrl: 'https://github.com/orgs/test/projects/1',
          issueUrl: 'https://github.com/test/repo/issues/1',
          thresholdForAutoReject: 3,
          thresholdForDispatchLoop: 6,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: null,
          labelsAsLlmAgentName: null,
          labelsNotRequiringPullRequest: null,
          changeTargetPathAliases: null,
          agents: null,
          missingAgentName: null,
          sessionErrorLine: null,
          manager: 'test-manager',
          developerAgentNames: null,
          defaultAgentName: 'agent1',
          deferPreparation: null,
          projectName: 'test-project',
        }),
      );
    });

    it('should allow CLI args to override config file values', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--projectUrl',
        'https://github.com/orgs/override/projects/2',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          projectUrl: 'https://github.com/orgs/override/projects/2',
          issueUrl: 'https://github.com/test/repo/issues/1',
          thresholdForAutoReject: 3,
          thresholdForDispatchLoop: 6,
          workflowBlockerResolvedWebhookUrl: null,
          allowedIssueAuthors: null,
          labelsAsLlmAgentName: null,
          labelsNotRequiringPullRequest: null,
          changeTargetPathAliases: null,
          agents: null,
          missingAgentName: null,
          sessionErrorLine: null,
          manager: 'test-manager',
          developerAgentNames: null,
          defaultAgentName: 'agent1',
          deferPreparation: null,
          projectName: 'test-project',
        }),
      );
    });

    it('should pass promptTooLongOnResume: true when --promptTooLongOnResume is passed', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--promptTooLongOnResume',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          promptTooLongOnResume: true,
        }),
      );
    });

    it('should pass promptTooLongOnResume: null when --promptTooLongOnResume is omitted', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          promptTooLongOnResume: null,
        }),
      );
    });

    it('should pass errorReportingRepository as tdpmReportingRepository when configured', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      writeConfig({
        ...defaultConfig,
        errorReportingRepository: 'tdpm-owner/tdpm-repo',
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          tdpmReportingRepository: 'tdpm-owner/tdpm-repo',
        }),
      );
    });

    it('should pass custom thresholdForAutoReject from config file', async () => {
      const configWithThreshold = {
        ...defaultConfig,
        thresholdForAutoReject: 5,
      };
      writeConfig(configWithThreshold);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          thresholdForAutoReject: 5,
        }),
      );
    });

    it('should pass custom thresholdForAutoReject from CLI overriding config', async () => {
      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--thresholdForAutoReject',
        '7',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          thresholdForAutoReject: 7,
        }),
      );
    });

    it('should exit with error for invalid thresholdForAutoReject', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'notifyFinishedIssuePreparation',
          '--configFilePath',
          configFilePath,
          '--issueUrl',
          'https://github.com/test/repo/issues/1',
          '--thresholdForAutoReject',
          'abc',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Invalid value for --thresholdForAutoReject. It must be a positive integer.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should pass the --dispatchStartedAt timestamp to the use case as a Date', async () => {
      const mockRun = jest.fn().mockResolvedValue(undefined);
      jest
        .mocked(NotifyFinishedIssuePreparationUseCase)
        .mockImplementation(function (
          this: NotifyFinishedIssuePreparationUseCase,
        ) {
          this.run = mockRun;
          return this;
        });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--dispatchStartedAt',
        '2026-09-25T10:15:30Z',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          dispatchStartedAt: new Date('2026-09-25T10:15:30.000Z'),
        }),
      );
    });

    it('should pass the --dispatchStartedAt timestamp with milliseconds to the use case as a Date', async () => {
      const mockRun = jest.fn().mockResolvedValue(undefined);
      jest
        .mocked(NotifyFinishedIssuePreparationUseCase)
        .mockImplementation(function (
          this: NotifyFinishedIssuePreparationUseCase,
        ) {
          this.run = mockRun;
          return this;
        });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--dispatchStartedAt',
        '2026-09-25T10:15:30.123Z',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          dispatchStartedAt: new Date('2026-09-25T10:15:30.123Z'),
        }),
      );
    });

    it('should pass a null dispatchStartedAt when --dispatchStartedAt is omitted', async () => {
      const mockRun = jest.fn().mockResolvedValue(undefined);
      jest
        .mocked(NotifyFinishedIssuePreparationUseCase)
        .mockImplementation(function (
          this: NotifyFinishedIssuePreparationUseCase,
        ) {
          this.run = mockRun;
          return this;
        });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({ dispatchStartedAt: null }),
      );
    });

    it('should pass noWorkerAdmitted true to the use case when --noWorkerAdmitted is given', async () => {
      const mockRun = jest.fn().mockResolvedValue(undefined);
      jest
        .mocked(NotifyFinishedIssuePreparationUseCase)
        .mockImplementation(function (
          this: NotifyFinishedIssuePreparationUseCase,
        ) {
          this.run = mockRun;
          return this;
        });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--noWorkerAdmitted',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({ noWorkerAdmitted: true }),
      );
    });

    it('should pass noWorkerAdmitted false to the use case when --noWorkerAdmitted is omitted', async () => {
      const mockRun = jest.fn().mockResolvedValue(undefined);
      jest
        .mocked(NotifyFinishedIssuePreparationUseCase)
        .mockImplementation(function (
          this: NotifyFinishedIssuePreparationUseCase,
        ) {
          this.run = mockRun;
          return this;
        });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({ noWorkerAdmitted: false }),
      );
    });

    it.each([
      { rawValue: 'yesterday' },
      { rawValue: '2026-09-25' },
      { rawValue: '2026-09-25T10:15:30' },
      { rawValue: '2026-13-45T10:15:30Z' },
    ])(
      'should exit with error for the invalid --dispatchStartedAt value $rawValue',
      async ({ rawValue }) => {
        const mockRun = jest.fn().mockResolvedValue(undefined);
        jest
          .mocked(NotifyFinishedIssuePreparationUseCase)
          .mockImplementation(function (
            this: NotifyFinishedIssuePreparationUseCase,
          ) {
            this.run = mockRun;
            return this;
          });
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation();
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(() => {
            throw new Error('process.exit called');
          });

        await expect(
          program.parseAsync([
            'node',
            'test',
            'notifyFinishedIssuePreparation',
            '--configFilePath',
            configFilePath,
            '--issueUrl',
            'https://github.com/test/repo/issues/1',
            '--dispatchStartedAt',
            rawValue,
          ]),
        ).rejects.toThrow('process.exit called');

        expect(consoleErrorSpy).toHaveBeenCalledWith(
          `Invalid value for --dispatchStartedAt: "${rawValue}". It must be an ISO-8601 UTC timestamp such as 2026-01-31T09:00:00Z.`,
        );
        expect(processExitSpy).toHaveBeenCalledWith(1);
        expect(mockRun).not.toHaveBeenCalled();

        consoleErrorSpy.mockRestore();
        processExitSpy.mockRestore();
      },
    );

    it('should exit with error when GH_TOKEN is missing', async () => {
      delete process.env.GH_TOKEN;
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'notifyFinishedIssuePreparation',
          '--configFilePath',
          configFilePath,
          '--issueUrl',
          'https://github.com/test/repo/issues/1',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'GH_TOKEN environment variable is required',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error when projectUrl is missing', async () => {
      const configMissing = {};
      writeConfig(configMissing);

      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'notifyFinishedIssuePreparation',
          '--configFilePath',
          configFilePath,
          '--issueUrl',
          'https://github.com/test/repo/issues/1',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'projectUrl is required. Provide via --projectUrl, config file, or project README.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should pass workflowBlockerResolvedWebhookUrl from config file', async () => {
      const configWithWebhook = {
        ...defaultConfig,
        workflowBlockerResolvedWebhookUrl:
          'https://example.com/webhook?url={URL}',
      };
      writeConfig(configWithWebhook);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowBlockerResolvedWebhookUrl:
            'https://example.com/webhook?url={URL}',
        }),
      );
    });

    it('should apply README config overrides for thresholdForAutoReject', async () => {
      const readmeContent = [
        '# Project',
        '<details>',
        '<summary>config</summary>',
        'thresholdForAutoReject: 9',
        '</details>',
      ].join('\n');
      mockFetchReturningReadme(readmeContent);

      const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          thresholdForAutoReject: 9,
        }),
      );
    });

    it('passes manager from config file to useCase.run', async () => {
      const configWithManager = {
        ...defaultConfig,
        manager: 'alice',
      };
      writeConfig(configWithManager);

      const mockRun = jest.fn().mockResolvedValue(undefined);
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({ manager: 'alice' }),
      );
    });

    it('passes projectName from config file to useCase.run', async () => {
      writeConfig({
        ...defaultConfig,
        projectName: 'my-unique-project',
      });

      const mockRun = jest.fn().mockResolvedValue(undefined);
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({ projectName: 'my-unique-project' }),
      );
    });

    it('passes null projectName when not configured', async () => {
      writeConfig({
        projectUrl: 'https://github.com/orgs/test/projects/1',
        defaultAgentName: 'agent1',
        manager: 'test-manager',
      });

      const mockRun = jest.fn().mockResolvedValue(undefined);
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({ projectName: null }),
      );
    });

    it('uses fleet config errorReportingRepository as tdpmReportingRepository with priority over project config', async () => {
      const fleetConfigPath = path.join(tmpDir, 'fleet-test.config.yaml');
      fs.writeFileSync(
        fleetConfigPath,
        'errorReportingRepository: fleet-owner/fleet-repo\n',
      );

      writeConfig({
        ...defaultConfig,
        errorReportingRepository: 'project-owner/project-repo',
      });

      const mockRun = jest.fn().mockResolvedValue(undefined);
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--fleetConfigFilePath',
        fleetConfigPath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          tdpmReportingRepository: 'fleet-owner/fleet-repo',
        }),
      );

      fs.unlinkSync(fleetConfigPath);
    });

    it('falls back to project config errorReportingRepository when fleet config has no errorReportingRepository', async () => {
      const fleetConfigPath = path.join(tmpDir, 'fleet-test-noerr.config.yaml');
      fs.writeFileSync(
        fleetConfigPath,
        'workflowImprovementIssueUrl: https://github.com/owner/repo/issues/new\n',
      );

      writeConfig({
        ...defaultConfig,
        errorReportingRepository: 'project-owner/project-repo',
      });

      const mockRun = jest.fn().mockResolvedValue(undefined);
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await program.parseAsync([
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
        '--fleetConfigFilePath',
        fleetConfigPath,
      ]);

      expect(mockRun).toHaveBeenCalledWith(
        expect.objectContaining({
          tdpmReportingRepository: 'project-owner/project-repo',
        }),
      );

      fs.unlinkSync(fleetConfigPath);
    });

    it('exits cleanly without throwing when useCase.run rejects with GitHubRateLimitError', async () => {
      jest.useFakeTimers();
      const { GitHubRateLimitError } =
        await import('../../repositories/issue/githubRateLimitRetry');
      const resetAt = new Date(Date.now() + 5000).toISOString();
      const mockRun = jest
        .fn()
        .mockRejectedValueOnce(
          new GitHubRateLimitError(
            'HTTP 403 GitHub API rate limit exceeded',
            resetAt,
          ),
        )
        .mockResolvedValue(undefined);
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );

      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      const advancing = (async () => {
        for (
          let step = 0;
          step < 1000 && mockRun.mock.calls.length < 2;
          step += 1
        ) {
          await jest.advanceTimersByTimeAsync(1000);
        }
      })();
      await expect(
        program.parseAsync([
          'node',
          'test',
          'notifyFinishedIssuePreparation',
          '--configFilePath',
          configFilePath,
          '--issueUrl',
          'https://github.com/test/repo/issues/1',
        ]),
      ).resolves.toBeDefined();
      await advancing;

      expect(mockRun).toHaveBeenCalledTimes(2);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('rate-limited'),
      );
      consoleWarnSpy.mockRestore();
      jest.useRealTimers();
    });

    describe('fleet config validation', () => {
      const writeFleetConfig = (
        name: string,
        content: Record<string, unknown>,
      ): string => {
        const fleetConfigFilePath = path.join(tmpDir, name);
        fs.writeFileSync(fleetConfigFilePath, YAML.stringify(content));
        return fleetConfigFilePath;
      };

      it('reports an error and exits without calling handleFatalError when errorReportingRepository in fleet config is invalid', async () => {
        const fleetConfigFilePath = writeFleetConfig(
          'fleet-notify-error-repo-invalid.config.yaml',
          { errorReportingRepository: 123 },
        );
        const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
        jest
          .mocked(NotifyFinishedIssuePreparationUseCase)
          .mockImplementation(function (
            this: NotifyFinishedIssuePreparationUseCase,
          ) {
            this.run = mockRun;
            return this;
          });
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(
            jest.fn<never, Parameters<typeof process.exit>>(),
          );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgram(
            [
              'node',
              'test',
              'notifyFinishedIssuePreparation',
              '--configFilePath',
              configFilePath,
              '--issueUrl',
              'https://github.com/test/repo/issues/1',
              '--fleetConfigFilePath',
              fleetConfigFilePath,
            ],
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(processExitSpy).toHaveBeenCalledWith(1);
          const errorOutput = consoleErrorSpy.mock.calls
            .flat()
            .map(String)
            .join('');
          expect(errorOutput).toContain('errorReportingRepository');
          expect(mockRun).not.toHaveBeenCalled();
        } finally {
          processExitSpy.mockRestore();
          consoleErrorSpy.mockRestore();
          if (fs.existsSync(fleetConfigFilePath)) {
            fs.unlinkSync(fleetConfigFilePath);
          }
        }
      });

      it('proceeds normally when errorReportingRepository in fleet config is valid', async () => {
        const fleetConfigFilePath = writeFleetConfig(
          'fleet-notify-error-repo-valid.config.yaml',
          { errorReportingRepository: 'fleet-owner/fleet-repo' },
        );
        const mockRun = jest.fn().mockResolvedValue({ rotationOrder: null });
        jest
          .mocked(NotifyFinishedIssuePreparationUseCase)
          .mockImplementation(function (
            this: NotifyFinishedIssuePreparationUseCase,
          ) {
            this.run = mockRun;
            return this;
          });
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(
            jest.fn<never, Parameters<typeof process.exit>>(),
          );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgram(
            [
              'node',
              'test',
              'notifyFinishedIssuePreparation',
              '--configFilePath',
              configFilePath,
              '--issueUrl',
              'https://github.com/test/repo/issues/1',
              '--fleetConfigFilePath',
              fleetConfigFilePath,
            ],
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(processExitSpy).not.toHaveBeenCalled();
          expect(consoleErrorSpy).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalled();
        } finally {
          processExitSpy.mockRestore();
          consoleErrorSpy.mockRestore();
          if (fs.existsSync(fleetConfigFilePath)) {
            fs.unlinkSync(fleetConfigFilePath);
          }
        }
      });
    });

    describe('worker session ending classification and notification retry', () => {
      const workerSessionIssueUrl = 'https://github.com/test/repo/issues/1';
      const launcherSessionResumptionTextLine =
        'Session resumption: resuming the previous conversation of this task';
      const sessionLimitEndingLine =
        '{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"terminal_reason":"api_error","result":"You\'ve hit your session limit · resets 6:50am (UTC)"}';
      const overloadedEndingLine =
        '{"type":"result","is_error":true,"result":"API Error: Overloaded","api_error_status":529,"terminal_reason":"api_error"}';
      const promptTooLongEndingLine =
        '{"type":"result","is_error":true,"terminal_reason":"blocking_limit","result":"Prompt is too long"}';
      const completedEndingLine =
        '{"type":"result","subtype":"success","is_error":false,"terminal_reason":"completed","result":"Posted the completion report on the task issue"}';
      const rejectedRateLimitEventLine =
        '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour"}}';
      const failedPreparationSessionErrorLine = `Task failed 3 consecutive times with terminal_reason=api_error; moving to Failed Preparation status. URL=${workerSessionIssueUrl}`;
      const usageLimitEndingDetectedLine =
        'usage-limit-ending-detected: consecutive failure counter not incremented';
      const rateLimitRejectionDetectedLine =
        'rate-limit-rejection-detected: consecutive failure counter not incremented';
      const streakResetLine =
        'consecutive-same-reason-failure: reset (run succeeded or no terminal_reason)';

      let workerSessionTemporaryDirectory: string;
      let processExitSpy: jest.SpyInstance;
      let consoleLogSpy: jest.SpyInstance;

      const workerSessionFailureStreakFilePath = (): string =>
        path.join(
          workerSessionTemporaryDirectory,
          'tdpm',
          'worker-session-failure-streaks',
          `${createHash('sha256').update(workerSessionIssueUrl).digest('hex').slice(0, 16)}.json`,
        );

      const writeStoredWorkerSessionFailureStreak = (
        terminalReason: string,
        consecutiveFailureCount: number,
      ): void => {
        fs.mkdirSync(path.dirname(workerSessionFailureStreakFilePath()), {
          recursive: true,
        });
        fs.writeFileSync(
          workerSessionFailureStreakFilePath(),
          JSON.stringify({
            issueUrl: workerSessionIssueUrl,
            terminalReason,
            consecutiveFailureCount,
          }),
        );
      };

      const readStoredWorkerSessionFailureStreak = (): unknown => {
        if (!fs.existsSync(workerSessionFailureStreakFilePath())) {
          return null;
        }
        const storedStreak: unknown = JSON.parse(
          fs.readFileSync(workerSessionFailureStreakFilePath(), 'utf8'),
        );
        return storedStreak;
      };

      const writeWorkerSessionLog = (logLines: string[]): string => {
        const sessionLogFilePath = path.join(
          workerSessionTemporaryDirectory,
          'worker-session.log',
        );
        fs.writeFileSync(sessionLogFilePath, `${logLines.join('\n')}\n`);
        return sessionLogFilePath;
      };

      const printedConsoleLogLines = (): string[] =>
        consoleLogSpy.mock.calls.map((call: unknown[]) => String(call[0]));

      const notifyFinishedArgv = (extraArgs: string[]): string[] => [
        'node',
        'test',
        'notifyFinishedIssuePreparation',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        workerSessionIssueUrl,
        ...extraArgs,
      ];

      const useNotifyRun = (mockRun: jest.Mock): void => {
        jest
          .mocked(NotifyFinishedIssuePreparationUseCase)
          .mockImplementation(function (
            this: NotifyFinishedIssuePreparationUseCase,
          ) {
            this.run = mockRun;
            return this;
          });
      };

      const runCliProgramUnderFakeTimers = async (
        argv: string[],
        handleFatalError: (error: unknown) => void,
      ): Promise<void> => {
        let finished = false;
        const running = runCliProgram(argv, handleFatalError).then(() => {
          finished = true;
        });
        while (!finished) {
          await jest.advanceTimersByTimeAsync(10000);
        }
        await running;
      };

      beforeEach(() => {
        workerSessionTemporaryDirectory = fs.mkdtempSync(
          path.join(tmpDir, 'notify-worker-session-'),
        );
        process.env.XDG_CACHE_HOME = workerSessionTemporaryDirectory;
        jest.spyOn(global, 'fetch').mockImplementation(
          async () =>
            new Response(
              JSON.stringify({
                data: { organization: { projectV2: { readme: null } } },
              }),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              },
            ),
        );
        processExitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('process.exit called');
        });
        consoleLogSpy = jest
          .spyOn(console, 'log')
          .mockImplementation(() => undefined);
      });

      afterEach(() => {
        jest.useRealTimers();
        processExitSpy.mockRestore();
        consoleLogSpy.mockRestore();
        fs.rmSync(workerSessionTemporaryDirectory, {
          recursive: true,
          force: true,
        });
      });

      it.each([
        {
          label: 'no flag',
          extraArgs: [],
          expectedRunParams: {
            missingAgentName: null,
            sessionErrorLine: null,
            deferPreparation: null,
            rateLimitRejected: null,
            promptTooLongOnResume: null,
            moveToFailedPreparation: null,
          },
        },
        {
          label: '--moveToFailedPreparation with --sessionErrorLine',
          extraArgs: [
            '--moveToFailedPreparation',
            '--sessionErrorLine',
            'Task failed 3 consecutive times with terminal_reason=api_error; moving to Failed Preparation status. URL=https://github.com/test/repo/issues/1',
          ],
          expectedRunParams: {
            missingAgentName: null,
            sessionErrorLine:
              'Task failed 3 consecutive times with terminal_reason=api_error; moving to Failed Preparation status. URL=https://github.com/test/repo/issues/1',
            deferPreparation: null,
            rateLimitRejected: null,
            promptTooLongOnResume: null,
            moveToFailedPreparation: true,
          },
        },
        {
          label: '--rateLimitRejected',
          extraArgs: ['--rateLimitRejected'],
          expectedRunParams: {
            missingAgentName: null,
            sessionErrorLine: null,
            deferPreparation: null,
            rateLimitRejected: true,
            promptTooLongOnResume: null,
            moveToFailedPreparation: null,
          },
        },
        {
          label: '--promptTooLongOnResume',
          extraArgs: ['--promptTooLongOnResume'],
          expectedRunParams: {
            missingAgentName: null,
            sessionErrorLine: null,
            deferPreparation: null,
            rateLimitRejected: null,
            promptTooLongOnResume: true,
            moveToFailedPreparation: null,
          },
        },
        {
          label: '--deferPreparation with --sessionErrorLine',
          extraArgs: [
            '--deferPreparation',
            '--sessionErrorLine',
            'API credits exhausted (1M context credit limit).',
          ],
          expectedRunParams: {
            missingAgentName: null,
            sessionErrorLine:
              'API credits exhausted (1M context credit limit).',
            deferPreparation: true,
            rateLimitRejected: null,
            promptTooLongOnResume: null,
            moveToFailedPreparation: null,
          },
        },
        {
          label: '--missingAgentName with --sessionErrorLine',
          extraArgs: [
            '--missingAgentName',
            'ghost-agent',
            '--sessionErrorLine',
            'Agent definition ghost-agent was not found',
          ],
          expectedRunParams: {
            missingAgentName: 'ghost-agent',
            sessionErrorLine: 'Agent definition ghost-agent was not found',
            deferPreparation: null,
            rateLimitRejected: null,
            promptTooLongOnResume: null,
            moveToFailedPreparation: null,
          },
        },
      ])(
        'passes $label to run unchanged when --sessionLogFilePath is absent',
        async ({ extraArgs, expectedRunParams }) => {
          const mockRun = jest.fn().mockResolvedValue(undefined);
          useNotifyRun(mockRun);

          await program.parseAsync(notifyFinishedArgv(extraArgs));

          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(mockRun).toHaveBeenCalledWith(
            expect.objectContaining(expectedRunParams),
          );
        },
      );

      it('runs no classification and leaves the stored streak untouched when --sessionLogFilePath is absent', async () => {
        writeStoredWorkerSessionFailureStreak('api_error', 2);
        writeWorkerSessionLog([overloadedEndingLine]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);

        await program.parseAsync(notifyFinishedArgv([]));

        expect(mockRun).toHaveBeenCalledTimes(1);
        expect(mockRun).toHaveBeenCalledWith(
          expect.objectContaining({
            moveToFailedPreparation: null,
            rateLimitRejected: null,
            promptTooLongOnResume: null,
            sessionErrorLine: null,
            sessionTerminatedBySignal: null,
          }),
        );
        expect(readStoredWorkerSessionFailureStreak()).toEqual({
          issueUrl: workerSessionIssueUrl,
          terminalReason: 'api_error',
          consecutiveFailureCount: 2,
        });
        expect(
          printedConsoleLogLines().filter((line) =>
            line.startsWith('consecutive-same-reason-failure'),
          ),
        ).toEqual([]);
      });

      it('waits for an unknown rate-limit reset and runs again until success, then ends without a fatal error when --sessionLogFilePath is absent', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        const mockRun = jest
          .fn()
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'HTTP 403 GitHub API rate limit exceeded',
              null,
            ),
          )
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'HTTP 403 GitHub API rate limit exceeded',
              null,
            ),
          )
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'HTTP 403 GitHub API rate limit exceeded',
              null,
            ),
          )
          .mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          let finished = false;
          const running = runCliProgram(
            notifyFinishedArgv([]),
            handleFatalError,
          ).then(() => {
            finished = true;
          });
          await jest.advanceTimersByTimeAsync(1000);

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(1);

          while (!finished) {
            await jest.advanceTimersByTimeAsync(10000);
          }
          await running;
          expect(mockRun).toHaveBeenCalledTimes(4);
          expect(consoleWarnSpy).toHaveBeenCalledWith(
            expect.stringContaining('rate-limited'),
          );
        } finally {
          consoleWarnSpy.mockRestore();
        }
      });

      it('waits out two rate-limited session-end comment reads, then runs the notify without a fatal error', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        const { GitHubIssueCommentRepository } =
          await import('../../repositories/GitHubIssueCommentRepository');
        const originalCommentRepositoryImplementation = jest
          .mocked(GitHubIssueCommentRepository)
          .getMockImplementation();
        const getCommentsFromIssue = jest
          .fn()
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'All GitHub App read tokens are exhausted for the core bucket',
              null,
            ),
          )
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'All GitHub App read tokens are exhausted for the core bucket',
              null,
            ),
          )
          .mockResolvedValue([]);
        jest.mocked(GitHubIssueCommentRepository).mockImplementation(() =>
          mock<InstanceType<typeof GitHubIssueCommentRepository>>({
            getCommentsFromIssue,
          }),
        );
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(consoleWarnSpy).not.toHaveBeenCalledWith(
            expect.stringContaining('will retry next cycle'),
          );
        } finally {
          consoleWarnSpy.mockRestore();
          jest
            .mocked(GitHubIssueCommentRepository)
            .mockImplementation(originalCommentRepositoryImplementation);
        }
      });

      it('keeps the process waiting until the known rate-limit reset time, then runs the notification again', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        const resetAt = new Date(Date.now() + 120000).toISOString();
        const mockRun = jest
          .fn()
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'HTTP 403 GitHub API rate limit exceeded',
              resetAt,
            ),
          )
          .mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();
        let finished = false;

        try {
          const running = runCliProgram(
            notifyFinishedArgv([]),
            handleFatalError,
          ).then(() => {
            finished = true;
          });
          await jest.advanceTimersByTimeAsync(119000);
          expect(finished).toBe(false);
          expect(mockRun).toHaveBeenCalledTimes(1);

          await jest.advanceTimersByTimeAsync(1000);
          await running;

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(2);
        } finally {
          consoleWarnSpy.mockRestore();
        }
      });

      it('keeps the process waiting 60 seconds per rerun when the rate-limit reset time is unknown, without a fatal error', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        const mockRun = jest
          .fn()
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'HTTP 403 GitHub API rate limit exceeded',
              null,
            ),
          )
          .mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();
        let finished = false;

        try {
          const running = runCliProgram(
            notifyFinishedArgv([]),
            handleFatalError,
          ).then(() => {
            finished = true;
          });
          await jest.advanceTimersByTimeAsync(59000);
          expect(finished).toBe(false);
          expect(mockRun).toHaveBeenCalledTimes(1);

          await jest.advanceTimersByTimeAsync(1000);
          await running;

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(2);
        } finally {
          consoleWarnSpy.mockRestore();
        }
      });

      it('waits past 65 minutes for a known rate-limit reset, then runs the notification again until success without a fatal error', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        const resetAt = new Date(Date.now() + 66 * 60 * 1000).toISOString();
        const mockRun = jest
          .fn()
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'HTTP 403 GitHub API rate limit exceeded',
              resetAt,
            ),
          )
          .mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv([]),
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(2);
          expect(consoleWarnSpy).not.toHaveBeenCalledWith(
            expect.stringContaining('will retry next cycle'),
          );
        } finally {
          consoleWarnSpy.mockRestore();
        }
      });

      it('waits for the rate-limit reset when the session-end comment read is rate-limited, then continues the notification', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        const { GitHubIssueCommentRepository } =
          await import('../../repositories/GitHubIssueCommentRepository');
        const originalCommentRepositoryImplementation = jest
          .mocked(GitHubIssueCommentRepository)
          .getMockImplementation();
        const getCommentsFromIssue = jest
          .fn()
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'All GitHub App read tokens are exhausted for the core bucket',
              null,
            ),
          )
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'All GitHub App read tokens are exhausted for the core bucket',
              null,
            ),
          )
          .mockResolvedValue([]);
        jest.mocked(GitHubIssueCommentRepository).mockImplementation(() =>
          mock<InstanceType<typeof GitHubIssueCommentRepository>>({
            getCommentsFromIssue,
          }),
        );
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();
        let finished = false;

        try {
          const running = runCliProgram(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
            handleFatalError,
          ).then(() => {
            finished = true;
          });
          await jest.advanceTimersByTimeAsync(119000);
          expect(finished).toBe(false);
          expect(mockRun).not.toHaveBeenCalled();

          await jest.advanceTimersByTimeAsync(1000);
          await running;

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(1);
        } finally {
          consoleWarnSpy.mockRestore();
          jest
            .mocked(GitHubIssueCommentRepository)
            .mockImplementation(originalCommentRepositoryImplementation);
        }
      });

      it('waits for a known rate-limit reset of the session-end comment read past 65 minutes, then completes the notification', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        const { GitHubIssueCommentRepository } =
          await import('../../repositories/GitHubIssueCommentRepository');
        const originalCommentRepositoryImplementation = jest
          .mocked(GitHubIssueCommentRepository)
          .getMockImplementation();
        const sessionEndReadAtMilliseconds: number[] = [];
        const resetAt = new Date(Date.now() + 66 * 60 * 1000).toISOString();
        jest.mocked(GitHubIssueCommentRepository).mockImplementation(() =>
          mock<InstanceType<typeof GitHubIssueCommentRepository>>({
            getCommentsFromIssue: jest.fn().mockImplementation(async () => {
              sessionEndReadAtMilliseconds.push(Date.now());
              if (sessionEndReadAtMilliseconds.length === 1) {
                throw new GitHubRateLimitError(
                  'All GitHub App read tokens are exhausted for the core bucket',
                  resetAt,
                );
              }
              return [];
            }),
          }),
        );
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(consoleWarnSpy).not.toHaveBeenCalledWith(
            expect.stringContaining('will retry next cycle'),
          );
          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(sessionEndReadAtMilliseconds).toHaveLength(2);
          const waitedMilliseconds =
            (sessionEndReadAtMilliseconds.at(1) ?? 0) -
            (sessionEndReadAtMilliseconds.at(0) ?? 0);
          expect(waitedMilliseconds).toBeGreaterThanOrEqual(66 * 60 * 1000);
        } finally {
          consoleWarnSpy.mockRestore();
          jest
            .mocked(GitHubIssueCommentRepository)
            .mockImplementation(originalCommentRepositoryImplementation);
        }
      });

      it('ends in the fatal error handler with the error when run rejects with an error other than GitHubRateLimitError', async () => {
        jest.useFakeTimers();
        const runError = new Error('GitHub API returned 502 Bad Gateway');
        const mockRun = jest.fn().mockRejectedValue(runError);
        useNotifyRun(mockRun);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv([]),
            handleFatalError,
          );

          expect(handleFatalError).toHaveBeenCalledTimes(1);
          expect(handleFatalError).toHaveBeenCalledWith(runError);
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('classifies a resumed session log once, prints its diagnostic line and passes promptTooLongOnResume to run', async () => {
        const sessionLogFilePath = writeWorkerSessionLog([
          launcherSessionResumptionTextLine,
          promptTooLongEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);

        await program.parseAsync(
          notifyFinishedArgv([
            '--sessionLogFilePath',
            sessionLogFilePath,
            '--sessionWasResumed',
          ]),
        );

        expect(mockRun).toHaveBeenCalledTimes(1);
        expect(mockRun).toHaveBeenCalledWith(
          expect.objectContaining({
            issueUrl: workerSessionIssueUrl,
            promptTooLongOnResume: true,
          }),
        );
        expect(mockRun).toHaveBeenCalledWith(
          expect.not.objectContaining({ moveToFailedPreparation: true }),
        );
        expect(mockRun).toHaveBeenCalledWith(
          expect.not.objectContaining({ rateLimitRejected: true }),
        );
        expect(printedConsoleLogLines()).toContain(
          'consecutive-same-reason-failure[blocking_limit]:1/3',
        );
        expect(readStoredWorkerSessionFailureStreak()).toEqual({
          lastFailureAtEpochMs: anyEpochMilliseconds,
          issueUrl: workerSessionIssueUrl,
          terminalReason: 'blocking_limit',
          consecutiveFailureCount: 1,
        });
      });

      it('does not pass promptTooLongOnResume for the same log when --sessionWasResumed is absent', async () => {
        const sessionLogFilePath = writeWorkerSessionLog([
          launcherSessionResumptionTextLine,
          promptTooLongEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);

        await program.parseAsync(
          notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
        );

        expect(mockRun).toHaveBeenCalledTimes(1);
        expect(mockRun).toHaveBeenCalledWith(
          expect.not.objectContaining({ promptTooLongOnResume: true }),
        );
        expect(readStoredWorkerSessionFailureStreak()).toEqual({
          lastFailureAtEpochMs: anyEpochMilliseconds,
          issueUrl: workerSessionIssueUrl,
          terminalReason: 'blocking_limit',
          consecutiveFailureCount: 1,
        });
      });

      it('passes rateLimitRejected to run, prints both rate-limit lines in order and keeps the stored streak for a session-limit ending', async () => {
        writeStoredWorkerSessionFailureStreak('api_error', 2);
        const sessionLogFilePath = writeWorkerSessionLog([
          rejectedRateLimitEventLine,
          sessionLimitEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);

        await program.parseAsync(
          notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
        );

        expect(mockRun).toHaveBeenCalledTimes(1);
        expect(mockRun).toHaveBeenCalledWith(
          expect.objectContaining({ rateLimitRejected: true }),
        );
        expect(mockRun).toHaveBeenCalledWith(
          expect.not.objectContaining({ moveToFailedPreparation: true }),
        );
        const usageLimitLineIndex = printedConsoleLogLines().indexOf(
          usageLimitEndingDetectedLine,
        );
        expect(usageLimitLineIndex).toBeGreaterThanOrEqual(0);
        expect(
          printedConsoleLogLines().slice(usageLimitLineIndex + 1),
        ).toContain(rateLimitRejectionDetectedLine);
        expect(readStoredWorkerSessionFailureStreak()).toEqual({
          issueUrl: workerSessionIssueUrl,
          terminalReason: 'api_error',
          consecutiveFailureCount: 2,
        });
      });

      it('passes moveToFailedPreparation and the classification sessionErrorLine in place of --sessionErrorLine on the third consecutive failure', async () => {
        writeStoredWorkerSessionFailureStreak('api_error', 2);
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);

        await program.parseAsync(
          notifyFinishedArgv([
            '--sessionLogFilePath',
            sessionLogFilePath,
            '--sessionErrorLine',
            'Launcher captured line',
          ]),
        );

        expect(mockRun).toHaveBeenCalledTimes(1);
        expect(mockRun).toHaveBeenCalledWith(
          expect.objectContaining({
            moveToFailedPreparation: true,
            sessionErrorLine: failedPreparationSessionErrorLine,
          }),
        );
        expect(printedConsoleLogLines()).toContain(
          'consecutive-same-reason-failure[api_error]:3/3',
        );
        expect(printedConsoleLogLines()).toContain(
          `consecutive-same-reason-failure-max-reached: moving to Failed Preparation, count=3, reason=api_error, url=${workerSessionIssueUrl}`,
        );
        expect(readStoredWorkerSessionFailureStreak()).toEqual({
          lastFailureAtEpochMs: anyEpochMilliseconds,
          issueUrl: workerSessionIssueUrl,
          terminalReason: 'api_error',
          consecutiveFailureCount: 3,
        });
      });

      it.each([
        {
          label: '--rateLimitRejected',
          extraArgs: ['--rateLimitRejected'],
          expectedRunParams: {
            rateLimitRejected: true,
            sessionErrorLine: null,
          },
        },
        {
          label: '--promptTooLongOnResume',
          extraArgs: ['--promptTooLongOnResume'],
          expectedRunParams: {
            promptTooLongOnResume: true,
            sessionErrorLine: null,
          },
        },
        {
          label: '--moveToFailedPreparation with --sessionErrorLine',
          extraArgs: [
            '--moveToFailedPreparation',
            '--sessionErrorLine',
            'Explicit launcher session error line',
          ],
          expectedRunParams: {
            moveToFailedPreparation: true,
            sessionErrorLine: 'Explicit launcher session error line',
          },
        },
        {
          label: '--deferPreparation with --sessionErrorLine',
          extraArgs: [
            '--deferPreparation',
            '--sessionErrorLine',
            'API credits exhausted (1M context credit limit).',
          ],
          expectedRunParams: {
            deferPreparation: true,
            sessionErrorLine:
              'API credits exhausted (1M context credit limit).',
          },
        },
      ])(
        'keeps explicit $label when the classification of a completed session sets nothing',
        async ({ extraArgs, expectedRunParams }) => {
          writeStoredWorkerSessionFailureStreak('api_error', 2);
          const sessionLogFilePath = writeWorkerSessionLog([
            completedEndingLine,
          ]);
          const mockRun = jest.fn().mockResolvedValue(undefined);
          useNotifyRun(mockRun);

          await program.parseAsync(
            notifyFinishedArgv([
              '--sessionLogFilePath',
              sessionLogFilePath,
              ...extraArgs,
            ]),
          );

          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(mockRun).toHaveBeenCalledWith(
            expect.objectContaining(expectedRunParams),
          );
          expect(printedConsoleLogLines()).toContain(streakResetLine);
          expect(readStoredWorkerSessionFailureStreak()).toBeNull();
        },
      );

      it.each([
        {
          label: 'a session-limit ending with no stored streak',
          logLines: [rejectedRateLimitEventLine, sessionLimitEndingLine],
          storedStreak: null,
          expectedStreak: {
            issueUrl: workerSessionIssueUrl,
            terminalReason: 'api_error',
            consecutiveFailureCount: 1,
          },
        },
        {
          label: 'a third consecutive API Error: Overloaded ending',
          logLines: [overloadedEndingLine],
          storedStreak: { terminalReason: 'api_error', count: 2 },
          expectedStreak: {
            issueUrl: workerSessionIssueUrl,
            terminalReason: 'api_error',
            consecutiveFailureCount: 3,
          },
        },
      ])(
        'classifies $label as missing-agent with a non-empty --missingAgentName, counting it without rateLimitRejected or moveToFailedPreparation',
        async ({ logLines, storedStreak, expectedStreak }) => {
          if (storedStreak !== null) {
            writeStoredWorkerSessionFailureStreak(
              storedStreak.terminalReason,
              storedStreak.count,
            );
          }
          const sessionLogFilePath = writeWorkerSessionLog(logLines);
          const mockRun = jest.fn().mockResolvedValue(undefined);
          useNotifyRun(mockRun);

          await program.parseAsync(
            notifyFinishedArgv([
              '--sessionLogFilePath',
              sessionLogFilePath,
              '--missingAgentName',
              'ghost-agent',
              '--sessionErrorLine',
              'Agent definition ghost-agent was not found',
            ]),
          );

          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(mockRun).toHaveBeenCalledWith(
            expect.objectContaining({
              missingAgentName: 'ghost-agent',
              sessionErrorLine: 'Agent definition ghost-agent was not found',
            }),
          );
          expect(mockRun).toHaveBeenCalledWith(
            expect.not.objectContaining({ rateLimitRejected: true }),
          );
          expect(mockRun).toHaveBeenCalledWith(
            expect.not.objectContaining({ moveToFailedPreparation: true }),
          );
          expect(readStoredWorkerSessionFailureStreak()).toEqual({
            ...expectedStreak,
            lastFailureAtEpochMs: anyEpochMilliseconds,
          });
        },
      );

      it('classifies a session-limit ending as rate-limited when --missingAgentName is empty', async () => {
        const sessionLogFilePath = writeWorkerSessionLog([
          rejectedRateLimitEventLine,
          sessionLimitEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);

        await program.parseAsync(
          notifyFinishedArgv([
            '--sessionLogFilePath',
            sessionLogFilePath,
            '--missingAgentName',
            '',
          ]),
        );

        expect(mockRun).toHaveBeenCalledTimes(1);
        expect(mockRun).toHaveBeenCalledWith(
          expect.objectContaining({ rateLimitRejected: true }),
        );
        expect(readStoredWorkerSessionFailureStreak()).toBeNull();
      });

      it('prints the unreadable-log diagnostic and the reset line and deletes the stored streak when --sessionLogFilePath names a missing file', async () => {
        writeStoredWorkerSessionFailureStreak('api_error', 2);
        const missingSessionLogFilePath = path.join(
          workerSessionTemporaryDirectory,
          'missing-worker-session.log',
        );
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);

        await program.parseAsync(
          notifyFinishedArgv([
            '--sessionLogFilePath',
            missingSessionLogFilePath,
            '--sessionWasResumed',
          ]),
        );

        expect(mockRun).toHaveBeenCalledTimes(1);
        expect(mockRun).toHaveBeenCalledWith(
          expect.objectContaining({ sessionErrorLine: null }),
        );
        for (const flagName of [
          'moveToFailedPreparation',
          'rateLimitRejected',
          'promptTooLongOnResume',
        ]) {
          expect(mockRun).toHaveBeenCalledWith(
            expect.not.objectContaining({ [flagName]: true }),
          );
        }
        const unreadableLinePrefix = `worker-session-log-unreadable: ${missingSessionLogFilePath}: `;
        expect(
          printedConsoleLogLines().filter(
            (line) =>
              line.startsWith(unreadableLinePrefix) &&
              line.slice(unreadableLinePrefix.length).includes('ENOENT'),
          ),
        ).toHaveLength(1);
        expect(printedConsoleLogLines()).toContain(streakResetLine);
        expect(readStoredWorkerSessionFailureStreak()).toBeNull();
      });

      it('classifies once before retrying run, so a retried notification does not count the session again', async () => {
        jest.useFakeTimers();
        writeStoredWorkerSessionFailureStreak('api_error', 2);
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const mockRun = jest
          .fn()
          .mockRejectedValueOnce(new Error('GitHub API returned 502'))
          .mockRejectedValueOnce(new Error('GitHub API returned 503'))
          .mockResolvedValueOnce(undefined);
        useNotifyRun(mockRun);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(3);
          for (const callNumber of [1, 2, 3]) {
            expect(mockRun).toHaveBeenNthCalledWith(
              callNumber,
              expect.objectContaining({
                moveToFailedPreparation: true,
                sessionErrorLine: failedPreparationSessionErrorLine,
              }),
            );
          }
          expect(
            printedConsoleLogLines().filter((line) =>
              line.startsWith('consecutive-same-reason-failure[api_error]'),
            ),
          ).toEqual(['consecutive-same-reason-failure[api_error]:3/3']);
          expect(readStoredWorkerSessionFailureStreak()).toEqual({
            lastFailureAtEpochMs: anyEpochMilliseconds,
            issueUrl: workerSessionIssueUrl,
            terminalReason: 'api_error',
            consecutiveFailureCount: 3,
          });
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('retries run without --sessionLogFilePath, printing the attempt lines and the sanitized attempt error', async () => {
        jest.useFakeTimers();
        const firstAttemptError = Object.assign(
          new Error('GitHub API returned 502 Bad Gateway'),
          {
            request: new Request('https://api.github.com/graphql', {
              method: 'POST',
              headers: { Authorization: 'bearer test-token' },
            }),
          },
        );
        const mockRun = jest
          .fn()
          .mockRejectedValueOnce(firstAttemptError)
          .mockResolvedValueOnce(undefined);
        useNotifyRun(mockRun);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv(['--rateLimitRejected']),
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(2);
          expect(mockRun).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
              rateLimitRejected: true,
              moveToFailedPreparation: null,
            }),
          );
          expect(printedConsoleLogLines()).toContain(
            'Calling notifyFinishedIssuePreparation (attempt 1/3)...',
          );
          expect(printedConsoleLogLines()).toContain(
            'notifyFinishedIssuePreparation failed, retrying in 30 seconds...',
          );
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            expect.objectContaining({
              message: 'GitHub API returned 502 Bad Gateway',
              request: {
                url: 'https://api.github.com/graphql',
                method: 'POST',
              },
            }),
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it.each([
        {
          label: 'without --sessionLogFilePath',
          writeLogAndBuildExtraArgs: (): string[] => [],
        },
        {
          label: 'with --sessionLogFilePath naming a completed session log',
          writeLogAndBuildExtraArgs: (): string[] => [
            '--sessionLogFilePath',
            writeWorkerSessionLog([completedEndingLine]),
          ],
        },
      ])(
        'ends in the fatal error handler with the third error after three attempts when run rejects every time $label',
        async ({ writeLogAndBuildExtraArgs }) => {
          jest.useFakeTimers();
          const thirdAttemptError = new Error('GitHub API returned 504');
          const mockRun = jest
            .fn()
            .mockRejectedValueOnce(new Error('GitHub API returned 502'))
            .mockRejectedValueOnce(new Error('GitHub API returned 503'))
            .mockRejectedValueOnce(thirdAttemptError);
          useNotifyRun(mockRun);
          const consoleErrorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => undefined);
          const handleFatalError = jest.fn();

          try {
            await runCliProgramUnderFakeTimers(
              notifyFinishedArgv(writeLogAndBuildExtraArgs()),
              handleFatalError,
            );

            expect(mockRun).toHaveBeenCalledTimes(3);
            expect(handleFatalError).toHaveBeenCalledTimes(1);
            expect(handleFatalError).toHaveBeenCalledWith(thirdAttemptError);
            expect(printedConsoleLogLines()).toContain(
              'notifyFinishedIssuePreparation failed after 3 attempts, orphaned-preparation detection will handle cleanup.',
            );
          } finally {
            consoleErrorSpy.mockRestore();
          }
        },
      );

      it('waits for a rate-limit reset after classifying a session log, then ends without a fatal error', async () => {
        jest.useFakeTimers();
        const { GitHubRateLimitError } =
          await import('../../repositories/issue/githubRateLimitRetry');
        writeStoredWorkerSessionFailureStreak('api_error', 1);
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const resetAt = new Date(Date.now() + 5000).toISOString();
        const mockRun = jest
          .fn()
          .mockRejectedValueOnce(
            new GitHubRateLimitError(
              'HTTP 403 GitHub API rate limit exceeded',
              resetAt,
            ),
          )
          .mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          let finished = false;
          const running = runCliProgram(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
            handleFatalError,
          ).then(() => {
            finished = true;
          });
          for (
            let step = 0;
            step < 1000 && mockRun.mock.calls.length < 1;
            step += 1
          ) {
            await jest.advanceTimersByTimeAsync(100);
          }

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalledTimes(1);

          while (!finished) {
            await jest.advanceTimersByTimeAsync(10000);
          }
          await running;
          expect(handleFatalError).not.toHaveBeenCalled();
          expect(consoleWarnSpy).toHaveBeenCalledWith(
            expect.stringContaining('rate-limited'),
          );
          expect(readStoredWorkerSessionFailureStreak()).toEqual({
            lastFailureAtEpochMs: anyEpochMilliseconds,
            issueUrl: workerSessionIssueUrl,
            terminalReason: 'api_error',
            consecutiveFailureCount: 2,
          });
        } finally {
          consoleWarnSpy.mockRestore();
        }
      });

      it('prints the unwritable-streak line, notifies once and does not exit with code 1 when a regular file stands at the streak directory', async () => {
        jest.useFakeTimers();
        const workerSessionFailureStreakDirectoryPath = path.dirname(
          workerSessionFailureStreakFilePath(),
        );
        fs.mkdirSync(path.dirname(workerSessionFailureStreakDirectoryPath), {
          recursive: true,
        });
        fs.writeFileSync(workerSessionFailureStreakDirectoryPath, '');
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
            handleFatalError,
          );

          const unwritableLinePrefix = `worker-session-failure-streak-unwritable: ${workerSessionIssueUrl}: `;
          expect(
            printedConsoleLogLines().filter((line) =>
              line.startsWith(unwritableLinePrefix),
            ),
          ).not.toHaveLength(0);
          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(handleFatalError).not.toHaveBeenCalled();
          expect(processExitSpy).not.toHaveBeenCalledWith(1);
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('prints the unreadable-streak line and notifies once when a directory stands at the streak file path of the issue', async () => {
        jest.useFakeTimers();
        fs.mkdirSync(workerSessionFailureStreakFilePath(), { recursive: true });
        const sessionLogFilePath = writeWorkerSessionLog([
          overloadedEndingLine,
        ]);
        const mockRun = jest.fn().mockResolvedValue(undefined);
        useNotifyRun(mockRun);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();

        try {
          await runCliProgramUnderFakeTimers(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
            handleFatalError,
          );

          const unreadableLinePrefix = `worker-session-failure-streak-unreadable: ${workerSessionIssueUrl}: `;
          expect(
            printedConsoleLogLines().filter((line) =>
              line.startsWith(unreadableLinePrefix),
            ),
          ).not.toHaveLength(0);
          expect(mockRun).toHaveBeenCalledTimes(1);
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      describe('sessionEndedWithoutCompletingTurn forwarding (issue 3325)', () => {
        it('passes sessionEndedWithoutCompletingTurn as true to run for a log with no terminal_reason line and no rate-limit signal', async () => {
          const sessionLogFilePath = writeWorkerSessionLog([
            launcherSessionResumptionTextLine,
          ]);
          const mockRun = jest.fn().mockResolvedValue(undefined);
          useNotifyRun(mockRun);

          await program.parseAsync(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
          );

          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(mockRun).toHaveBeenCalledWith(
            expect.objectContaining({
              sessionEndedWithoutCompletingTurn: true,
            }),
          );
        });

        it('passes sessionEndedWithoutCompletingTurn as null to run for a log ending in a terminal_reason line of completed', async () => {
          const sessionLogFilePath = writeWorkerSessionLog([
            completedEndingLine,
          ]);
          const mockRun = jest.fn().mockResolvedValue(undefined);
          useNotifyRun(mockRun);

          await program.parseAsync(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
          );

          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(mockRun).toHaveBeenCalledWith(
            expect.objectContaining({
              sessionEndedWithoutCompletingTurn: null,
            }),
          );
        });

        it('passes signal termination evidence to run for a signal exit line', async () => {
          const sessionLogFilePath = writeWorkerSessionLog([
            'Claude command finished with exit code: 143',
          ]);
          const mockRun = jest.fn().mockResolvedValue(undefined);
          useNotifyRun(mockRun);

          await program.parseAsync(
            notifyFinishedArgv(['--sessionLogFilePath', sessionLogFilePath]),
          );

          expect(mockRun).toHaveBeenCalledTimes(1);
          expect(mockRun).toHaveBeenCalledWith(
            expect.objectContaining({
              sessionTerminatedBySignal: true,
            }),
          );
        });
      });
    });
  });

  describe('selectLlmLaunchFlags', () => {
    it('should appear in the CLI help output', () => {
      const helpText = program.helpInformation();
      expect(helpText).toContain('selectLlmLaunchFlags');
    });

    it('should describe the xhigh fallback for --effort and that --autocompact is written only when defaultLlmAutocompactMode is set to a non-empty value', () => {
      const selectLlmLaunchFlagsCommand = program.commands.find(
        (command) => command.name() === 'selectLlmLaunchFlags',
      );
      const description = selectLlmLaunchFlagsCommand?.description() ?? '';
      const descriptionSentences = description.split(/(?<=\.)\s+/);

      expect(descriptionSentences).toContainEqual(
        expect.stringMatching(
          /^(?=[\s\S]*--effort\b)(?=[\s\S]*\bdefaultLlmEffortLevel\b)(?=[\s\S]*\bfall(?:s|ing)?\s+back\s+to\s+["'`]?xhigh\b)(?=[\s\S]*\bunset or empty\b)/,
        ),
      );
      expect(descriptionSentences).toContainEqual(
        expect.stringMatching(
          /^(?=[\s\S]*--autocompact\b)(?=[\s\S]*\bdefaultLlmAutocompactMode\b)(?=[\s\S]*\bonly\s+(?:when|if)\b)(?=[\s\S]*\bnon-empty\b)/,
        ),
      );
      expect(description).not.toMatch(
        /\b(?:fall(?:s|ing)?\s+back|default(?:s|ing)?)\s+to\s+["'`]?auto\b/i,
      );
    });

    it.each([
      {
        situation:
          'only defaultLlmEffortLevel is set to a value other than xhigh, so the configured --effort is written and no --autocompact is written',
        configuredLlmLaunchFields: {
          defaultLlmEffortLevel: 'high',
        },
        expectedStdoutLine: '--effort high\n',
      },
      {
        situation:
          'only defaultLlmAutocompactMode is set to a value other than auto, so --effort falls back to xhigh and the configured --autocompact is written',
        configuredLlmLaunchFields: {
          defaultLlmAutocompactMode: 'manual',
        },
        expectedStdoutLine: '--effort xhigh --autocompact manual\n',
      },
      {
        situation:
          'neither field is set, so --effort falls back to xhigh and no --autocompact is written',
        configuredLlmLaunchFields: {},
        expectedStdoutLine: '--effort xhigh\n',
      },
      {
        situation:
          'both fields are set to values other than xhigh and auto, so both are forwarded verbatim with no fallback applied',
        configuredLlmLaunchFields: {
          defaultLlmEffortLevel: 'medium',
          defaultLlmAutocompactMode: 'manual',
        },
        expectedStdoutLine: '--effort medium --autocompact manual\n',
      },
      {
        situation:
          'both fields are set to the empty string, so --effort falls back to xhigh and no --autocompact is written',
        configuredLlmLaunchFields: {
          defaultLlmEffortLevel: '',
          defaultLlmAutocompactMode: '',
        },
        expectedStdoutLine: '--effort xhigh\n',
      },
      {
        situation:
          'only defaultLlmAutocompactMode is set to auto, as in every fleet project config file, so --effort falls back to xhigh and --autocompact auto is written',
        configuredLlmLaunchFields: {
          defaultLlmAutocompactMode: 'auto',
        },
        expectedStdoutLine: '--effort xhigh --autocompact auto\n',
      },
    ])(
      'should write exactly one launch flags line to stdout when $situation',
      async ({ configuredLlmLaunchFields, expectedStdoutLine }) => {
        writeConfig({
          ...defaultConfig,
          ...configuredLlmLaunchFields,
        });

        const stdoutSpy = jest
          .spyOn(process.stdout, 'write')
          .mockImplementation(() => true);

        await program.parseAsync([
          'node',
          'test',
          'selectLlmLaunchFlags',
          '--configFilePath',
          configFilePath,
        ]);

        expect(stdoutSpy).toHaveBeenCalledWith(expectedStdoutLine);
        expect(stdoutSpy).toHaveBeenCalledTimes(1);

        stdoutSpy.mockRestore();
      },
    );
  });

  describe('checkIssueReviewReadiness', () => {
    it('should appear in the CLI help output', () => {
      const helpText = program.helpInformation();
      expect(helpText).toContain('checkIssueReviewReadiness');
    });

    it('should write reviewReady=true JSON to stdout when the use case reports zero rejections', async () => {
      const mockRun = jest
        .fn()
        .mockResolvedValue({ reviewReady: true, rejections: [] });
      const MockedCheckUseCase = jest.mocked(CheckIssueReviewReadinessUseCase);

      MockedCheckUseCase.mockImplementation(function (
        this: CheckIssueReviewReadinessUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      await program.parseAsync([
        'node',
        'test',
        'checkIssueReviewReadiness',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(mockRun).toHaveBeenCalledWith({
        issueUrl: 'https://github.com/test/repo/issues/1',
        allowedIssueAuthors: null,
        labelsAsLlmAgentName: null,
        labelsNotRequiringPullRequest: null,
        developerAgentNames: null,
        defaultAgentName: 'agent1',
      });
      expect(stdoutSpy).toHaveBeenCalledWith(
        `${JSON.stringify({ reviewReady: true, rejections: [] })}\n`,
      );

      stdoutSpy.mockRestore();
    });

    it('should write reviewReady=false JSON with rejections to stdout when the use case reports rejections', async () => {
      const rejections = [
        {
          type: 'ANY_CI_JOB_FAILED_OR_IN_PROGRESS',
          detail:
            'ANY_CI_JOB_FAILED_OR_IN_PROGRESS: https://github.com/test/repo/pull/1',
        },
      ];
      const mockRun = jest
        .fn()
        .mockResolvedValue({ reviewReady: false, rejections });
      const MockedCheckUseCase = jest.mocked(CheckIssueReviewReadinessUseCase);

      MockedCheckUseCase.mockImplementation(function (
        this: CheckIssueReviewReadinessUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      await program.parseAsync([
        'node',
        'test',
        'checkIssueReviewReadiness',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(stdoutSpy).toHaveBeenCalledWith(
        `${JSON.stringify({ reviewReady: false, rejections })}\n`,
      );

      stdoutSpy.mockRestore();
    });

    it('should work without --projectUrl when config has no projectUrl', async () => {
      const configMissing = {};
      writeConfig(configMissing);

      const mockRun = jest
        .fn()
        .mockResolvedValue({ reviewReady: true, rejections: [] });
      const MockedCheckUseCase = jest.mocked(CheckIssueReviewReadinessUseCase);

      MockedCheckUseCase.mockImplementation(function (
        this: CheckIssueReviewReadinessUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      await program.parseAsync([
        'node',
        'test',
        'checkIssueReviewReadiness',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(mockRun).toHaveBeenCalledWith({
        issueUrl: 'https://github.com/test/repo/issues/1',
        allowedIssueAuthors: null,
        labelsAsLlmAgentName: null,
        labelsNotRequiringPullRequest: null,
        developerAgentNames: null,
        defaultAgentName: null,
      });

      stdoutSpy.mockRestore();
    });

    it('should exit with error when GH_TOKEN is missing', async () => {
      delete process.env.GH_TOKEN;
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'checkIssueReviewReadiness',
          '--configFilePath',
          configFilePath,
          '--issueUrl',
          'https://github.com/test/repo/issues/1',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'GH_TOKEN environment variable is required',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('sets TDPM_ERROR_REPORT_REPOSITORY from fleet config via env var for checkIssueReviewReadiness', async () => {
      const fleetConfigPath = path.join(tmpDir, 'fleet-check.config.yaml');
      fs.writeFileSync(
        fleetConfigPath,
        'errorReportingRepository: fleet-owner/fleet-repo\n',
      );
      const originalFleetConfig = process.env.TDPM_FLEET_CONFIG;
      const originalErrRepo = process.env.TDPM_ERROR_REPORT_REPOSITORY;
      process.env.TDPM_FLEET_CONFIG = fleetConfigPath;
      writeConfig({
        ...defaultConfig,
        errorReportingRepository: 'project-owner/project-repo',
      });

      const mockRun = jest
        .fn()
        .mockResolvedValue({ reviewReady: true, rejections: [] });
      jest
        .mocked(CheckIssueReviewReadinessUseCase)
        .mockImplementation(function (this: CheckIssueReviewReadinessUseCase) {
          this.run = mockRun;
          return this;
        });

      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      await program.parseAsync([
        'node',
        'test',
        'checkIssueReviewReadiness',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(process.env.TDPM_ERROR_REPORT_REPOSITORY).toBe(
        'fleet-owner/fleet-repo',
      );
      process.env.TDPM_FLEET_CONFIG = originalFleetConfig;
      process.env.TDPM_ERROR_REPORT_REPOSITORY = originalErrRepo ?? '';
      stdoutSpy.mockRestore();
      fs.unlinkSync(fleetConfigPath);
    });

    it('preserves shell-set TDPM_ERROR_REPORT_REPOSITORY when no config provides errorReportingRepository in checkIssueReviewReadiness', async () => {
      const originalErrRepo = process.env.TDPM_ERROR_REPORT_REPOSITORY;
      process.env.TDPM_ERROR_REPORT_REPOSITORY = 'shell-set-value';
      process.env.TDPM_FLEET_CONFIG = '';
      writeConfig(defaultConfig);

      const mockRun = jest
        .fn()
        .mockResolvedValue({ reviewReady: true, rejections: [] });
      jest
        .mocked(CheckIssueReviewReadinessUseCase)
        .mockImplementation(function (this: CheckIssueReviewReadinessUseCase) {
          this.run = mockRun;
          return this;
        });

      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      await program.parseAsync([
        'node',
        'test',
        'checkIssueReviewReadiness',
        '--configFilePath',
        configFilePath,
        '--issueUrl',
        'https://github.com/test/repo/issues/1',
      ]);

      expect(process.env.TDPM_ERROR_REPORT_REPOSITORY).toBe('shell-set-value');
      process.env.TDPM_ERROR_REPORT_REPOSITORY = originalErrRepo ?? '';
      stdoutSpy.mockRestore();
    });

    describe('fleet config validation', () => {
      it('reports an error and exits without calling handleFatalError when errorReportingRepository in fleet config is invalid', async () => {
        const fleetConfigFilePath = path.join(
          tmpDir,
          'fleet-check-error-repo-invalid.config.yaml',
        );
        fs.writeFileSync(
          fleetConfigFilePath,
          YAML.stringify({ errorReportingRepository: 123 }),
        );
        const mockRun = jest
          .fn()
          .mockResolvedValue({ reviewReady: true, rejections: [] });
        jest
          .mocked(CheckIssueReviewReadinessUseCase)
          .mockImplementation(function (
            this: CheckIssueReviewReadinessUseCase,
          ) {
            this.run = mockRun;
            return this;
          });
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(
            jest.fn<never, Parameters<typeof process.exit>>(),
          );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const handleFatalError = jest.fn();
        const originalFleetConfig = process.env.TDPM_FLEET_CONFIG;
        process.env.TDPM_FLEET_CONFIG = fleetConfigFilePath;

        try {
          await runCliProgram(
            [
              'node',
              'test',
              'checkIssueReviewReadiness',
              '--configFilePath',
              configFilePath,
              '--issueUrl',
              'https://github.com/test/repo/issues/1',
            ],
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(processExitSpy).toHaveBeenCalledWith(1);
          const errorOutput = consoleErrorSpy.mock.calls
            .flat()
            .map(String)
            .join('');
          expect(errorOutput).toContain('errorReportingRepository');
          expect(mockRun).not.toHaveBeenCalled();
        } finally {
          processExitSpy.mockRestore();
          consoleErrorSpy.mockRestore();
          process.env.TDPM_FLEET_CONFIG = originalFleetConfig;
          if (fs.existsSync(fleetConfigFilePath)) {
            fs.unlinkSync(fleetConfigFilePath);
          }
        }
      });

      it('proceeds normally when errorReportingRepository in fleet config is valid', async () => {
        const fleetConfigFilePath = path.join(
          tmpDir,
          'fleet-check-error-repo-valid.config.yaml',
        );
        fs.writeFileSync(
          fleetConfigFilePath,
          YAML.stringify({
            errorReportingRepository: 'fleet-owner/fleet-repo',
          }),
        );
        const mockRun = jest
          .fn()
          .mockResolvedValue({ reviewReady: true, rejections: [] });
        jest
          .mocked(CheckIssueReviewReadinessUseCase)
          .mockImplementation(function (
            this: CheckIssueReviewReadinessUseCase,
          ) {
            this.run = mockRun;
            return this;
          });
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(
            jest.fn<never, Parameters<typeof process.exit>>(),
          );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const stdoutSpy = jest
          .spyOn(process.stdout, 'write')
          .mockImplementation(() => true);
        const handleFatalError = jest.fn();
        const originalFleetConfig = process.env.TDPM_FLEET_CONFIG;
        process.env.TDPM_FLEET_CONFIG = fleetConfigFilePath;

        try {
          await runCliProgram(
            [
              'node',
              'test',
              'checkIssueReviewReadiness',
              '--configFilePath',
              configFilePath,
              '--issueUrl',
              'https://github.com/test/repo/issues/1',
            ],
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(processExitSpy).not.toHaveBeenCalled();
          expect(consoleErrorSpy).not.toHaveBeenCalled();
          expect(mockRun).toHaveBeenCalled();
        } finally {
          processExitSpy.mockRestore();
          consoleErrorSpy.mockRestore();
          stdoutSpy.mockRestore();
          process.env.TDPM_FLEET_CONFIG = originalFleetConfig;
          if (fs.existsSync(fleetConfigFilePath)) {
            fs.unlinkSync(fleetConfigFilePath);
          }
        }
      });
    });
  });

  describe('README read failure in CLI entry points', () => {
    const readmeReadFailureMessage = /^GraphQL request failed: HTTP 503$/;

    const mockReadmeReadFailure = (): void => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(new Response('', { status: 503 }));
    };

    it('fails startDaemon without starting the preparation when the README read fails', async () => {
      mockReadmeReadFailure();
      const mockRun = jest.fn();
      const MockedStartPreparationUseCase = jest.mocked(
        StartPreparationUseCase,
      );
      MockedStartPreparationUseCase.mockImplementation(function (
        this: StartPreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'startDaemon',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow(readmeReadFailureMessage);

      expect(MockedStartPreparationUseCase).not.toHaveBeenCalled();
      expect(mockRun).not.toHaveBeenCalled();
    });

    it('fails notifyFinishedIssuePreparation without notifying when the README read fails', async () => {
      mockReadmeReadFailure();
      const mockRun = jest.fn();
      const MockedNotifyFinishedUseCase = jest.mocked(
        NotifyFinishedIssuePreparationUseCase,
      );
      MockedNotifyFinishedUseCase.mockImplementation(function (
        this: NotifyFinishedIssuePreparationUseCase,
      ) {
        this.run = mockRun;
        return this;
      });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'notifyFinishedIssuePreparation',
          '--configFilePath',
          configFilePath,
          '--issueUrl',
          'https://github.com/test/repo/issues/1',
        ]),
      ).rejects.toThrow(readmeReadFailureMessage);

      expect(MockedNotifyFinishedUseCase).not.toHaveBeenCalled();
      expect(mockRun).not.toHaveBeenCalled();
    });

    it('fails checkIssueReviewReadiness without checking readiness when the README read fails', async () => {
      mockReadmeReadFailure();
      const mockRun = jest.fn();
      const MockedCheckUseCase = jest.mocked(CheckIssueReviewReadinessUseCase);
      MockedCheckUseCase.mockImplementation(function (
        this: CheckIssueReviewReadinessUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      try {
        await expect(
          program.parseAsync([
            'node',
            'test',
            'checkIssueReviewReadiness',
            '--configFilePath',
            configFilePath,
            '--issueUrl',
            'https://github.com/test/repo/issues/1',
          ]),
        ).rejects.toThrow(readmeReadFailureMessage);

        expect(MockedCheckUseCase).not.toHaveBeenCalled();
        expect(mockRun).not.toHaveBeenCalled();
        expect(stdoutSpy).not.toHaveBeenCalled();
      } finally {
        stdoutSpy.mockRestore();
      }
    });

    it('fails countInTmuxByHumanSessionsPerToken without listing issues or writing counts when the README read fails', async () => {
      mockReadmeReadFailure();
      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      try {
        await expect(
          program.parseAsync([
            'node',
            'test',
            'countInTmuxByHumanSessionsPerToken',
            '--configFilePath',
            configFilePath,
          ]),
        ).rejects.toThrow(readmeReadFailureMessage);

        expect(ApiV3CheerioRestIssueRepository).not.toHaveBeenCalled();
        expect(stdoutSpy).not.toHaveBeenCalled();
      } finally {
        stdoutSpy.mockRestore();
      }
    });
  });

  describe('removePullRequestProjectItems', () => {
    it('should appear in the CLI help output', () => {
      const helpText = program.helpInformation();
      expect(helpText).toContain('removePullRequestProjectItems');
    });

    it('writes the backup file with the findPullRequestItems result before calling removeItems, and calls removeItems with the exact array findPullRequestItems resolved to', async () => {
      const backupRecords: PullRequestProjectItemBackupRecord[] = [
        {
          itemId: 'ITEM_PR_1',
          url: 'https://github.com/owner/repo/pull/1',
          statusValue: 'In Progress',
          storyValue: 'story-a',
        },
        {
          itemId: 'ITEM_PR_2',
          url: 'https://github.com/owner/repo/pull/2',
          statusValue: null,
          storyValue: null,
        },
      ];
      const mockFindPullRequestItems = jest
        .fn()
        .mockResolvedValue(backupRecords);
      const mockRemoveItems = jest
        .fn()
        .mockResolvedValue({ succeededUrls: [], failures: [] });

      jest
        .mocked(PullRequestProjectItemRemoveUseCase)
        .mockImplementation(function (
          this: PullRequestProjectItemRemoveUseCase,
        ) {
          this.findPullRequestItems = mockFindPullRequestItems;
          this.removeItems = mockRemoveItems;
          return this;
        });

      await program.parseAsync([
        'node',
        'test',
        'removePullRequestProjectItems',
        '--projectId',
        'PVT_test123',
        '--backupFilePath',
        '/tmp/whatever.json',
      ]);

      expect(mockFindPullRequestItems).toHaveBeenCalledWith('PVT_test123');
      expect(mockLocalStorageRepositoryWrite).toHaveBeenCalledTimes(1);
      const [writtenPath, writtenContent] =
        mockLocalStorageRepositoryWrite.mock.calls[0];
      expect(writtenPath).toBe('/tmp/whatever.json');
      expect(JSON.parse(writtenContent)).toEqual(backupRecords);

      expect(mockRemoveItems).toHaveBeenCalledWith(
        'PVT_test123',
        backupRecords,
      );

      const writeCallOrder =
        mockLocalStorageRepositoryWrite.mock.invocationCallOrder[0];
      const removeItemsCallOrder = mockRemoveItems.mock.invocationCallOrder[0];
      expect(writeCallOrder).toBeLessThan(removeItemsCallOrder);
    });

    it('should exit with error when GH_TOKEN is missing, and never construct or call the use case', async () => {
      delete process.env.GH_TOKEN;
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'removePullRequestProjectItems',
          '--projectId',
          'PVT_test123',
          '--backupFilePath',
          '/tmp/whatever.json',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'GH_TOKEN environment variable is required',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);
      expect(PullRequestProjectItemRemoveUseCase).not.toHaveBeenCalled();
      expect(mockLocalStorageRepositoryWrite).not.toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });
  });

  describe('serveWeb', () => {
    it('should appear in the CLI help output', () => {
      const helpText = program.helpInformation();
      expect(helpText).toContain('serveWeb');
    });

    it('should start the server on the default port 9980 when --port is omitted', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();
      const actualFsModule: typeof fs = jest.requireActual('fs');
      const expectedUiDistIndexHtmlPath = path.join(
        __dirname,
        '..',
        'console',
        'ui-dist',
        'index.html',
      );
      jest
        .mocked(fs.existsSync)
        .mockImplementation((checkedPath) =>
          checkedPath === expectedUiDistIndexHtmlPath
            ? true
            : actualFsModule.existsSync(checkedPath),
        );

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme,globex',
      ]);

      expect(mockStartWebServer).toHaveBeenCalledTimes(1);
      const callArg = mockStartWebServer.mock.calls[0][0];
      expect(callArg.port).toBe(9980);
      expect(callArg.accessToken).toBe('config-token');
      expect(callArg.consoleDataOutputDir).toBeNull();
      expect(callArg.dashboardProjectNames).toEqual(['acme', 'globex']);
      expect(callArg.uiDistDir).toBe(
        path.join(__dirname, '..', 'console', 'ui-dist'),
      );
      expect(fs.existsSync(path.join(callArg.uiDistDir, 'index.html'))).toBe(
        true,
      );

      jest.mocked(fs.existsSync).mockImplementation(actualFsModule.existsSync);
      logSpy.mockRestore();
    });

    it('registers stop signal handling for the started server', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const actualFsModule: typeof fs = jest.requireActual('fs');
      const expectedUiDistIndexHtmlPath = path.join(
        __dirname,
        '..',
        'console',
        'ui-dist',
        'index.html',
      );
      jest
        .mocked(fs.existsSync)
        .mockImplementation((checkedPath) =>
          checkedPath === expectedUiDistIndexHtmlPath
            ? true
            : actualFsModule.existsSync(checkedPath),
        );

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme,globex',
      ]);

      expect(mockRegisterConsoleStopSignalHandlers).toHaveBeenCalledTimes(1);
      const registration =
        mockRegisterConsoleStopSignalHandlers.mock.calls[0][0];
      expect(registration.processHandle).toBe(process);
      expect(typeof registration.drain).toBe('function');
      await registration.drain();
      expect(mockDrainWebServer).toHaveBeenCalledWith(
        expect.objectContaining<{ close: unknown }>({
          close: expect.any(Function),
        }),
        { timeoutMs: 60000 },
      );

      jest.mocked(fs.existsSync).mockImplementation(actualFsModule.existsSync);
    });

    it.each([
      {
        name: 'passes a previous token that expires within 7 days',
        expiresAt: (): string =>
          new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        expectedWarning: null,
        expectedPreviousAccessToken: (expiresAt: string) => ({
          token: 'previous-config-token',
          expiresAt: new Date(expiresAt),
        }),
      },
      {
        name: 'warns and omits a previous token that expires more than 7 days ahead',
        expiresAt: (): string =>
          new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString(),
        expectedWarning:
          'previousConsoleAccessTokenExpiresAt must be no more than 7 days ahead of startup.',
        expectedPreviousAccessToken: () => null,
      },
    ])(
      '$name',
      async ({ expiresAt, expectedWarning, expectedPreviousAccessToken }) => {
        const previousExpiresAt = expiresAt();
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => {});

        try {
          writeConfig({
            ...defaultConfig,
            consoleAccessToken: 'config-token',
            previousConsoleAccessToken: 'previous-config-token',
            previousConsoleAccessTokenExpiresAt: previousExpiresAt,
          });

          await program.parseAsync([
            'node',
            'test',
            'serveWeb',
            '--configFilePath',
            configFilePath,
            '--dashboardProjectNames',
            'acme',
          ]);

          expect(consoleWarnSpy).toHaveBeenCalledTimes(
            expectedWarning === null ? 0 : 1,
          );
          if (expectedWarning !== null) {
            expect(consoleWarnSpy).toHaveBeenCalledWith(expectedWarning);
          }
          expect(
            mockStartWebServer.mock.calls[0]?.[0].previousAccessToken,
          ).toEqual(expectedPreviousAccessToken(previousExpiresAt));
        } finally {
          consoleWarnSpy.mockRestore();
        }
      },
    );

    it('should treat a repository owned by the configured project as configured when consoleProjects is omitted', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme',
        '--enableConsoleV2IssueOperations',
      ]);

      const callArg = mockStartWebServer.mock.calls[0][0];
      expect(callArg.isRepositoryConfigured?.('test', 'some-repo')).toBe(true);
      expect(callArg.isRepositoryConfigured?.('stranger', 'some-repo')).toBe(
        false,
      );
    });

    it('should keep console v2 issue operation writes opt-in', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme',
      ]);

      expect(
        mockStartWebServer.mock.calls[0][0].isRepositoryConfigured,
      ).toBeDefined();
      expect(
        mockStartWebServer.mock.calls[0][0].issueAttachmentRepository,
      ).toBeDefined();
      expect(
        Reflect.get(
          mockStartWebServer.mock.calls[0][0],
          'enableConsoleV2IssueOperations',
        ),
      ).toBe(false);

      mockStartWebServer.mockClear();

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme',
        '--enableConsoleV2IssueOperations',
      ]);

      expect(
        mockStartWebServer.mock.calls[0][0].isRepositoryConfigured,
      ).toBeDefined();
      expect(
        mockStartWebServer.mock.calls[0][0].issueAttachmentRepository,
      ).toBeDefined();
      expect(
        Reflect.get(
          mockStartWebServer.mock.calls[0][0],
          'enableConsoleV2IssueOperations',
        ),
      ).toBe(true);
    });

    it('should exit with error when --dashboardProjectNames is omitted', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '--dashboardProjectNames must list at least one project name',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);
      expect(mockStartWebServer).not.toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should start the console when two --dashboardProjectNames share their first two characters', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme,acmelabs',
      ]);

      expect(processExitSpy).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(mockStartWebServer).toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should validate --dashboardProjectNames before constructing the GitHub repositories', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      jest.mocked(GraphqlProjectRepository).mockClear();
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(jest.mocked(GraphqlProjectRepository)).not.toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should use the provided --port and --consoleDataOutputDir', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--port',
        '12345',
        '--consoleDataOutputDir',
        '/tmp/console-data',
        '--dashboardProjectNames',
        'acme,globex',
      ]);

      const callArg = mockStartWebServer.mock.calls[0][0];
      expect(callArg.port).toBe(12345);
      expect(callArg.consoleDataOutputDir).toBe('/tmp/console-data');

      logSpy.mockRestore();
    });

    it('should exit with error when consoleAccessToken is missing from config', async () => {
      writeConfig(defaultConfig);
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'consoleAccessToken is required. Provide it via the config file.',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error for an invalid --port value', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
          '--port',
          'not-a-number',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should pass HTTPS and ACME options to the web server', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--port',
        '12345',
        '--httpsPort',
        '8443',
        '--acmeIpAddress',
        '127.0.0.1',
        '--acmeDataDirectory',
        '/var/cache/tdpm/acme',
        '--acmeServerUrl',
        'https://acme-staging-v02.api.letsencrypt.org/directory',
        '--dashboardProjectNames',
        'acme',
      ]);

      expect(mockStartWebServer.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          port: 12345,
          httpsPort: 8443,
          acmeIpAddress: '127.0.0.1',
          acmeDataDirectory: '/var/cache/tdpm/acme',
          acmeServerUrl:
            'https://acme-staging-v02.api.letsencrypt.org/directory',
        }),
      );
      logSpy.mockRestore();
    });

    it('should use the staging ACME server and cache ACME directory by default', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--httpsPort',
        '8443',
        '--acmeIpAddress',
        '127.0.0.1',
        '--dashboardProjectNames',
        'acme',
      ]);

      expect(mockStartWebServer.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          acmeDataDirectory: path.join(cacheHomeDir, 'tdpm', 'acme'),
          acmeServerUrl:
            'https://acme-staging-v02.api.letsencrypt.org/directory',
        }),
      );
      logSpy.mockRestore();
    });

    it('should pass an explicitly selected production ACME server through', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--httpsPort',
        '8443',
        '--acmeIpAddress',
        '127.0.0.1',
        '--acmeServerUrl',
        LETS_ENCRYPT_PRODUCTION_DIRECTORY_URL,
        '--dashboardProjectNames',
        'acme',
      ]);

      expect(mockStartWebServer.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          acmeServerUrl: LETS_ENCRYPT_PRODUCTION_DIRECTORY_URL,
        }),
      );
      logSpy.mockRestore();
    });

    it('should reject exactly one HTTPS option and name both options', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
          '--httpsPort',
          '8443',
          '--dashboardProjectNames',
          'acme',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('--httpsPort'),
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('--acmeIpAddress'),
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);
      expect(mockStartWebServer).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it.each([
      { option: '--httpsPort', value: '0' },
      { option: '--httpsPort', value: '65536' },
      { option: '--httpsPort', value: 'not-a-port' },
      { option: '--acmeIpAddress', value: '127.0.0.999' },
      { option: '--acmeIpAddress', value: '01.2.3.4' },
    ])(
      'should reject invalid $option value $value',
      async ({ option, value }) => {
        writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation();
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(() => {
            throw new Error('process.exit called');
          });

        await expect(
          program.parseAsync([
            'node',
            'test',
            'serveWeb',
            '--configFilePath',
            configFilePath,
            option,
            value,
            '--dashboardProjectNames',
            'acme',
          ]),
        ).rejects.toThrow('process.exit called');
        expect(processExitSpy).toHaveBeenCalledWith(1);
        expect(mockStartWebServer).not.toHaveBeenCalled();
        consoleErrorSpy.mockRestore();
        processExitSpy.mockRestore();
      },
    );

    it.each(['0x1F', '1e3', '443abc', ' 443', '0', '65536', '1.5'])(
      'should reject malformed HTTPS port value %s',
      async (value) => {
        writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation();
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(() => {
            throw new Error('process.exit called');
          });

        await expect(
          program.parseAsync([
            'node',
            'test',
            'serveWeb',
            '--configFilePath',
            configFilePath,
            '--httpsPort',
            value,
            '--acmeIpAddress',
            '127.0.0.1',
            '--dashboardProjectNames',
            'acme',
          ]),
        ).rejects.toThrow('process.exit called');
        expect(processExitSpy).toHaveBeenCalledWith(1);
        expect(mockStartWebServer).not.toHaveBeenCalled();
        consoleErrorSpy.mockRestore();
        processExitSpy.mockRestore();
      },
    );

    it('should reject equal HTTP and HTTPS ports and name both options', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
          '--port',
          '9981',
          '--httpsPort',
          '9981',
          '--acmeIpAddress',
          '127.0.0.1',
          '--dashboardProjectNames',
          'acme',
        ]),
      ).rejects.toThrow('process.exit called');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('--port'),
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('--httpsPort'),
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);
      expect(mockStartWebServer).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should inject the resolved project and issue repository into the server', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme,globex',
      ]);

      const callArg = mockStartWebServer.mock.calls[0][0];
      expect(callArg.issueRepository).not.toBeNull();
      expect(callArg.issueTitleStateCache).not.toBeNull();

      const resolveProject = callArg.resolveProject;
      if (resolveProject === null || resolveProject === undefined) {
        throw new Error('resolveProject was not injected');
      }
      const binding = await resolveProject('test-project');
      expect(binding).not.toBeNull();
      expect(binding?.pjcode).toBe('test-project');
      expect(binding?.project.name).toBe('test-project');

      const unknownBinding = await resolveProject('not-configured');
      expect(unknownBinding).toBeNull();

      logSpy.mockRestore();
    });

    it('should exit with error when GH_TOKEN is missing', async () => {
      delete process.env.GH_TOKEN;
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'GH_TOKEN environment variable is required',
      );

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('should exit with error when projectUrl is missing from config', async () => {
      writeConfig({
        defaultAgentName: 'agent1',
        projectName: 'test-project',
        consoleAccessToken: 'config-token',
      });
      mockFetchReturningReadme(null);
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'serveWeb',
          '--configFilePath',
          configFilePath,
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'projectUrl is required. Provide it via the config file or project README.',
      );

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });
  });

  describe('serveWeb console read issue repository resolver wiring', () => {
    const actualMintReadOnlyTokensFromKeyPaths = jest.requireActual<
      typeof import('./githubAppTokenMinter')
    >('./githubAppTokenMinter').mintReadOnlyTokensFromKeyPaths;
    const runServeWebWithConfig = async (
      config: Record<string, unknown>,
    ): Promise<void> => {
      writeConfig({
        ...defaultConfig,
        consoleAccessToken: 'config-token',
        ...config,
      });
      await program.parseAsync([
        'node',
        'test',
        'serveWeb',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme,globex',
      ]);
    };

    let consoleLogSpy: jest.SpyInstance;

    beforeEach(() => {
      consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
      jest
        .mocked(mintReadOnlyTokensFromKeyPaths)
        .mockResolvedValue(['app-token']);
    });

    afterEach(() => {
      jest
        .mocked(mintReadOnlyTokensFromKeyPaths)
        .mockImplementation(actualMintReadOnlyTokensFromKeyPaths);
      consoleLogSpy.mockRestore();
    });

    it('should pass the per-project consoleGithubAppPrivateKeyPaths and a repository owner to project key resolver to the console read issue repository resolver', async () => {
      await runServeWebWithConfig({
        consoleProjects: {
          acme: 'https://github.com/orgs/acme-org/projects/1',
          globex: 'https://github.com/users/globex-user/projects/2',
        },
        consoleGithubTokens: {
          acme: 'acme-project-token',
          globex: 'globex-project-token',
        },
        consoleGithubAppPrivateKeyPaths: {
          acme: ['/nonexistent/acme-app.pem'],
        },
      });

      expect(mockStartWebServer).toHaveBeenCalledTimes(1);
      expect(
        jest.mocked(buildReadIssueRepositoryResolver),
      ).toHaveBeenCalledTimes(1);
      const [
        appPrivateKeyPathsByProject,
        ,
        ,
        ,
        resolveProjectKeyForRepositoryOwner,
      ] = jest.mocked(buildReadIssueRepositoryResolver).mock.calls[0];
      expect(appPrivateKeyPathsByProject).toEqual({
        acme: ['/nonexistent/acme-app.pem'],
      });
      expect(resolveProjectKeyForRepositoryOwner).toEqual(expect.any(Function));
      const repositoryOwnerToExpectedProjectKey: {
        repositoryOwner: string;
        expectedProjectKey: string | null;
      }[] = [
        { repositoryOwner: 'acme-org', expectedProjectKey: 'acme' },
        { repositoryOwner: 'ACME-ORG', expectedProjectKey: 'acme' },
        { repositoryOwner: 'globex-user', expectedProjectKey: 'globex' },
        { repositoryOwner: 'someone-else', expectedProjectKey: null },
      ];
      expect(
        repositoryOwnerToExpectedProjectKey.map(({ repositoryOwner }) => ({
          repositoryOwner,
          expectedProjectKey:
            resolveProjectKeyForRepositoryOwner(repositoryOwner),
        })),
      ).toEqual(repositoryOwnerToExpectedProjectKey);
    });

    it('should pass the raw repository resolvers to the V2 web server', async () => {
      const rawIssueRepository = mock<IssueRepository>();
      const rawResolveIssueRepository = jest.fn<IssueRepository, [string]>(
        () => rawIssueRepository,
      );
      jest
        .mocked(buildReadIssueRepositoryResolver)
        .mockResolvedValueOnce(rawResolveIssueRepository);

      await runServeWebWithConfig({});

      const callArg = mockStartWebServer.mock.calls[0][0];
      expect(callArg.resolveUnqueuedIssueRepository).toBe(
        rawResolveIssueRepository,
      );
      expect(callArg.resolveUnqueuedIssueRepository).not.toBe(
        callArg.resolveIssueRepository,
      );
      expect(callArg.resolveUnqueuedProjectRepository).toEqual(
        expect.any(Function),
      );
      expect(callArg.resolveUnqueuedProjectRepository).not.toBe(
        callArg.resolveProjectRepository,
      );
    });

    it('should pass no app private key paths to the console read issue repository resolver when only the top-level githubAppPrivateKeyPaths is set', async () => {
      await runServeWebWithConfig({
        githubAppPrivateKeyPaths: ['/nonexistent/app.pem'],
      });

      expect(mockStartWebServer).toHaveBeenCalledTimes(1);
      expect(
        jest.mocked(buildReadIssueRepositoryResolver),
      ).toHaveBeenCalledTimes(1);
      expect(
        jest.mocked(buildReadIssueRepositoryResolver).mock.calls[0][0],
      ).toBeUndefined();
    });

    it('should pass no app private key paths to the console read issue repository resolver when consoleGithubAppPrivateKeyPaths is a list beside a top-level githubAppPrivateKeyPaths', async () => {
      await runServeWebWithConfig({
        githubAppPrivateKeyPaths: ['/nonexistent/app.pem'],
        consoleGithubAppPrivateKeyPaths: ['/nonexistent/console-app.pem'],
      });

      expect(mockStartWebServer).toHaveBeenCalledTimes(1);
      expect(
        jest.mocked(buildReadIssueRepositoryResolver),
      ).toHaveBeenCalledTimes(1);
      expect(
        jest.mocked(buildReadIssueRepositoryResolver).mock.calls[0][0],
      ).toBeUndefined();
    });
  });

  describe('serveConsole (deprecated alias)', () => {
    it('should appear in the CLI help output', () => {
      const helpText = program.helpInformation();
      expect(helpText).toContain('serveConsole');
    });

    it('should route to the same handler as serveWeb on the default port 9980', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      await program.parseAsync([
        'node',
        'test',
        'serveConsole',
        '--configFilePath',
        configFilePath,
        '--dashboardProjectNames',
        'acme,globex',
      ]);

      expect(mockStartWebServer).toHaveBeenCalledTimes(1);
      const callArg = mockStartWebServer.mock.calls[0][0];
      expect(callArg.port).toBe(9980);
      expect(callArg.accessToken).toBe('config-token');
      expect(callArg.consoleDataOutputDir).toBeNull();
      expect(callArg.uiDistDir).toBe(
        path.join(__dirname, '..', 'console', 'ui-dist'),
      );

      logSpy.mockRestore();
    });

    it('should use the provided --port and --consoleDataOutputDir', async () => {
      writeConfig({ ...defaultConfig, consoleAccessToken: 'config-token' });
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      await program.parseAsync([
        'node',
        'test',
        'serveConsole',
        '--configFilePath',
        configFilePath,
        '--port',
        '12345',
        '--consoleDataOutputDir',
        '/tmp/console-data',
        '--dashboardProjectNames',
        'acme,globex',
      ]);

      const callArg = mockStartWebServer.mock.calls[0][0];
      expect(callArg.port).toBe(12345);
      expect(callArg.consoleDataOutputDir).toBe('/tmp/console-data');

      logSpy.mockRestore();
    });
  });

  describe('killTmuxSession', () => {
    it('reaches the real repository command sequence to kill a named session via --session', async () => {
      const actualFs = jest.requireActual<typeof fs>('fs');
      jest.mocked(fs.readFileSync).mockImplementation((filePath, options) => {
        if (
          filePath === '/proc/91001/cgroup' ||
          filePath === '/proc/91002/cgroup'
        )
          return '0::/user.slice/user-1000.slice/user@1000.service/app.slice/cl-https---github-com-owner-repo-issues-9.scope\n';
        if (typeof filePath === 'string' && filePath.startsWith('/proc/'))
          throw new Error(
            'Unexpected real process read in constructed session fixture',
          );
        return actualFs.readFileSync(filePath, options);
      });
      mockRunCommand.mockImplementation(async (program, args) => {
        if (program === 'tmux' && args[0] === 'list-panes')
          return {
            stdout: '91001 https_//github_com/owner/repo/issues/9\n',
            stderr: '',
            exitCode: 0,
          };
        if (program === 'ps')
          return {
            stdout:
              '91001 1 bash\n91002 91001 claude --name https://github.com/owner/repo/issues/9\n',
            stderr: '',
            exitCode: 0,
          };
        return { stdout: '', stderr: '', exitCode: 0 };
      });

      await program.parseAsync([
        'node',
        'test',
        'killTmuxSession',
        '--session',
        'https_//github_com/owner/repo/issues/9',
      ]);

      const expectedScopeUnitName =
        'cl-https---github-com-owner-repo-issues-9.scope';
      expect(mockRunCommand.mock.calls).toEqual([
        ['tmux', ['list-panes', '-a', '-F', '#{pane_pid} #{session_name}']],
        ['ps', ['-eo', 'pid=,ppid=,args=']],
        ['systemctl', ['--user', 'reset-failed', expectedScopeUnitName]],
        ['systemctl', ['--user', 'stop', expectedScopeUnitName]],
        ['systemctl', ['--user', 'reset-failed', expectedScopeUnitName]],
        [
          'tmux',
          ['kill-session', '-t', '=https_//github_com/owner/repo/issues/9'],
        ],
      ]);
    });

    it('reaches the real repository command sequence to stop its own scope via --self, without calling tmux', async () => {
      const actualFs = jest.requireActual<typeof fs>('fs');
      const readFileSyncMock = jest.mocked(fs.readFileSync);
      readFileSyncMock.mockImplementation(
        (
          filePath: Parameters<typeof fs.readFileSync>[0],
          options: Parameters<typeof fs.readFileSync>[1],
        ): ReturnType<typeof fs.readFileSync> => {
          if (filePath === '/proc/self/cgroup') {
            return '0::/user.slice/user-1000.slice/user@1000.service/app.slice/cl-current-session.scope\n';
          }
          return actualFs.readFileSync(filePath, options);
        },
      );

      await program.parseAsync(['node', 'test', 'killTmuxSession', '--self']);

      expect(mockRunCommand.mock.calls).toEqual([
        ['systemctl', ['--user', 'reset-failed', 'cl-current-session.scope']],
        ['systemctl', ['--user', 'stop', 'cl-current-session.scope']],
        ['systemctl', ['--user', 'reset-failed', 'cl-current-session.scope']],
      ]);
      expect(mockRunCommand.mock.calls.some((call) => call[0] === 'tmux')).toBe(
        false,
      );

      readFileSyncMock.mockImplementation(actualFs.readFileSync);
    });

    it('exits with an error when neither --session nor --self is provided', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync(['node', 'test', 'killTmuxSession']),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Either --session <name> or --self is required',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    it('exits with an error when both --session and --self are provided', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(
        program.parseAsync([
          'node',
          'test',
          'killTmuxSession',
          '--session',
          'some_session',
          '--self',
        ]),
      ).rejects.toThrow('process.exit called');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '--session and --self cannot be used together',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });
  });

  describe('workerRequestTextRead', () => {
    type CommandRunResult = {
      stdout: string;
      stderr: string;
      exitCode: number;
    };

    const chunkToText = (chunk: string | Uint8Array): string =>
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');

    const runWorkerRequestTextRead = async (
      commandArguments: string[],
    ): Promise<CommandRunResult> => {
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      const exitCodes: number[] = [];
      const processExitCalledError = new Error('process.exit called');
      const spies = [
        jest
          .spyOn(process.stdout, 'write')
          .mockImplementation((chunk: string | Uint8Array) => {
            stdoutChunks.push(chunkToText(chunk));
            return true;
          }),
        jest
          .spyOn(process.stderr, 'write')
          .mockImplementation((chunk: string | Uint8Array) => {
            stderrChunks.push(chunkToText(chunk));
            return true;
          }),
        jest
          .spyOn(console, 'log')
          .mockImplementation((...messages: unknown[]) => {
            stdoutChunks.push(`${format(...messages)}\n`);
          }),
        jest
          .spyOn(console, 'info')
          .mockImplementation((...messages: unknown[]) => {
            stdoutChunks.push(`${format(...messages)}\n`);
          }),
        jest
          .spyOn(console, 'error')
          .mockImplementation((...messages: unknown[]) => {
            stderrChunks.push(`${format(...messages)}\n`);
          }),
        jest
          .spyOn(console, 'warn')
          .mockImplementation((...messages: unknown[]) => {
            stderrChunks.push(`${format(...messages)}\n`);
          }),
        jest
          .spyOn(process, 'exit')
          .mockImplementation((code?: number | string | null) => {
            exitCodes.push(Number(code ?? 0));
            throw processExitCalledError;
          }),
      ];

      try {
        await program.parseAsync([
          'node',
          'test',
          'workerRequestTextRead',
          ...commandArguments,
        ]);
      } catch (error) {
        if (error !== processExitCalledError) {
          throw error;
        }
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }

      return {
        stdout: stdoutChunks.join(''),
        stderr: stderrChunks.join(''),
        exitCode: exitCodes.length === 0 ? 0 : exitCodes[0],
      };
    };

    it('prints the Take ownership text of --issueUrl and one newline to stdout, nothing to stderr, and exits 0', async () => {
      const commandRunResult = await runWorkerRequestTextRead([
        '--issueUrl',
        'https://github.com/octo/repo/issues/12',
      ]);

      expect(commandRunResult).toEqual({
        stdout: 'Take ownership of https://github.com/octo/repo/issues/12\n',
        stderr: '',
        exitCode: 0,
      });
    });

    it('prints nothing to stdout, an error naming --issueUrl to stderr, and exits non-zero when --issueUrl is missing', async () => {
      const commandRunResult = await runWorkerRequestTextRead([]);

      expect(commandRunResult.stdout).toBe('');
      expect(commandRunResult.stderr).toContain('--issueUrl');
      expect(commandRunResult.exitCode).not.toBe(0);
    });
  });

  describe('attachOrCreate', () => {
    const issueUrl = 'https://github.com/owner/repo/issues/9';
    let scopeLibPath = '';

    beforeEach(() => {
      scopeLibPath = path.join(
        os.tmpdir(),
        `test-cl-scope-lib-${Date.now()}.sh`,
      );
      fs.writeFileSync(scopeLibPath, '#!/bin/bash\n');
      process.env.CL_SCOPE_LIB_PATH = scopeLibPath;
    });

    afterEach(() => {
      if (fs.existsSync(scopeLibPath)) {
        fs.unlinkSync(scopeLibPath);
      }
      delete process.env.CL_SCOPE_LIB_PATH;
    });

    it('attaches to the registered session when registry returns a live session', async () => {
      mockRunCommand
        .mockResolvedValueOnce({ stdout: 'wq7x3mk\n', stderr: '', exitCode: 0 })
        .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });

      await program.parseAsync([
        'node',
        'test',
        'attachOrCreate',
        '--issueUrl',
        issueUrl,
      ]);

      expect(mockRunCommand.mock.calls[0]).toEqual([
        'bash',
        [scopeLibPath, 'registry-get-session', issueUrl],
      ]);
      expect(mockRunCommand.mock.calls[1]).toEqual([
        'tmux',
        ['has-session', '-t', '=wq7x3mk'],
      ]);
      expect(mockSpawnInteractive).toHaveBeenCalledWith('tmux', [
        'attach-session',
        '-t',
        '=wq7x3mk',
      ]);
    });

    it('creates a new session when no registered session is found', async () => {
      mockRunCommand.mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
      });

      await program.parseAsync([
        'node',
        'test',
        'attachOrCreate',
        '--issueUrl',
        issueUrl,
      ]);

      expect(mockSpawnInteractive).toHaveBeenCalledWith('tmux', [
        'new-session',
        '-A',
        '-s',
        issueUrl,
        'cl',
        issueUrl,
      ]);
    });

    it('creates a new session when no scope lib path is available', async () => {
      jest
        .mocked(fs.existsSync)
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(false);

      await program.parseAsync([
        'node',
        'test',
        'attachOrCreate',
        '--issueUrl',
        issueUrl,
      ]);

      expect(mockRunCommand.mock.calls).toHaveLength(1);
      expect(mockRunCommand.mock.calls[0]).toEqual([
        'ps',
        ['-eo', 'pid=,ppid=,args='],
      ]);
      expect(mockSpawnInteractive).toHaveBeenCalledWith('tmux', [
        'new-session',
        '-A',
        '-s',
        issueUrl,
        'cl',
        issueUrl,
      ]);
    });
  });

  describe('ownerCallFileAppend and ownerCallFileDelete', () => {
    const issueUrl = 'https://github.com/OWNER/REPO/issues/1';
    const otherIssueUrl = 'https://github.com/OWNER/REPO/issues/2';
    const sessionName = toTmuxSessionName(issueUrl);
    let ownerCallDataDir = '';
    let bodyFilePath = '';

    beforeEach(() => {
      ownerCallDataDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'owner-call-cli-'),
      );
      bodyFilePath = path.join(ownerCallDataDir, 'body.txt');
      fs.writeFileSync(bodyFilePath, '  the call body\n\nsecond paragraph\n');
    });

    afterEach(() => {
      fs.rmSync(ownerCallDataDir, { recursive: true, force: true });
    });

    // The in-tmux-by-human data the scheduled run writes into the same
    // directory serveWeb serves: one file per project, each listing the
    // sessions of that project by their raw issue url.
    type InTmuxByHumanProjectData = {
      projectCode: string;
      sessionIssueUrls: string[];
    };

    const writeInTmuxByHumanData = (
      projects: InTmuxByHumanProjectData[],
    ): void => {
      for (const project of projects) {
        fs.writeFileSync(
          path.join(ownerCallDataDir, `${project.projectCode}.v4.json`),
          `${JSON.stringify({
            version: 4,
            overviewUrl: 'https://github.com/orgs/OWNER/projects/1',
            tdpmConsoleUrl: 'http://localhost/projects/code',
            newIssueUrl: 'https://github.com/OWNER/REPO/issues/new',
            groups: [
              {
                story: 'a story',
                sessions: project.sessionIssueUrls.map((url) => ({
                  name: url,
                  description: 'an issue title',
                })),
              },
            ],
          })}\n`,
        );
      }
    };

    const projectCodeListing = (
      projects: InTmuxByHumanProjectData[],
      url: string,
    ): string | null =>
      projects.find((project) => project.sessionIssueUrls.includes(url))
        ?.projectCode ?? null;

    const appendedFilePath = (projectCode: string | null): string =>
      path.join(
        ownerCallDataDir,
        ownerCallFileRelativePath(projectCode, sessionName),
      );

    const runAppend = (calledAt: string): Promise<unknown> =>
      program.parseAsync([
        'node',
        'test',
        'ownerCallFileAppend',
        '--session',
        sessionName,
        '--calledAt',
        calledAt,
        '--body-file',
        bodyFilePath,
        '--inTmuxDataDir',
        ownerCallDataDir,
      ]);

    it('appends the call under the directory of the project whose session list holds the session', async () => {
      const projects: InTmuxByHumanProjectData[] = [
        { projectCode: 'other', sessionIssueUrls: [otherIssueUrl] },
        { projectCode: 'umino', sessionIssueUrls: [issueUrl] },
      ];
      writeInTmuxByHumanData(projects);
      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      await runAppend('2026-08-14T04:22:28Z');

      const documents = YAML.parseAllDocuments(
        fs.readFileSync(
          appendedFilePath(projectCodeListing(projects, issueUrl)),
          'utf-8',
        ),
      );
      expect(documents).toHaveLength(1);
      expect(documents[0].toJS()).toEqual({
        sessionName,
        calledAt: '2026-08-14T04:22:28Z',
        body: '  the call body\n\nsecond paragraph\n',
      });
      expect(stdoutSpy).not.toHaveBeenCalled();

      stdoutSpy.mockRestore();
    });

    it('appends the call under NA when no project lists the session', async () => {
      const projects: InTmuxByHumanProjectData[] = [
        { projectCode: 'umino', sessionIssueUrls: [otherIssueUrl] },
      ];
      writeInTmuxByHumanData(projects);

      await runAppend('2026-08-14T04:22:28Z');

      expect(projectCodeListing(projects, issueUrl)).toBeNull();
      expect(fs.existsSync(appendedFilePath(null))).toBe(true);
    });

    it('rejects a calledAt that is not a UTC ISO-8601 timestamp with second precision', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });

      await expect(runAppend('2026-08-14 04:22:28')).rejects.toThrow(
        'process.exit called',
      );
      expect(processExitSpy).toHaveBeenCalledWith(1);
      expect(fs.existsSync(appendedFilePath(null))).toBe(false);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });

    const runDelete = (): Promise<unknown> =>
      program.parseAsync([
        'node',
        'test',
        'ownerCallFileDelete',
        '--session',
        sessionName,
        '--inTmuxDataDir',
        ownerCallDataDir,
      ]);

    it('deletes the file of the session whichever project directory holds it', async () => {
      const projects: InTmuxByHumanProjectData[] = [
        { projectCode: 'umino', sessionIssueUrls: [issueUrl] },
      ];
      writeInTmuxByHumanData(projects);
      await runAppend('2026-08-14T04:22:28Z');
      const writtenFilePath = appendedFilePath(
        projectCodeListing(projects, issueUrl),
      );
      expect(fs.existsSync(writtenFilePath)).toBe(true);

      await runDelete();

      expect(fs.existsSync(writtenFilePath)).toBe(false);
    });

    it('deletes the file left behind under the project the session has since left', async () => {
      writeInTmuxByHumanData([
        { projectCode: 'umino', sessionIssueUrls: [issueUrl] },
      ]);
      await runAppend('2026-08-14T04:22:28Z');
      writeInTmuxByHumanData([
        { projectCode: 'umino', sessionIssueUrls: [] },
        { projectCode: 'other', sessionIssueUrls: [issueUrl] },
      ]);

      await runDelete();

      expect(fs.existsSync(appendedFilePath('umino'))).toBe(false);
    });

    it('succeeds when the file to delete is already absent', async () => {
      await expect(runDelete()).resolves.toBeDefined();
    });
  });

  describe('runCliProgram', () => {
    const mockCheckUseCaseRejectingWith = (error: Error): void => {
      const MockedCheckUseCase = jest.mocked(CheckIssueReviewReadinessUseCase);
      MockedCheckUseCase.mockImplementation(function (
        this: CheckIssueReviewReadinessUseCase,
      ) {
        this.run = jest.fn().mockRejectedValue(error);
        return this;
      });
    };

    const checkIssueReviewReadinessArgv = [
      'node',
      'test',
      'checkIssueReviewReadiness',
      '--configFilePath',
      configFilePath,
      '--issueUrl',
      'https://github.com/test/repo/issues/1',
    ];

    it('should pass the rejection of an async action handler to the fatal error handler', async () => {
      const thrownError = new Error('GitHub API failure');
      mockCheckUseCaseRejectingWith(thrownError);
      const handleFatalError = jest.fn();

      await runCliProgram(checkIssueReviewReadinessArgv, handleFatalError);

      expect(handleFatalError).toHaveBeenCalledTimes(1);
      expect(handleFatalError).toHaveBeenCalledWith(thrownError);
    });

    it('should not call the fatal error handler when the async action handler succeeds', async () => {
      const mockRun = jest
        .fn()
        .mockResolvedValue({ reviewReady: true, rejections: [] });
      const MockedCheckUseCase = jest.mocked(CheckIssueReviewReadinessUseCase);

      MockedCheckUseCase.mockImplementation(function (
        this: CheckIssueReviewReadinessUseCase,
      ) {
        this.run = mockRun;
        return this;
      });
      const stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      const handleFatalError = jest.fn();

      await runCliProgram(checkIssueReviewReadinessArgv, handleFatalError);

      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(handleFatalError).not.toHaveBeenCalled();

      stdoutSpy.mockRestore();
    });
  });

  describe('reportFatalErrorAndExit', () => {
    it('should write the error to stderr and exit with code 1', () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => {
          throw new Error('process.exit called');
        });
      const thrownError = new Error('GitHub API failure');

      expect(() => reportFatalErrorAndExit(thrownError)).toThrow(
        'process.exit called',
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(thrownError);
      expect(processExitSpy).toHaveBeenCalledWith(1);

      consoleErrorSpy.mockRestore();
      processExitSpy.mockRestore();
    });
  });

  describe('selectLiveSessionOauthToken fleet config validation', () => {
    it.each([
      {
        description: 'zero (0)',
        fiveHourShareConsumedPerSessionHour: 0,
      },
      {
        description: 'negative (-0.05)',
        fiveHourShareConsumedPerSessionHour: -0.05,
      },
      {
        description: 'greater than 1 (1.5)',
        fiveHourShareConsumedPerSessionHour: 1.5,
      },
    ])(
      'calls process.exit(1) without calling handleFatalError when fiveHourShareConsumedPerSessionHour is $description',
      async ({ fiveHourShareConsumedPerSessionHour }) => {
        const fleetConfigFilePath = path.join(
          os.tmpdir(),
          `test-fleet-config-invalid-${Date.now()}.yml`,
        );
        const processExitSpy = jest
          .spyOn(process, 'exit')
          .mockImplementation(
            jest.fn<never, Parameters<typeof process.exit>>(),
          );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const stdoutWriteSpy = jest
          .spyOn(process.stdout, 'write')
          .mockImplementation(() => true);
        const handleFatalError = jest.fn();
        delete process.env['TDPM_FLEET_CONFIG'];
        delete process.env['CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH'];

        try {
          fs.writeFileSync(
            fleetConfigFilePath,
            YAML.stringify({
              liveSessionOauthTokenSelection: {
                fiveHourShareConsumedPerSessionHour,
              },
            }),
          );

          await runCliProgram(
            [
              'node',
              'test',
              'selectLiveSessionOauthToken',
              '--fleetConfigFilePath',
              fleetConfigFilePath,
            ],
            handleFatalError,
          );

          expect(handleFatalError).not.toHaveBeenCalled();
          expect(processExitSpy).toHaveBeenCalledWith(1);
          const consoleErrorOutput = consoleErrorSpy.mock.calls
            .flat()
            .map(String)
            .join('');
          expect(consoleErrorOutput).toContain(
            'fiveHourShareConsumedPerSessionHour',
          );
        } finally {
          processExitSpy.mockRestore();
          consoleErrorSpy.mockRestore();
          stdoutWriteSpy.mockRestore();
          if (fs.existsSync(fleetConfigFilePath)) {
            fs.unlinkSync(fleetConfigFilePath);
          }
        }
      },
    );

    it('calls process.exit(1) without calling handleFatalError for valid fiveHourShareConsumedPerSessionHour of 0.05 when no token list is available', async () => {
      const fleetConfigFilePath = path.join(
        os.tmpdir(),
        `test-fleet-config-valid-${Date.now()}.yml`,
      );
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const stderrWriteSpy = jest
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
      const stdoutWriteSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      const handleFatalError = jest.fn();
      delete process.env['TDPM_FLEET_CONFIG'];
      delete process.env['CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH'];

      try {
        fs.writeFileSync(
          fleetConfigFilePath,
          YAML.stringify({
            liveSessionOauthTokenSelection: {
              fiveHourShareConsumedPerSessionHour: 0.05,
            },
          }),
        );

        await runCliProgram(
          [
            'node',
            'test',
            'selectLiveSessionOauthToken',
            '--fleetConfigFilePath',
            fleetConfigFilePath,
          ],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).toHaveBeenCalledWith(1);
      } finally {
        processExitSpy.mockRestore();
        stderrWriteSpy.mockRestore();
        stdoutWriteSpy.mockRestore();
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });

    it('reports the error via console.error and runs no code after the try/catch block when fleet config is invalid and process.exit is mocked', async () => {
      const fleetConfigFilePath = path.join(
        os.tmpdir(),
        `test-fleet-config-invalid-console-error-${Date.now()}.yml`,
      );
      const processExitSpy = jest
        .spyOn(process, 'exit')
        .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const stdoutWriteSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      const handleFatalError = jest.fn();
      delete process.env['TDPM_FLEET_CONFIG'];
      delete process.env['CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH'];

      try {
        fs.writeFileSync(
          fleetConfigFilePath,
          YAML.stringify({
            liveSessionOauthTokenSelection: {
              fiveHourShareConsumedPerSessionHour: 0,
            },
          }),
        );

        await runCliProgram(
          [
            'node',
            'test',
            'selectLiveSessionOauthToken',
            '--fleetConfigFilePath',
            fleetConfigFilePath,
          ],
          handleFatalError,
        );

        expect(handleFatalError).not.toHaveBeenCalled();
        expect(processExitSpy).toHaveBeenCalledWith(1);
        const errorOutput = consoleErrorSpy.mock.calls
          .flat()
          .map(String)
          .join('');
        expect(errorOutput).toContain('fiveHourShareConsumedPerSessionHour');
        expect(
          mockLiveSessionOauthTokenSelectHandlerHandle,
        ).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        stdoutWriteSpy.mockRestore();
        if (fs.existsSync(fleetConfigFilePath)) {
          fs.unlinkSync(fleetConfigFilePath);
        }
      }
    });
  });

  describe('extractOwnerRepoFromGithubUrl', () => {
    it('extracts owner and repo from a GitHub issue URL', () => {
      expect(
        extractOwnerRepoFromGithubUrl(
          'https://github.com/HiromiShikata/test-secretary-repo/issues/4700',
        ),
      ).toEqual({ owner: 'HiromiShikata', repo: 'test-secretary-repo' });
    });

    it('extracts owner and repo from a GitHub pull request URL', () => {
      expect(
        extractOwnerRepoFromGithubUrl(
          'https://github.com/owner/my-repo/pull/123',
        ),
      ).toEqual({ owner: 'owner', repo: 'my-repo' });
    });

    it('returns null for a non-GitHub URL', () => {
      expect(
        extractOwnerRepoFromGithubUrl('https://example.com/owner/repo'),
      ).toBeNull();
    });

    it('returns null for an empty string', () => {
      expect(extractOwnerRepoFromGithubUrl('')).toBeNull();
    });
  });
});

describe('select-resumable-session command', () => {
  let workingDirectory: string;

  beforeEach(() => {
    workingDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'select-resumable-session-command-'),
    );
    jest.useFakeTimers().setSystemTime(new Date('2026-09-30T10:30:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
    fs.rmSync(workingDirectory, { force: true, recursive: true });
  });

  const sessionName =
    'https://github.com/example-org/example-repo/issues/42/developer';
  const resumableSessionId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
  const transcriptFileModificationTimeSeconds = 1790000000;

  type SelectResumableSessionCommandOutput = {
    stdoutText: string;
    stderrText: string;
    exitCodes: number[];
  };

  const resumableTranscriptFileWrite = (
    directory: string,
    sessionId: string,
  ): string => {
    fs.mkdirSync(directory, { recursive: true });
    const transcriptFilePath = path.join(directory, `${sessionId}.jsonl`);
    const transcriptLines = [
      JSON.stringify({
        type: 'custom-title',
        customTitle: sessionName,
        sessionId,
      }),
      JSON.stringify({
        type: 'queue-operation',
        operation: 'enqueue',
        timestamp: '2026-09-30T10:00:00.000Z',
        sessionId,
        content: 'x',
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-09-30T10:05:00.000Z',
        isSidechain: false,
        message: { content: [{ type: 'text', text: 'working' }] },
      }),
    ];
    fs.writeFileSync(
      transcriptFilePath,
      `${transcriptLines.join('\n')}\n`,
      'utf8',
    );
    fs.utimesSync(
      transcriptFilePath,
      transcriptFileModificationTimeSeconds,
      transcriptFileModificationTimeSeconds,
    );
    return transcriptFilePath;
  };

  const selectResumableSessionCommandRun = async (
    commandArguments: string[],
  ): Promise<SelectResumableSessionCommandOutput> => {
    const consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const stdoutWriteSpy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    const stderrWriteSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const processExitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());

    try {
      await program.parseAsync([
        'node',
        'test',
        'select-resumable-session',
        ...commandArguments,
      ]);

      return {
        stdoutText: [
          ...consoleLogSpy.mock.calls.map(
            (printedValues) => `${printedValues.map(String).join(' ')}\n`,
          ),
          ...stdoutWriteSpy.mock.calls.map(([chunk]) => String(chunk)),
        ].join(''),
        stderrText: [
          ...consoleErrorSpy.mock.calls.map(
            (printedValues) => `${printedValues.map(String).join(' ')}\n`,
          ),
          ...stderrWriteSpy.mock.calls.map(([chunk]) => String(chunk)),
        ].join(''),
        exitCodes: processExitSpy.mock.calls.map(([exitCode]) =>
          Number(exitCode ?? 0),
        ),
      };
    } finally {
      consoleLogSpy.mockRestore();
      consoleErrorSpy.mockRestore();
      stdoutWriteSpy.mockRestore();
      stderrWriteSpy.mockRestore();
      processExitSpy.mockRestore();
    }
  };

  it('lists all four options in its help', async () => {
    const stdoutWriteSpy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    const processExitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation(() => {
        throw new Error('process.exit called');
      });

    try {
      await expect(
        program.parseAsync([
          'node',
          'test',
          'select-resumable-session',
          '--help',
        ]),
      ).rejects.toThrow('process.exit called');

      const helpText = stdoutWriteSpy.mock.calls
        .map(([chunk]) => String(chunk))
        .join('');
      expect(helpText).toContain('--session-name');
      expect(helpText).toContain('--session-dir');
      expect(helpText).toContain('--archive-root');
      expect(helpText).toContain('--other-session-dir');
    } finally {
      stdoutWriteSpy.mockRestore();
      processExitSpy.mockRestore();
    }
  });

  it('exits non-zero naming --session-name when it is omitted', async () => {
    const stdoutWriteSpy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    const stderrWriteSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const processExitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation(() => {
        throw new Error('process.exit called');
      });

    try {
      await expect(
        program.parseAsync([
          'node',
          'test',
          'select-resumable-session',
          '--session-dir',
          path.join(workingDirectory, 'sessions'),
          '--archive-root',
          path.join(workingDirectory, 'archived-sessions'),
        ]),
      ).rejects.toThrow('process.exit called');

      const stderrText = stderrWriteSpy.mock.calls
        .map(([chunk]) => String(chunk))
        .join('');
      expect(stderrText).toContain('--session-name');
      expect(processExitSpy).toHaveBeenCalledTimes(1);
      expect(Number(processExitSpy.mock.calls[0][0])).toBeGreaterThan(0);
    } finally {
      stdoutWriteSpy.mockRestore();
      stderrWriteSpy.mockRestore();
      processExitSpy.mockRestore();
    }
  });

  it('writes the session id of the resumable transcript file in the session directory followed by a newline to stdout and exits 0', async () => {
    const sessionDir = path.join(workingDirectory, 'session-dir');
    resumableTranscriptFileWrite(sessionDir, resumableSessionId);

    const output = await selectResumableSessionCommandRun([
      '--session-name',
      sessionName,
      '--session-dir',
      sessionDir,
      '--archive-root',
      path.join(workingDirectory, 'archived-sessions'),
    ]);

    expect(output.stdoutText).toBe(`${resumableSessionId}\n`);
    expect(output.stderrText).toBe('');
    expect(output.exitCodes.filter((exitCode) => exitCode !== 0)).toEqual([]);
  });

  it('writes the copied line to stderr when the transcript file is copied from another session directory', async () => {
    const sessionDir = path.join(workingDirectory, 'session-dir');
    fs.mkdirSync(sessionDir, { recursive: true });
    const otherSessionDir = path.join(workingDirectory, 'other-session-dir');
    const sourceTranscriptFilePath = resumableTranscriptFileWrite(
      otherSessionDir,
      resumableSessionId,
    );

    const output = await selectResumableSessionCommandRun([
      '--session-name',
      sessionName,
      '--session-dir',
      sessionDir,
      '--other-session-dir',
      otherSessionDir,
      '--archive-root',
      path.join(workingDirectory, 'archived-sessions'),
    ]);

    expect(output.stdoutText).toBe(`${resumableSessionId}\n`);
    expect(output.stderrText).toContain(
      `Session resumption: copied ${sourceTranscriptFilePath} into ${sessionDir} (original kept)\n`,
    );
    expect(output.exitCodes.filter((exitCode) => exitCode !== 0)).toEqual([]);
    expect(
      fs.existsSync(path.join(sessionDir, `${resumableSessionId}.jsonl`)),
    ).toBe(true);
  });
});

describe('parseDashboardProjectNames', () => {
  it('returns colliding project names without exiting so the console can start', () => {
    const processExitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      expect(parseDashboardProjectNames('acme, acmetools')).toEqual([
        'acme',
        'acmetools',
      ]);
      expect(processExitSpy).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      processExitSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('exits with a clear error when no distinct display label remains', () => {
    const processExitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      parseDashboardProjectNames('ab,ac,abc');
      expect(processExitSpy).toHaveBeenCalledWith(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Dashboard project name abc cannot be given a distinct 2-character display label',
      );
    } finally {
      processExitSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});
