import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { Issue } from '../../../domain/entities/Issue';
import type { HandleScheduledEventUseCase } from '../../../domain/usecases/HandleScheduledEventUseCase';

jest.mock('../../repositories/SystemDateRepository');
jest.mock('../../repositories/LocalStorageRepository');
jest.mock('../../repositories/GoogleSpreadsheetRepository');
jest.mock('../../repositories/GraphqlProjectRepository');
jest.mock('../../repositories/issue/ApiV3IssueRepository');
jest.mock('../../repositories/issue/RestIssueRepository');
jest.mock('../../repositories/issue/GraphqlProjectItemRepository');
jest.mock('../../repositories/issue/ApiV3CheerioRestIssueRepository');
jest.mock('../../repositories/LocalStorageCacheRepository', () => ({
  LocalStorageCacheRepository: jest.fn().mockImplementation(() => ({
    getSingle: jest.fn().mockResolvedValue(null),
    setSingle: jest.fn().mockResolvedValue(undefined),
    getLatest: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('../../repositories/BaseGitHubRepository');
jest.mock('../../repositories/FileSystemAgentDefinitionRepository', () => ({
  ...jest.requireActual<
    typeof import('../../repositories/FileSystemAgentDefinitionRepository')
  >('../../repositories/FileSystemAgentDefinitionRepository'),
  FileSystemAgentDefinitionRepository: jest.fn(),
}));

type RunFn = HandleScheduledEventUseCase['run'];
const scheduledIssues: Issue[] = [];
const capturedRunInputs: Parameters<RunFn>[] = [];
const mockRun = jest
  .fn()
  .mockImplementation(async (...args: Parameters<RunFn>) => {
    capturedRunInputs.push(args);
    const input = args[0];
    const mockProject = mock<Project>({
      id: 'PVT_kwHOtest123',
      story: null,
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
    });
    if (input.afterIssuesFetched) {
      await input.afterIssuesFetched(mockProject, scheduledIssues);
    }
    return null;
  });

jest.mock('../../../domain/usecases/HandleScheduledEventUseCase', () => ({
  HandleScheduledEventUseCase: jest.fn().mockImplementation(() => ({
    run: mockRun,
  })),
}));
jest.mock('../../../domain/usecases/ActionAnnouncementUseCase', () => ({
  ActionAnnouncementUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock(
  '../../../domain/usecases/SetWorkflowManagementIssueToStoryUseCase',
  () => ({
    SetWorkflowManagementIssueToStoryUseCase: jest
      .fn()
      .mockImplementation(() => ({})),
  }),
);
jest.mock(
  '../../../domain/usecases/ClearPastNextActionDateHourUseCase',
  () => ({
    ClearPastNextActionDateHourUseCase: jest
      .fn()
      .mockImplementation(() => ({})),
  }),
);
jest.mock('../../../domain/usecases/ClearDependedIssueURLUseCase', () => ({
  ClearDependedIssueURLUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock(
  '../../../domain/usecases/SetDependedIssueUrlForOpenTaskPRsUseCase',
  () => ({
    SetDependedIssueUrlForOpenTaskPRsUseCase: jest
      .fn()
      .mockImplementation(() => ({})),
  }),
);
jest.mock('../../../domain/usecases/CreateEstimationIssueUseCase', () => ({
  CreateEstimationIssueUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../domain/usecases/ChangeStatusByStoryColorUseCase', () => ({
  ChangeStatusByStoryColorUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../domain/usecases/SetNoStoryIssueToStoryUseCase', () => ({
  SetNoStoryIssueToStoryUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../domain/usecases/CreateNewStoryByLabelUseCase', () => ({
  CreateNewStoryByLabelUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock(
  '../../../domain/usecases/AssignNoAssigneeIssueToManagerUseCase',
  () => ({
    AssignNoAssigneeIssueToManagerUseCase: jest
      .fn()
      .mockImplementation(() => ({})),
  }),
);
jest.mock('../../../domain/usecases/UpdateIssueStatusByLabelUseCase', () => ({
  UpdateIssueStatusByLabelUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../domain/usecases/StartPreparationUseCase', () => ({
  StartPreparationUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/NodeLocalCommandRunner', () => ({
  NodeLocalCommandRunner: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/OauthAPIProxyClaudeRepository', () => ({
  OauthAPIProxyClaudeRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/ProxyClaudeTokenUsageRepository', () => ({
  ProxyClaudeTokenUsageRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/ProxyRateLimitCacheRepository', () => ({
  ProxyRateLimitCacheRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../domain/usecases/UpdateRateLimitCacheUseCase', () => ({
  UpdateRateLimitCacheUseCase: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../repositories/GitHubIssueCommentRepository', () => ({
  GitHubIssueCommentRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('./situationFileWriter', () => ({
  writeSituationFile: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./machineStatusWriter', () => ({
  writeMachineStatus: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./rotationOrderFileWriter', () => ({
  writeRotationOrderFile: jest.fn(),
}));
jest.mock('./inTmuxByHumanDataWriter', () => ({
  writeInTmuxByHumanData: jest.fn(),
}));
jest.mock('./ownerCallFileCleaner', () => ({
  cleanClosedIssueOwnerCallFiles: jest.fn(),
}));
jest.mock('../cli/fleetConfig', () => ({
  resolveFleetConfigFilePath: jest.fn(),
  loadPreparationWorkerSettings: jest.fn(),
  loadStartPreparationFleetSettings: jest.fn(),
  loadWorkflowImprovementIssueUrl: jest.fn(),
  loadSilentNotificationEnabled: jest.fn(),
}));
jest.mock('./notifySilentTmuxSessions', () => ({
  notifySilentTmuxSessions: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('./inTmuxByHumanSessionReconciler', () => ({
  reconcileInTmuxByHumanSessions: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('./staleTmuxSessionCleaner', () => ({
  cleanStaleTmuxSessions: jest.fn().mockResolvedValue(undefined),
}));

import { HandleScheduledEventUseCaseHandler } from './HandleScheduledEventUseCaseHandler';
import { writeConsoleLists } from './consoleListsWriter';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { resetProjectReadmeInMemoryCacheForTesting } from '../cli/projectConfig';
import {
  loadSilentNotificationEnabled,
  loadWorkflowImprovementIssueUrl,
  loadStartPreparationFleetSettings,
  resolveFleetConfigFilePath,
} from '../cli/fleetConfig';

const mockLoadSilentNotificationEnabled = jest.mocked(
  loadSilentNotificationEnabled,
);
const mockLoadWorkflowImprovementIssueUrl = jest.mocked(
  loadWorkflowImprovementIssueUrl,
);
const mockLoadStartPreparationFleetSettings = jest.mocked(
  loadStartPreparationFleetSettings,
);
const mockResolveFleetConfigFilePath = jest.mocked(resolveFleetConfigFilePath);

const mockGetLastIssuesFetchedAt = jest.fn<string | null, [string]>();
ApiV3CheerioRestIssueRepository.prototype.getLastIssuesFetchedAt =
  mockGetLastIssuesFetchedAt;

const validConfig = {
  projectName: 'test-project',
  org: 'TestOrg',
  projectUrl: 'https://github.com/users/TestOrg/projects/1',
  manager: 'TestManager',
  urlOfStoryView: 'https://github.com/users/TestOrg/projects/1/views/1',
  consoleDataOutputDir: '',
  disabled: false,
  workingReport: {
    repo: 'test-repo',
    members: ['TestManager'],
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/test/edit',
  },
  credentials: {
    manager: {
      github: { token: 'manager-token' },
      slack: { userToken: 'slack-token' },
      googleServiceAccount: { serviceAccountKey: '{}' },
    },
    bot: { github: { token: 'bot-token' } },
  },
};

describe('scheduled console list writes', () => {
  let outputDirectory: string;
  let configFilePath: string;
  let originalCacheHome: string | undefined;

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'scheduled-lists-'),
    );
    configFilePath = path.join(outputDirectory, 'config.yaml');
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({ ...validConfig, consoleDataOutputDir: outputDirectory }),
    );
    originalCacheHome = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = outputDirectory;
    mockGetLastIssuesFetchedAt.mockReturnValue('2026-08-09T02:00:00.000Z');
    mockResolveFleetConfigFilePath.mockReturnValue(null);
    mockLoadSilentNotificationEnabled.mockReturnValue(null);
    mockLoadStartPreparationFleetSettings.mockReturnValue({
      maximumPreparingIssuesCount: 80,
    });
    mockLoadWorkflowImprovementIssueUrl.mockReturnValue(null);
    resetProjectReadmeInMemoryCacheForTesting();
    jest.spyOn(global, 'fetch').mockResolvedValue(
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
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalCacheHome === undefined) {
      delete process.env.XDG_CACHE_HOME;
    } else {
      process.env.XDG_CACHE_HOME = originalCacheHome;
    }
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  });

  const issueWithItemId = (itemId: string): Issue =>
    mock<Issue>({
      itemId,
      number: 1,
      title: 'Task',
      url: 'https://github.com/example/repository/issues/1',
      nameWithOwner: 'example/repository',
      status: 'Todo by human',
      story: null,
      assignees: ['TestManager'],
      labels: [],
      body: '',
      isClosed: false,
      isPr: false,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      commentCount: 0,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      lastCommentBodies: [],
      agent: null,
      agentOptionId: null,
      storyOptionId: null,
      author: 'owner',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });

  it.each([
    [
      'keeps lists read later than the scheduled read',
      '2026-08-09T02:00:01Z',
      'disk-item',
    ],
    [
      'replaces lists read at the same time',
      '2026-08-09T02:00:00Z',
      'scheduled-item',
    ],
    ['replaces lists read earlier', '2026-08-09T01:59:59Z', 'scheduled-item'],
  ])('%s', async (_name, diskTime, expectedItemId) => {
    const project = mock<Project>({
      id: 'project-id',
      story: null,
      status: { name: 'Status', fieldId: 'status-field', statuses: [] },
    });
    scheduledIssues.splice(
      0,
      scheduledIssues.length,
      issueWithItemId('scheduled-item'),
    );
    writeConsoleLists({
      consoleDataOutputDir: outputDirectory,
      pjcode: 'test-project',
      assigneeLogin: 'TestManager',
      project,
      issues: [issueWithItemId('disk-item')],
      generatedAt: diskTime,
    });
    const handler = new HandleScheduledEventUseCaseHandler();
    await handler.handle(configFilePath, false);
    const list: unknown = JSON.parse(
      fs.readFileSync(
        path.join(
          outputDirectory,
          'test-project',
          'todo-by-human',
          'list.json',
        ),
        'utf8',
      ),
    );
    expect(list).toMatchObject({
      items: [{ itemId: expectedItemId }],
    });
  });
});
