import { HandleScheduledEventUseCase } from './HandleScheduledEventUseCase';
import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import type { StoryObjectMap } from '../entities/StoryObjectMap';
import type { StartPreparationUseCase } from './StartPreparationUseCase';
import { UpdateIssueStatusByLabelUseCase } from './UpdateIssueStatusByLabelUseCase';
import { WorkerHostCredentialRejectedError } from './workerHostCredentialRejection';

type FutureStartPreparationParams = {
  projectUrl: string;
  defaultAgentName: string;
  defaultLlmModelName: string | null;
  defaultLlmAgentName: string | null;
  configFilePath: string;
  maximumPreparingIssuesCount: number | null;
  allowedIssueAuthors: string[] | null;
  manager: string;
  codexHomeCandidates: string[] | null;
  labelsAsLlmAgentName: string[] | null;
  agents: string[] | null;
  onlyIssueUrls?: ReadonlySet<string>;
  preSpawned?: {
    issueUrls: ReadonlySet<string>;
    countByToken: Readonly<Record<string, number>>;
  };
};

type FutureStartPreparationResult = {
  rotationOrder: null;
  launchedWorkerCount: number;
  spawnedIssueUrls: string[];
  spawnedCountByToken: Record<string, number>;
};

const makeIssue = (
  url: string,
  overrides: Partial<Issue> = {},
): Issue => ({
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
  const dependencies = Array.from({ length: 35 }, () => ({
    run: jest.fn().mockImplementation(async () => {
      callOrder.push('housekeeping');
    }),
  }));
  (
    dependencies[5] as unknown as {
      removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue: jest.Mock;
    }
  ).removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue =
    jest.fn().mockResolvedValue(undefined);
  dependencies[18].run.mockResolvedValue({ stoppedScopeUnitNames: [] });
  const startPreparation = dependencies[16];
  const futureRun = startPreparation.run as unknown as jest.MockedFunction<
    (
      params: FutureStartPreparationParams,
    ) => Promise<FutureStartPreparationResult>
  >;
  futureRun.mockImplementation(async (params) => {
    callOrder.push(params.onlyIssueUrls ? 'early' : 'late');
    const issueUrls = params.onlyIssueUrls
      ? [...params.onlyIssueUrls]
      : [...(params.preSpawned?.issueUrls ?? new Set<string>())];
    const spawnedCountByToken: Record<string, number> =
      issueUrls.length > 0 ? { token: issueUrls.length } : {};
    return {
      rotationOrder: null,
      launchedWorkerCount: issueUrls.length,
      spawnedIssueUrls: issueUrls,
      spawnedCountByToken,
    };
  });
  const useCase = new HandleScheduledEventUseCase(
    ...(dependencies as unknown as ConstructorParameters<
      typeof HandleScheduledEventUseCase
    >),
  );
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
) =>
  harness.useCase.runEachUseCases(
    input,
    { url: 'https://github.com/orgs/org/projects/1' } as Project,
    issues,
    false,
    [],
    new Map() as StoryObjectMap,
    false,
    new Date('2024-01-01T00:00:00Z'),
  );

describe('HandleScheduledEventUseCase early preparation dispatch', () => {
  it('dispatches eligible issues before the first housekeeping use case', async () => {
    const harness = makeHarness();
    await runEach(harness, [makeIssue('eligible')]);

    expect(harness.callOrder.indexOf('early')).toBeLessThan(
      harness.callOrder.indexOf('housekeeping'),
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
    { name: 'missing agent', issue: { agent: null }, eligible: false },
    { name: 'configured agent label', issue: { labels: ['agent'] }, eligible: false },
    {
      name: 'status label',
      issue: { labels: [UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX + 'Preparation'] },
      eligible: false,
    },
    { name: 'fixed agent without control labels', issue: {}, eligible: true },
  ])('selects only $name according to the pass-start labels', async ({ issue, eligible }) => {
    const harness = makeHarness();
    await runEach(harness, [makeIssue('candidate', issue)]);

    const callsWithIssues = harness.startPreparation.mock.calls.filter(
      ([options]) => (options.onlyIssueUrls?.size ?? 0) > 0,
    );
    expect(callsWithIssues).toHaveLength(eligible ? 1 : 0);

    if (eligible) {
      expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toEqual(
        new Set(['candidate']),
      );
      return;
    }

    const callsWithEarlyOptions = harness.startPreparation.mock.calls.filter(
      ([options]) => 'onlyIssueUrls' in options,
    );
    const earlyCallAbsent =
      harness.startPreparation.mock.calls.length === 1 &&
      !('onlyIssueUrls' in harness.startPreparation.mock.calls[0][0]);
    const earlyCallPresentEmpty =
      callsWithEarlyOptions.length > 0 &&
      callsWithEarlyOptions.every(([options]) => options.onlyIssueUrls?.size === 0);
    expect(earlyCallAbsent || earlyCallPresentEmpty).toBe(true);
  });

  it.each([
    {
      error: new Error('early failure'),
      expected: 'early failure',
      expectedCalls: 2,
      logsError: true,
    },
    {
      error: new WorkerHostCredentialRejectedError({
        hostName: 'host',
        exitCode: 77,
        awStdoutLine: 'Bad credentials',
        occurredAt: '2024-01-01T00:00:00Z',
      }),
      expected: 'credential rejection',
      expectedCalls: 1,
      logsError: false,
    },
  ])('handles early $expected according to its error class', async ({
    error,
    expectedCalls,
    logsError,
  }) => {
    const harness = makeHarness();
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    harness.startPreparation.mockRejectedValueOnce(error);

    await expect(runEach(harness, [makeIssue('candidate')])).rejects.toThrow(
      error,
    );
    expect(harness.startPreparation.mock.calls[0][0].onlyIssueUrls).toBeDefined();
    expect(harness.startPreparation).toHaveBeenCalledTimes(expectedCalls);
    if (logsError) expect(consoleError).toHaveBeenCalled();
    else expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
