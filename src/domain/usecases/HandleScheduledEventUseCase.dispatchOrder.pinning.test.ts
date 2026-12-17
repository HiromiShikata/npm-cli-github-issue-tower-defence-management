import { mock } from 'jest-mock-extended';
import { HandleScheduledEventUseCase } from './HandleScheduledEventUseCase';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import type { StartPreparationUseCase } from './StartPreparationUseCase';

const makeIssue = (url: string): Issue => ({
  nameWithOwner: 'org/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: 'Awaiting Workspace',
  story: 'Story',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url,
  assignees: ['manager'],
  labels: [],
  org: 'org',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2020-01-01T00:00:00Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'agent',
  stateReason: null,
});

const makeHarness = () => {
  const callOrder: string[] = [];
  const dependencies = Array.from({ length: 35 }, (_, dependencyIndex) => ({
    run: jest.fn().mockImplementation(async () => {
      callOrder.push(`dependency-${dependencyIndex}`);
    }),
  }));
  const startPreparation = dependencies[16];
  (
    dependencies[5] as unknown as {
      removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue: jest.Mock;
    }
  ).removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue =
    jest.fn().mockImplementation(async () => {
      callOrder.push('dependency-5');
    });
  startPreparation.run.mockImplementation(async () => {
    callOrder.push('startPreparation');
    return { rotationOrder: null, launchedWorkerCount: 0 };
  });
  dependencies[18].run.mockImplementation(async () => {
    callOrder.push('dependency-18');
    return { stoppedScopeUnitNames: [] };
  });
  const useCase = new HandleScheduledEventUseCase(
    ...(dependencies as unknown as ConstructorParameters<
      typeof HandleScheduledEventUseCase
    >),
  );
  return {
    useCase,
    startPreparation: startPreparation as unknown as jest.Mocked<
      Pick<StartPreparationUseCase, 'run'>
    >,
    callOrder,
  };
};

const input = {
  projectName: 'project',
  org: 'org',
  projectUrl: 'https://github.com/org/repo',
  manager: 'manager',
  workingReport: {
    repo: 'repo',
    members: ['manager'],
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/1',
  },
  urlOfStoryView: 'https://github.com/org/repo/issues',
  disabled: false,
  agents: ['agent'],
  startPreparation: {
    defaultAgentName: 'agent',
    configFilePath: 'config.yml',
    maximumPreparingIssuesCount: 2,
  },
};

describe('HandleScheduledEventUseCase current dispatch order', () => {
  it('keeps the late preparation dispatch after housekeeping', async () => {
    const harness = makeHarness();
    const project = { url: 'https://github.com/orgs/org/projects/1' } as Project;
    const issues = [makeIssue('https://github.com/org/repo/issues/1')];

    await harness.useCase.runEachUseCases(
      input,
      project,
      issues,
      false,
      [],
      new Map() as StoryObjectMap,
      false,
      new Date('2024-01-01T00:00:00Z'),
    );

    expect(harness.startPreparation.run.mock.calls.at(-1)?.[0]).not.toHaveProperty(
      'onlyIssueUrls',
    );
    expect(harness.callOrder.at(-1)).toBe('startPreparation');
    expect(harness.callOrder.filter((entry) => entry !== 'startPreparation')).toEqual([
      'dependency-6',
      'dependency-5',
      'dependency-9',
      'dependency-12',
      'dependency-23',
      'dependency-3',
      'dependency-11',
      'dependency-14',
      'dependency-20',
      'dependency-21',
      'dependency-19',
      'dependency-22',
      'dependency-24',
      'dependency-18',
      'dependency-15',
    ]);
  });
});
