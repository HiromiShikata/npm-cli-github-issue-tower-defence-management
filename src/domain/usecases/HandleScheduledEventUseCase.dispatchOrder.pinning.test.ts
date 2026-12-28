import { mock } from 'jest-mock-extended';
import { HandleScheduledEventUseCase } from './HandleScheduledEventUseCase';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import type { StartPreparationUseCase } from './StartPreparationUseCase';
import type { DateRepository } from './adapter-interfaces/DateRepository';
import type { Sleep } from '../services/commentCreateWithDedupRetry';

type Dependencies = ConstructorParameters<typeof HandleScheduledEventUseCase>;

const makeDependency = <Index extends keyof Dependencies>(
  index: Index,
): Dependencies[Index] => {
  void index;
  return mock<Dependencies[Index]>();
};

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
  const dateRepository = mock<DateRepository>();
  dateRepository.now.mockResolvedValue(new Date('2024-01-01T00:00:00Z'));
  // The repeat loop waits on this sleep until the cycle's stop signal fires.
  const sleepUntilCycleStop: Sleep = () => new Promise<void>(() => undefined);
  const dependencies: Dependencies = [
    makeDependency(0),
    makeDependency(1),
    makeDependency(2),
    makeDependency(3),
    makeDependency(4),
    makeDependency(5),
    makeDependency(6),
    makeDependency(7),
    makeDependency(8),
    makeDependency(9),
    makeDependency(10),
    makeDependency(11),
    makeDependency(12),
    makeDependency(13),
    makeDependency(14),
    makeDependency(15),
    makeDependency(16),
    makeDependency(17),
    makeDependency(18),
    makeDependency(19),
    makeDependency(20),
    makeDependency(21),
    makeDependency(22),
    makeDependency(23),
    makeDependency(24),
    makeDependency(25),
    makeDependency(26),
    makeDependency(27),
    makeDependency(28),
    dateRepository,
    makeDependency(30),
    makeDependency(31),
    makeDependency(32),
    makeDependency(33),
    sleepUntilCycleStop,
  ];
  const runnableDependencies: Array<{ run: (...args: never[]) => unknown }> = [
    dependencies[0],
    dependencies[1],
    dependencies[2],
    dependencies[3],
    dependencies[4],
    dependencies[5],
    dependencies[6],
    dependencies[7],
    dependencies[8],
    dependencies[9],
    dependencies[10],
    dependencies[11],
    dependencies[12],
    dependencies[13],
    dependencies[14],
    dependencies[15],
    dependencies[16],
    dependencies[17],
    dependencies[18],
    dependencies[19],
    dependencies[20],
    dependencies[21],
    dependencies[22],
    dependencies[23],
  ];
  if (dependencies[24] !== null && dependencies[24] !== undefined) {
    runnableDependencies.push(dependencies[24]);
  }
  runnableDependencies.forEach((dependency, dependencyIndex) => {
    dependency.run = jest.fn().mockImplementation(async () => {
      callOrder.push(`dependency-${dependencyIndex}`);
    });
  });
  const startPreparation = dependencies[16];
  const dependencyFive = jest.fn().mockImplementation(async () => {
    callOrder.push('dependency-5');
  });
  dependencies[5].removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue =
    dependencyFive;
  const startPreparationRun = jest.fn<
    ReturnType<StartPreparationUseCase['run']>,
    Parameters<StartPreparationUseCase['run']>
  >();
  startPreparationRun.mockImplementation(async () => {
    callOrder.push('startPreparation');
    return { rotationOrder: null, launchedWorkerCount: 0 };
  });
  startPreparation.run = startPreparationRun;
  const dependencyEighteen = jest.fn().mockImplementation(async () => {
    callOrder.push('dependency-18');
    return { stoppedScopeUnitNames: [] };
  });
  dependencies[18].run = dependencyEighteen;
  const useCase = new HandleScheduledEventUseCase(...dependencies);
  return {
    useCase,
    startPreparation: startPreparationRun,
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
    const project: Project = {
      id: 'project',
      url: 'https://github.com/orgs/org/projects/1',
      databaseId: 1,
      name: 'Project',
      status: { name: 'Status', fieldId: 'status', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    const storyObjectMap: StoryObjectMap = new Map();
    const issues = [makeIssue('https://github.com/org/repo/issues/1')];

    await harness.useCase.runEachUseCases(
      input,
      project,
      issues,
      false,
      [],
      storyObjectMap,
      false,
      new Date('2024-01-01T00:00:00Z'),
    );

    expect(harness.startPreparation.mock.calls.at(-1)?.[0]).not.toHaveProperty(
      'onlyIssueUrls',
    );
    expect(harness.callOrder.at(-1)).toBe('startPreparation');
    expect(
      harness.callOrder.filter((entry) => entry !== 'startPreparation'),
    ).toEqual([
      'dependency-14',
      'dependency-6',
      'dependency-5',
      'dependency-9',
      'dependency-12',
      'dependency-23',
      'dependency-3',
      'dependency-11',
      'dependency-20',
      'dependency-21',
      'dependency-19',
      'dependency-22',
      'dependency-24',
      'dependency-18',
      'dependency-15',
    ]);
  });

  it('updates status labels before early preparation dispatch', async () => {
    const harness = makeHarness();
    const project: Project = {
      id: 'project',
      url: 'https://github.com/orgs/org/projects/1',
      databaseId: 1,
      name: 'Project',
      status: { name: 'Status', fieldId: 'status', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };

    await harness.useCase.runEachUseCases(
      input,
      project,
      [
        {
          ...makeIssue('https://github.com/org/repo/issues/1'),
          labels: ['status:Awaiting Workspace'],
        },
      ],
      false,
      [],
      new Map(),
      false,
      new Date('2024-01-01T00:00:00Z'),
    );

    expect(harness.callOrder.indexOf('dependency-14')).toBeLessThan(
      harness.callOrder.indexOf('startPreparation'),
    );
  });

  it('does not early-dispatch an Awaiting Workspace issue with a Todo by human status label', async () => {
    const harness = makeHarness();
    const project: Project = {
      id: 'project',
      url: 'https://github.com/orgs/org/projects/1',
      databaseId: 1,
      name: 'Project',
      status: { name: 'Status', fieldId: 'status', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: null,
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };

    await harness.useCase.runEachUseCases(
      input,
      project,
      [
        {
          ...makeIssue('https://github.com/org/repo/issues/1'),
          labels: ['status:todo-by-human'],
        },
      ],
      false,
      [],
      new Map(),
      false,
      new Date('2024-01-01T00:00:00Z'),
    );

    expect(harness.startPreparation.mock.calls[0]?.[0].onlyIssueUrls).toEqual(
      new Set(),
    );
  });
});
