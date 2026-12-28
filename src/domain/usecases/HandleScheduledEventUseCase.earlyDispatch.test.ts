import { mock } from 'jest-mock-extended';
import { HandleScheduledEventUseCase } from './HandleScheduledEventUseCase';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { StoryObject } from '../entities/StoryObjectMap';
import { UpdateIssueStatusByLabelUseCase } from './UpdateIssueStatusByLabelUseCase';
import { WorkerHostCredentialRejectedError } from './workerHostCredentialRejection';
import { AgentDesignationLabelAdoptUseCase } from './AgentDesignationLabelAdoptUseCase';
import { DateRepository } from './adapter-interfaces/DateRepository';
import type { Sleep } from '../services/commentCreateWithDedupRetry';

type Dependencies = ConstructorParameters<typeof HandleScheduledEventUseCase>;
type StartPreparationRun = Dependencies[16]['run'];
type UpdateIssueStatusByLabelRun = UpdateIssueStatusByLabelUseCase['run'];
type AgentDesignationLabelAdoptRun = AgentDesignationLabelAdoptUseCase['run'];
type UpdateIssueStatusByLabelInput = Parameters<UpdateIssueStatusByLabelRun>[0];
type AgentDesignationLabelAdoptInput =
  Parameters<AgentDesignationLabelAdoptRun>[0];
type SpawnRecord = {
  issueUrls: string[];
  countByToken: Record<string, number>;
};

const hasSpawnRecord = (
  params: Parameters<StartPreparationRun>[0],
): params is Parameters<StartPreparationRun>[0] & {
  spawnRecord: SpawnRecord;
} => 'spawnRecord' in params;

const makeDependency = <Index extends keyof Dependencies>(
  index: Index,
): Dependencies[Index] => {
  void index;
  return mock<Dependencies[Index]>();
};

const makeIssue = (url: string, overrides: Partial<Issue> = {}): Issue => ({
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
  itemId: url,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2020-01-01T00:00:00Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: 'agent',
  stateReason: null,
  ...overrides,
});

const makeHarness = () => {
  const callOrder: string[] = [];
  const dateRepository = mock<DateRepository>();
  dateRepository.now.mockResolvedValue(new Date('2024-01-01T00:00:00Z'));
  // The repeat loop waits on this sleep until the cycle's stop signal fires, so the
  // cycle launches once at its start and once at its end, as these tests expect.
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
  runnableDependencies.forEach((dependency) => {
    dependency.run = jest.fn().mockImplementation(async () => {
      callOrder.push('housekeeping');
    });
  });
  dependencies[14].run = jest.fn().mockImplementation(async () => {
    callOrder.push('status-label');
  });
  const dependencyFive = jest.fn().mockResolvedValue(undefined);
  dependencies[5].removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue =
    dependencyFive;
  const dependencyEighteen = jest
    .fn()
    .mockResolvedValue({ stoppedScopeUnitNames: [] });
  dependencies[18].run = dependencyEighteen;
  const updateRateLimitCacheUseCase = dependencies[24];
  if (updateRateLimitCacheUseCase === null) {
    throw new Error('update rate-limit cache use case is required');
  }
  updateRateLimitCacheUseCase.run = jest.fn().mockImplementation(async () => {
    callOrder.push('rate-limit-cache');
  });
  const startPreparation = dependencies[16];
  const futureRun: jest.MockedFunction<StartPreparationRun> = jest.fn();
  futureRun.mockImplementation(async (params) => {
    callOrder.push(params.onlyIssueUrls ? 'early' : 'late');
    const issueUrls = params.onlyIssueUrls
      ? [...params.onlyIssueUrls]
      : [...(params.preSpawned?.issueUrls ?? new Set<string>())];
    const spawnedCountByToken: Record<string, number> =
      issueUrls.length > 0 ? { token: issueUrls.length } : {};
    if (params.onlyIssueUrls && hasSpawnRecord(params)) {
      params.spawnRecord.issueUrls.push(...issueUrls);
      params.spawnRecord.countByToken.token =
        (params.spawnRecord.countByToken.token ?? 0) + issueUrls.length;
    }
    return {
      rotationOrder: null,
      launchedWorkerCount: issueUrls.length,
      spawnedIssueUrls: issueUrls,
      spawnedCountByToken,
    };
  });
  startPreparation.run = futureRun;
  const useCase = new HandleScheduledEventUseCase(...dependencies);
  return {
    useCase,
    startPreparation: futureRun,
    callOrder,
    dependencies,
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

const runEach = (
  harness: ReturnType<typeof makeHarness>,
  issues: Issue[],
  runSlowSweep = false,
  startPreparationOverrides: Partial<typeof input.startPreparation> = {},
) =>
  harness.useCase.runEachUseCases(
    {
      ...input,
      startPreparation: {
        ...input.startPreparation,
        ...startPreparationOverrides,
      },
    },
    {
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
    },
    issues,
    false,
    [],
    new Map<NonNullable<Project['story']>['stories'][0]['id'], StoryObject>(),
    runSlowSweep,
    new Date('2024-01-01T00:00:00Z'),
  );

describe('HandleScheduledEventUseCase early preparation dispatch', () => {
  it('applies status labels before dispatching eligible issues', async () => {
    const harness = makeHarness();
    await runEach(harness, [makeIssue('eligible')]);

    expect(harness.callOrder.indexOf('status-label')).toBeLessThan(
      harness.callOrder.indexOf('early'),
    );
    expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
      new Set(['eligible']),
    );
  });

  it('keeps the late dispatch and passes early spawns as preSpawned', async () => {
    const harness = makeHarness();
    const result = await runEach(harness, [makeIssue('early')]);

    expect(harness.startPreparation).toHaveBeenCalledTimes(2);
    expect(harness.startPreparation.mock.calls[1][0]).not.toHaveProperty(
      'onlyIssueUrls',
    );
    expect(harness.startPreparation.mock.calls[1][0].preSpawned).toEqual({
      issueUrls: new Set(['early']),
      countByToken: { token: 1 },
    });
    expect(harness.callOrder.at(-1)).toBe('late');
    expect(result.launchedWorkerCount).toBe(2);
  });

  it.each([
    { name: 'missing agent', issue: { agent: null }, eligible: true },
    {
      name: 'configured agent label',
      issue: { labels: ['agent'] },
      eligible: true,
    },
    {
      name: 'status label',
      issue: {
        labels: [
          UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX + 'Preparation',
        ],
      },
      eligible: false,
    },
    {
      name: 'matching status label',
      issue: {
        labels: [
          UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX +
            'Awaiting Workspace',
        ],
      },
      eligible: true,
    },
    { name: 'fixed agent without control labels', issue: {}, eligible: true },
  ])(
    'selects only $name according to the pass-start labels',
    async ({ issue, eligible }) => {
      const harness = makeHarness();
      await runEach(harness, [makeIssue('candidate', issue)]);

      const callsWithIssues = harness.startPreparation.mock.calls.filter(
        ([options]) => (options.onlyIssueUrls?.size ?? 0) > 0,
      );
      expect(callsWithIssues).toHaveLength(eligible ? 1 : 0);

      if (eligible) {
        expect(harness.startPreparation).toHaveBeenCalledTimes(2);
        expect(harness.startPreparation.mock.calls[0][0]).toHaveProperty(
          'onlyIssueUrls',
        );
        expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
          new Set(['candidate']),
        );
        return;
      }
      expect(harness.startPreparation).toHaveBeenCalledTimes(2);
      expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
        new Set(),
      );
      expect(harness.startPreparation.mock.calls[1][0]).not.toHaveProperty(
        'onlyIssueUrls',
      );
    },
  );

  it.each([
    { name: 'undefined default agent', defaultAgentName: undefined },
    { name: 'empty default agent', defaultAgentName: '' },
  ])(
    'does not early-dispatch a missing agent when the default is $name',
    async ({ defaultAgentName }) => {
      const harness = makeHarness();
      await runEach(harness, [makeIssue('candidate', { agent: null })], false, {
        defaultAgentName,
      });

      expect(harness.startPreparation).toHaveBeenCalledTimes(2);
      expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
        new Set(),
      );
      expect(harness.startPreparation.mock.calls[1][0]).not.toHaveProperty(
        'onlyIssueUrls',
      );
    },
  );

  it('passes the default agent and missing-agent issue to housekeeping after early dispatch', async () => {
    const harness = makeHarness();
    const issue = makeIssue('candidate', { agent: null });

    await runEach(harness, [issue]);

    expect(harness.dependencies[23].run).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultAgentName: 'agent',
        issues: [issue],
      }),
    );
  });

  it.each(['Status:Icebox', 'STATUS:icebox'])(
    'does not early-dispatch a case-insensitive status label: %s',
    async (label) => {
      const harness = makeHarness();
      await runEach(harness, [makeIssue('candidate', { labels: [label] })]);

      expect(harness.startPreparation).toHaveBeenCalledTimes(2);
      expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
        new Set(),
      );
      expect(harness.startPreparation.mock.calls[1][0]).not.toHaveProperty(
        'onlyIssueUrls',
      );
    },
  );

  it.each(['status:awaiting-workspace', 'Status:Awaiting-Workspace'])(
    'early-dispatches a matching status label: %s',
    async (label) => {
      const harness = makeHarness();
      await runEach(harness, [makeIssue('candidate', { labels: [label] })]);

      expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
        new Set(['candidate']),
      );
    },
  );

  it('early-dispatches an issue with both a matching status and agent label', async () => {
    const harness = makeHarness();
    await runEach(harness, [
      makeIssue('candidate', {
        agent: null,
        labels: ['Status:Awaiting-Workspace', 'agent'],
      }),
    ]);

    expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
      new Set(['candidate']),
    );
  });

  it('does not launch an early-spawned issue again during the late dispatch', async () => {
    const harness = makeHarness();
    const issueUrl = 'candidate';
    const launchedUrls: string[] = [];
    harness.startPreparation.mockImplementation(async (params) => {
      const urls = params.onlyIssueUrls ? [...params.onlyIssueUrls] : [];
      launchedUrls.push(...urls);
      if (params.onlyIssueUrls && hasSpawnRecord(params)) {
        params.spawnRecord.issueUrls.push(...urls);
        params.spawnRecord.countByToken.token = urls.length;
      }
      const spawnedCountByToken: Record<string, number> =
        urls.length > 0 ? { token: urls.length } : {};
      return {
        rotationOrder: null,
        launchedWorkerCount: urls.length,
        spawnedIssueUrls: urls,
        spawnedCountByToken,
      };
    });

    await runEach(harness, [makeIssue(issueUrl)]);

    expect(launchedUrls).toEqual([issueUrl]);
    expect(harness.startPreparation.mock.calls[1][0].preSpawned).toEqual({
      issueUrls: new Set([issueUrl]),
      countByToken: { token: 1 },
    });
  });

  it('excludes an issue moved to Todo by human by the status-label step from early dispatch', async () => {
    const harness = makeHarness();
    const issue = makeIssue('candidate', {
      labels: ['status:todo-by-human'],
    });
    const statusLabelRun: jest.MockedFunction<UpdateIssueStatusByLabelRun> =
      jest
        .fn()
        .mockImplementation(
          async ({ issues }: UpdateIssueStatusByLabelInput) => {
            harness.callOrder.push('status-label');
            issues[0].status = 'Todo by human';
          },
        );
    harness.dependencies[14].run = statusLabelRun;

    await runEach(harness, [issue]);

    expect(statusLabelRun).toHaveBeenCalledTimes(1);
    expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
      new Set(),
    );
  });

  it('protects early-launched issues from stale housekeeping writes after status-label application', async () => {
    const earlyIssue = makeIssue('early', {
      agent: null,
      labels: ['status:awaiting-workspace', 'agent'],
    });
    const harness = makeHarness();
    const projectRepository = harness.dependencies[31];
    const issueRepository = harness.dependencies[32];
    jest.spyOn(projectRepository, 'getByUrl').mockResolvedValue({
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
      agent: {
        name: 'Agent',
        fieldId: 'agent',
        options: [
          { id: 'agent-option', name: 'agent', color: 'GRAY', description: '' },
        ],
      },
    });
    jest.spyOn(issueRepository, 'get').mockResolvedValue(earlyIssue);
    jest
      .spyOn(issueRepository, 'setIssueAgentField')
      .mockResolvedValue('applied');
    const updateIssueStatusByLabel = new UpdateIssueStatusByLabelUseCase(
      issueRepository,
    ).run;
    const statusLabelRun: jest.MockedFunction<UpdateIssueStatusByLabelRun> =
      jest
        .fn()
        .mockImplementation(async (params: UpdateIssueStatusByLabelInput) => {
          harness.callOrder.push('status-label');
          return updateIssueStatusByLabel(params);
        });
    harness.dependencies[14].run = statusLabelRun;
    const adoptAgentDesignationLabel = new AgentDesignationLabelAdoptUseCase(
      projectRepository,
      issueRepository,
    ).run;
    const adoptAgentDesignationRun: jest.MockedFunction<AgentDesignationLabelAdoptRun> =
      jest
        .fn()
        .mockImplementation(async (params: AgentDesignationLabelAdoptInput) => {
          harness.callOrder.push('agent-designation');
          return adoptAgentDesignationLabel(params);
        });
    harness.dependencies[23].run = adoptAgentDesignationRun;
    harness.startPreparation.mockImplementationOnce(async (params) => {
      harness.callOrder.push('early');
      if (!hasSpawnRecord(params)) throw new Error('spawn record missing');
      params.spawnRecord.issueUrls.push(earlyIssue.url);
      params.spawnRecord.countByToken.token = 1;
      earlyIssue.status = 'Preparation';
      earlyIssue.agent = 'agent';
      earlyIssue.labels = ['status:awaiting-workspace', 'agent'];
      return {
        rotationOrder: null,
        launchedWorkerCount: 1,
        spawnedIssueUrls: [earlyIssue.url],
        spawnedCountByToken: { token: 1 },
      };
    });

    await runEach(harness, [earlyIssue]);

    expect(harness.callOrder.indexOf('status-label')).toBeLessThan(
      harness.callOrder.indexOf('early'),
    );
    expect(harness.dependencies[14].run).toHaveBeenCalledWith(
      expect.objectContaining({
        earlyLaunchedIssueUrls: new Set(),
      }),
    );
    expect(harness.callOrder.indexOf('early')).toBeLessThan(
      harness.callOrder.indexOf('agent-designation'),
    );
    expect(harness.dependencies[23].run).toHaveBeenCalledWith(
      expect.objectContaining({
        earlyLaunchedIssueUrls: new Set(['early']),
      }),
    );
    expect(harness.startPreparation.mock.calls[1][0].preSpawned).toEqual({
      issueUrls: new Set(['early']),
      countByToken: { token: 1 },
    });
    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(issueRepository.setIssueAgentField).not.toHaveBeenCalled();
    expect(issueRepository.removeLabel).not.toHaveBeenCalledWith(
      earlyIssue,
      'agent',
    );
  });

  it('dispatches early before refreshing the rate-limit cache', async () => {
    const harness = makeHarness();
    await runEach(harness, [makeIssue('eligible')]);

    expect(harness.callOrder.indexOf('early')).toBeLessThan(
      harness.callOrder.indexOf('rate-limit-cache'),
    );
  });

  it.each([
    { description: 'throws after recording a spawn', rejects: true },
    { description: 'resolves after recording a spawn', rejects: false },
  ])(
    'passes the early spawn record to the late dispatch when it $description',
    async ({ rejects }) => {
      const harness = makeHarness();
      const issueUrl = 'recorded-issue';
      const earlyError = new Error('early failure after spawn');
      harness.startPreparation.mockImplementationOnce(async (params) => {
        if (!hasSpawnRecord(params)) throw new Error('spawn record missing');
        params.spawnRecord.issueUrls.push(issueUrl);
        params.spawnRecord.countByToken.token = 1;
        if (rejects) throw earlyError;
        return {
          rotationOrder: null,
          launchedWorkerCount: 1,
          spawnedIssueUrls: [issueUrl],
          spawnedCountByToken: { token: 1 },
        };
      });

      if (rejects) {
        await expect(
          runEach(harness, [makeIssue('candidate')]),
        ).rejects.toThrow(earlyError);
      } else {
        await runEach(harness, [makeIssue('candidate')]);
      }

      expect(harness.startPreparation.mock.calls[1][0].preSpawned).toEqual({
        issueUrls: new Set([issueUrl]),
        countByToken: { token: 1 },
      });
      expect(harness.callOrder).toContain('housekeeping');
      expect(harness.callOrder.at(-1)).toBe('late');
    },
  );

  it('launches at the cycle start on a slow-sweep pass, then runs the late dispatch', async () => {
    const harness = makeHarness();
    await runEach(harness, [makeIssue('eligible')], true);

    expect(harness.startPreparation).toHaveBeenCalledTimes(2);
    expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
      new Set(['eligible']),
    );
    expect(harness.startPreparation.mock.calls[1][0]).not.toHaveProperty(
      'onlyIssueUrls',
    );
    expect(harness.callOrder.at(-1)).toBe('late');
  });

  it('runs housekeeping and the late dispatch after a plain early failure, logs it, then rethrows it', async () => {
    const harness = makeHarness();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const earlyError = new Error('early plain failure');
    harness.startPreparation.mockRejectedValueOnce(earlyError);

    await expect(runEach(harness, [makeIssue('candidate')])).rejects.toThrow(
      earlyError,
    );

    expect(harness.callOrder).toContain('housekeeping');
    expect(harness.startPreparation).toHaveBeenCalledTimes(2);
    expect(harness.callOrder.at(-1)).toBe('late');
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('Early preparation dispatch failed'),
      earlyError,
    );
    consoleError.mockRestore();
  });

  it.each([
    {
      description: 'a plain error',
      error: new Error('early failure'),
    },
    {
      description: 'a worker host credential rejection',
      error: new WorkerHostCredentialRejectedError({
        hostName: 'host',
        exitCode: 77,
        awStdoutLine: 'Bad credentials',
        occurredAt: '2024-01-01T00:00:00Z',
      }),
    },
  ])(
    'runs housekeeping and the late dispatch after an early $description, logs it, then rethrows it',
    async ({ error }) => {
      const harness = makeHarness();
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      harness.startPreparation.mockRejectedValueOnce(error);

      await expect(runEach(harness, [makeIssue('candidate')])).rejects.toBe(
        error,
      );
      expect(
        harness.startPreparation.mock.calls[0][0].onlyIssueUrls,
      ).toBeDefined();
      expect(harness.callOrder).toContain('housekeeping');
      expect(harness.startPreparation).toHaveBeenCalledTimes(2);
      expect(harness.callOrder.at(-1)).toBe('late');
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('Early preparation dispatch failed'),
        error,
      );
      consoleError.mockRestore();
    },
  );

  it('rethrows the early credential rejection itself when the late dispatch also fails, and logs the late failure', async () => {
    const harness = makeHarness();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const credentialError = new WorkerHostCredentialRejectedError({
      hostName: 'host',
      exitCode: 77,
      awStdoutLine: 'Bad credentials',
      occurredAt: '2024-01-01T00:00:00Z',
    });
    const lateError = new Error('late plain failure');
    const issueRepository = harness.dependencies[32];
    const searchIssue = jest.fn().mockResolvedValue([]);
    issueRepository.searchIssue = searchIssue;
    harness.startPreparation
      .mockRejectedValueOnce(credentialError)
      .mockRejectedValueOnce(lateError);

    await expect(runEach(harness, [makeIssue('candidate')])).rejects.toBe(
      credentialError,
    );
    expect(harness.startPreparation).toHaveBeenCalledTimes(2);
    expect(searchIssue).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('late dispatch also failed'),
      lateError,
    );
    consoleError.mockRestore();
  });

  it('wraps a non-Error early rejection, runs housekeeping and the late dispatch, then rethrows the wrapped error', async () => {
    const harness = makeHarness();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    harness.startPreparation.mockRejectedValueOnce('raw early rejection');

    await expect(runEach(harness, [makeIssue('candidate')])).rejects.toThrow(
      'raw early rejection',
    );
    expect(harness.callOrder).toContain('housekeeping');
    expect(harness.startPreparation).toHaveBeenCalledTimes(2);
    expect(harness.callOrder.at(-1)).toBe('late');
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('Early preparation dispatch failed'),
      expect.objectContaining({ message: 'raw early rejection' }),
    );
    consoleError.mockRestore();
  });
});
