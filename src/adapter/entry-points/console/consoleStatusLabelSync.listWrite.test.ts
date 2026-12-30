import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type {
  ConsoleStatusLabelSyncContext,
  ConsoleStatusLabelSyncIssueRepository,
} from './consoleStatusLabelSync';
import { syncStatusLabelsOfProject } from './consoleStatusLabelSync';

const project = mock<Project>({
  id: 'project-id',
  url: 'https://github.com/orgs/example-owner/projects/1',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'todo', name: 'Todo by human', color: 'GRAY', description: '' },
    ],
  },
});

const issue = (status: string, labels: string[]): Issue => ({
  nameWithOwner: 'example-owner/repository',
  number: 1,
  title: 'Task',
  state: 'OPEN',
  url: 'https://github.com/example-owner/repository/issues/1',
  status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  labels,
  itemId: 'item-1',
  assignees: ['owner'],
  org: 'example-owner',
  repo: 'repository',
  body: '',
  isClosed: false,
  isPr: false,
  isInProgress: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  author: 'owner',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

describe('syncStatusLabelsOfProject list writing', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-02T03:04:05.678Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('writes the read lists before label writes without making another GitHub list request', async () => {
    const preparationIssue = issue('Preparation', []);
    const ownedIssue = issue('Awaiting Workspace', ['status:todo-by-human']);
    const orderedEffects: string[] = [];
    const writeConsoleListsFromRead = jest.fn(() => {
      orderedEffects.push('lists');
      return true;
    });
    const repository: ConsoleStatusLabelSyncIssueRepository = {
      getAllIssues: jest.fn(async () => {
        orderedEffects.push('read');
        return {
          issues: [preparationIssue, ownedIssue],
          project,
          cacheUsed: false,
        };
      }),
      getIssueByUrl: jest.fn(async () => ownedIssue),
      updateStatus: jest.fn(async () => {
        orderedEffects.push('status');
      }),
      removeLabel: jest.fn(async () => {
        orderedEffects.push('label');
      }),
    };
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async () => ({ pjcode: 'example', project }),
      resolveIssueRepository: () => repository,
      writeConsoleListsFromRead,
    };

    await syncStatusLabelsOfProject(context, 'example');

    expect(writeConsoleListsFromRead).toHaveBeenCalledWith({
      pjcode: 'example',
      project,
      issues: [preparationIssue, ownedIssue],
      generatedAt: '2026-01-02T03:04:05.678Z',
    });
    expect(orderedEffects.indexOf('lists')).toBeLessThan(
      orderedEffects.indexOf('status'),
    );
    expect(repository.getAllIssues).toHaveBeenCalledTimes(1);
    expect(repository.updateStatus).toHaveBeenCalledTimes(1);
    expect(repository.removeLabel).toHaveBeenCalledTimes(1);
  });

  it('writes lists when the refreshing read reports cacheUsed true', async () => {
    const refreshedIssue = issue('Preparation', []);
    const writeConsoleListsFromRead = jest.fn(() => true);
    const repository: ConsoleStatusLabelSyncIssueRepository = {
      getAllIssues: jest.fn(async () => ({
        issues: [refreshedIssue],
        project,
        cacheUsed: true,
      })),
      getIssueByUrl: jest.fn(),
      updateStatus: jest.fn(),
      removeLabel: jest.fn(),
    };
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async () => ({ pjcode: 'example', project }),
      resolveIssueRepository: () => repository,
      writeConsoleListsFromRead,
    };

    await syncStatusLabelsOfProject(context, 'example');

    expect(writeConsoleListsFromRead).toHaveBeenCalledWith({
      pjcode: 'example',
      project,
      issues: [refreshedIssue],
      generatedAt: '2026-01-02T03:04:05.678Z',
    });
    expect(repository.getAllIssues).toHaveBeenCalledTimes(1);
  });

  it('logs one sync line with project, read duration, and write result', async () => {
    const consoleLog = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    const repository: ConsoleStatusLabelSyncIssueRepository = {
      getAllIssues: jest.fn(async () => ({
        issues: [],
        project,
        cacheUsed: false,
      })),
      getIssueByUrl: jest.fn(),
      updateStatus: jest.fn(),
      removeLabel: jest.fn(),
    };
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async () => ({ pjcode: 'example', project }),
      resolveIssueRepository: () => repository,
      writeConsoleListsFromRead: () => false,
    };

    try {
      await syncStatusLabelsOfProject(context, 'example');
      expect(consoleLog).toHaveBeenCalledTimes(1);
      expect(consoleLog.mock.calls[0][0]).toMatch(
        /^project=example readDurationMs=\d+ lists=skipped$/,
      );
    } finally {
      consoleLog.mockRestore();
    }
  });

  it('continues label writes when the list writer throws and logs failed', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const consoleLog = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    const ownedIssue = issue('Awaiting Workspace', ['status:todo-by-human']);
    const repository: ConsoleStatusLabelSyncIssueRepository = {
      getAllIssues: jest.fn(async () => ({
        issues: [ownedIssue],
        project,
        cacheUsed: false,
      })),
      getIssueByUrl: jest.fn(async () => ownedIssue),
      updateStatus: jest.fn(async () => undefined),
      removeLabel: jest.fn(async () => undefined),
    };
    const context: ConsoleStatusLabelSyncContext = {
      resolveProject: async () => ({ pjcode: 'example', project }),
      resolveIssueRepository: () => repository,
      writeConsoleListsFromRead: () => {
        throw new Error('writer failed');
      },
    };

    try {
      await syncStatusLabelsOfProject(context, 'example');
      expect(repository.updateStatus).toHaveBeenCalled();
      expect(repository.removeLabel).toHaveBeenCalled();
      expect(consoleLog.mock.calls[0][0]).toMatch(/lists=failed$/);
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
      consoleLog.mockRestore();
    }
  });
});
