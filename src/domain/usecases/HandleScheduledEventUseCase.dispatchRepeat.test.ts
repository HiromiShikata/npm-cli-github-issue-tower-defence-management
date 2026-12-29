import { mock } from 'jest-mock-extended';
import { HandleScheduledEventUseCase } from './HandleScheduledEventUseCase';
import { ActionAnnouncementUseCase } from './ActionAnnouncementUseCase';
import { SetWorkflowManagementIssueToStoryUseCase } from './SetWorkflowManagementIssueToStoryUseCase';
import { ClearPastNextActionDateHourUseCase } from './ClearPastNextActionDateHourUseCase';
import { ClearDependedIssueURLUseCase } from './ClearDependedIssueURLUseCase';
import { SetDependedIssueUrlForOpenTaskPRsUseCase } from './SetDependedIssueUrlForOpenTaskPRsUseCase';
import { StaleTaskPullRequestCloseUseCase } from './StaleTaskPullRequestCloseUseCase';
import { CreateEstimationIssueUseCase } from './CreateEstimationIssueUseCase';
import { ChangeStatusByStoryColorUseCase } from './ChangeStatusByStoryColorUseCase';
import { DependedIssueURLRestoreUseCase } from './DependedIssueURLRestoreUseCase';
import { SetNoStoryIssueToStoryUseCase } from './SetNoStoryIssueToStoryUseCase';
import { CreateNewStoryByLabelUseCase } from './CreateNewStoryByLabelUseCase';
import { AssignNoAssigneeIssueToManagerUseCase } from './AssignNoAssigneeIssueToManagerUseCase';
import { UpdateIssueStatusByLabelUseCase } from './UpdateIssueStatusByLabelUseCase';
import { IssueNoStatusUpdateUseCase } from './IssueNoStatusUpdateUseCase';
import { StartPreparationUseCase } from './StartPreparationUseCase';
import { RevertOrphanedPreparationUseCase } from './RevertOrphanedPreparationUseCase';
import { NonPreparationWorkerScopeStopUseCase } from './NonPreparationWorkerScopeStopUseCase';
import { ConflictedIssueRevertUseCase } from './ConflictedIssueRevertUseCase';
import { OwnerRepliedIssueRevertUseCase } from './OwnerRepliedIssueRevertUseCase';
import { IssueAgentCommentWakeUseCase } from './IssueAgentCommentWakeUseCase';
import { ClosedAwaitingOwnerIssueRevertUseCase } from './ClosedAwaitingOwnerIssueRevertUseCase';
import { RevertNotReadyReviewQueueIssueUseCase } from './RevertNotReadyReviewQueueIssueUseCase';
import { AgentDesignationLabelAdoptUseCase } from './AgentDesignationLabelAdoptUseCase';
import { ProjectRequiredFieldCreateUseCase } from './ProjectRequiredFieldCreateUseCase';
import { SetupTowerDefenceProjectUseCase } from './SetupTowerDefenceProjectUseCase';
import { UpdateRateLimitCacheUseCase } from './UpdateRateLimitCacheUseCase';
import { DailySecurityScanUseCase } from './DailySecurityScanUseCase';
import { QualityCheckAdvanceUseCase } from './QualityCheckAdvanceUseCase';
import { ReopenedDoneIssueRevertUseCase } from './ReopenedDoneIssueRevertUseCase';
import { ClosedStoryIssueReopenUseCase } from './ClosedStoryIssueReopenUseCase';
import { DateRepository } from './adapter-interfaces/DateRepository';
import { SpreadsheetRepository } from './adapter-interfaces/SpreadsheetRepository';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  AWAITING_WORKSPACE_STATUS_NAME,
  PREPARATION_STATUS_NAME,
} from '../entities/WorkflowStatus';

type RunInput = Parameters<HandleScheduledEventUseCase['run']>[0];

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const SLOW_SWEEP_DURATION_MS = 13 * MINUTE_MS;
const REVERT_DURATION_MS = 13 * MINUTE_MS;
const MAX_LAUNCH_GAP_MS = 60 * SECOND_MS;
const DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS = 60;
const VIRTUAL_START_MS = Date.UTC(2024, 0, 1, 0, 0, 0);
const MAX_VIRTUAL_TIMER_FIRINGS = 5000;
const TRACKED_ISSUE_URL = 'https://github.com/test-org/test-project/issues/1';

const issueUrlFor = (issueNumber: number): string =>
  `https://github.com/test-org/test-project/issues/${issueNumber}`;

const flushPendingWork = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

type PendingTimer = {
  dueMs: number;
  sequence: number;
  resolve: () => void;
};

class VirtualClock {
  nowMs: number;
  private readonly pendingTimers: PendingTimer[] = [];
  private nextSequence = 0;

  constructor(startMs: number) {
    this.nowMs = startMs;
  }

  nowDate = (): Date => new Date(this.nowMs);

  sleep = (milliseconds: number): Promise<void> =>
    new Promise<void>((resolve) => {
      this.pendingTimers.push({
        dueMs: this.nowMs + milliseconds,
        sequence: this.nextSequence,
        resolve,
      });
      this.nextSequence += 1;
    });

  fireNextTimer = (): boolean => {
    if (this.pendingTimers.length === 0) {
      return false;
    }
    let earliestIndex = 0;
    for (let index = 1; index < this.pendingTimers.length; index += 1) {
      const candidate = this.pendingTimers[index];
      const earliest = this.pendingTimers[earliestIndex];
      if (
        candidate.dueMs < earliest.dueMs ||
        (candidate.dueMs === earliest.dueMs &&
          candidate.sequence < earliest.sequence)
      ) {
        earliestIndex = index;
      }
    }
    const [timer] = this.pendingTimers.splice(earliestIndex, 1);
    this.nowMs = Math.max(this.nowMs, timer.dueMs);
    timer.resolve();
    return true;
  };

  runFor = async (milliseconds: number): Promise<void> => {
    const targetMs = this.nowMs + milliseconds;
    while (this.pendingTimers.some((timer) => timer.dueMs <= targetMs)) {
      this.fireNextTimer();
      await flushPendingWork();
    }
    this.nowMs = targetMs;
    await flushPendingWork();
  };
}

const runVirtual = async <T>(
  clock: VirtualClock,
  work: Promise<T>,
): Promise<T> => {
  let settled = false;
  work.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  let firings = 0;
  for (;;) {
    await flushPendingWork();
    if (settled) {
      break;
    }
    if (!clock.fireNextTimer()) {
      await flushPendingWork();
      if (settled) {
        break;
      }
      throw new Error(
        'virtual clock stalled: the cycle waits on a promise that no virtual timer releases',
      );
    }
    firings += 1;
    if (firings > MAX_VIRTUAL_TIMER_FIRINGS) {
      throw new Error(
        'virtual clock limit exceeded: the cycle kept scheduling timers',
      );
    }
  }
  return work;
};

type LaunchScript = {
  durationMs: number;
  spawnedIssueUrls: string[];
  countByToken: Record<string, number>;
  error: Error | null;
  gate: Promise<void> | null;
};

const NO_EFFECT_LAUNCH: LaunchScript = {
  durationMs: 0,
  spawnedIssueUrls: [],
  countByToken: {},
  error: null,
  gate: null,
};

const spawnPlan = (
  spawnedIssueUrls: string[],
  countByToken: Record<string, number>,
): LaunchScript => ({
  ...NO_EFFECT_LAUNCH,
  spawnedIssueUrls,
  countByToken,
});

type LaunchObservation = {
  atMs: number;
  preSpawnedIssueUrls: string[];
  preSpawnedCountByToken: Record<string, number>;
  trackedIssueStatus: string | null;
  dispatchableIssueUrls: string[];
};

type CycleMarks = {
  listReadMs: number;
  slowSweepEndMs: number;
  revertStartMs: number;
  revertedToAwaitingWorkspaceMs: number;
  revertEndMs: number;
  restoreEndMs: number;
};

const buildIssue = (overrides: Partial<Issue>): Issue => ({
  nameWithOwner: 'test-org/test-repo',
  number: 1,
  title: 'test issue',
  state: 'OPEN',
  status: PREPARATION_STATUS_NAME,
  story: null,
  storyOptionId: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: TRACKED_ISSUE_URL,
  assignees: [],
  labels: [],
  org: 'test-org',
  repo: 'test-repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2024-01-01T00:00:00Z'),
  author: 'test-author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const buildHarness = (
  options: {
    runSlowSweep?: boolean;
    launchScript?: (launchIndex: number) => LaunchScript;
    issues?: Issue[];
  } = {},
) => {
  const clock = new VirtualClock(VIRTUAL_START_MS);
  const marks: CycleMarks = {
    listReadMs: Number.NaN,
    slowSweepEndMs: Number.NaN,
    revertStartMs: Number.NaN,
    revertedToAwaitingWorkspaceMs: Number.NaN,
    revertEndMs: Number.NaN,
    restoreEndMs: Number.NaN,
  };
  const launches: LaunchObservation[] = [];
  const concurrency = { inFlight: 0, maxInFlight: 0 };
  const trackedIssue = buildIssue({
    url: TRACKED_ISSUE_URL,
    status: PREPARATION_STATUS_NAME,
  });
  const issues: Issue[] = options.issues ?? [trackedIssue];
  const launchScript = options.launchScript ?? (() => NO_EFFECT_LAUNCH);

  const startPreparation = mock<StartPreparationUseCase>();
  startPreparation.run.mockImplementation(async (params) => {
    const launchIndex = launches.length;
    launches.push({
      atMs: clock.nowMs,
      preSpawnedIssueUrls: [...(params.preSpawned?.issueUrls ?? [])].sort(),
      preSpawnedCountByToken: { ...(params.preSpawned?.countByToken ?? {}) },
      trackedIssueStatus: trackedIssue.status,
      dispatchableIssueUrls: issues
        .filter(
          (issue) =>
            issue.status === AWAITING_WORKSPACE_STATUS_NAME &&
            (params.onlyIssueUrls === undefined ||
              params.onlyIssueUrls.has(issue.url)) &&
            !(params.blockedIssueUrls?.has(issue.url) ?? false),
        )
        .map((issue) => issue.url),
    });
    concurrency.inFlight += 1;
    concurrency.maxInFlight = Math.max(
      concurrency.maxInFlight,
      concurrency.inFlight,
    );
    const script = launchScript(launchIndex);
    if (script.gate !== null) {
      await script.gate;
    }
    await clock.sleep(script.durationMs);
    concurrency.inFlight -= 1;
    if (script.error !== null) {
      throw script.error;
    }
    if (params.spawnRecord !== undefined) {
      params.spawnRecord.issueUrls.push(...script.spawnedIssueUrls);
      for (const [token, count] of Object.entries(script.countByToken)) {
        params.spawnRecord.countByToken[token] =
          (params.spawnRecord.countByToken[token] ?? 0) + count;
      }
    }
    return { rotationOrder: null };
  });

  const revertOrphaned = mock<RevertOrphanedPreparationUseCase>();
  const actionAnnouncement = mock<ActionAnnouncementUseCase>();
  if (options.runSlowSweep === true) {
    actionAnnouncement.run.mockImplementation(async () => {
      await clock.sleep(SLOW_SWEEP_DURATION_MS);
      marks.slowSweepEndMs = clock.nowMs;
    });
  }
  const updateRateLimitCache = mock<UpdateRateLimitCacheUseCase>();
  const issueNoStatusUpdate = mock<IssueNoStatusUpdateUseCase>();
  const dependedIssueURLRestore = mock<DependedIssueURLRestoreUseCase>();

  const dateRepository = mock<DateRepository>();
  dateRepository.now.mockImplementation(async () => clock.nowDate());
  const spreadsheetRepository = mock<SpreadsheetRepository>();
  spreadsheetRepository.getSheet.mockResolvedValue([
    ['LastExecutionDateTime'],
    ['2024-01-01T00:00:00Z'],
  ]);
  const projectRepository = mock<ProjectRepository>();
  projectRepository.findProjectIdByUrl.mockResolvedValue('project-1');
  projectRepository.getProject.mockResolvedValue(mock<Project>());
  const issueRepository = mock<IssueRepository>();
  issueRepository.getAllIssues.mockImplementation(async () => {
    if (Number.isNaN(marks.listReadMs)) {
      marks.listReadMs = clock.nowMs;
    }
    return { issues, project: mock<Project>(), cacheUsed: false };
  });
  issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
  issueRepository.getIssueSummariesByLabelAndState.mockResolvedValue([]);
  issueRepository.searchIssue.mockResolvedValue([]);

  const useCase = new HandleScheduledEventUseCase(
    mock<ProjectRequiredFieldCreateUseCase>(),
    mock<SetupTowerDefenceProjectUseCase>(),
    actionAnnouncement,
    mock<SetWorkflowManagementIssueToStoryUseCase>(),
    mock<ClearPastNextActionDateHourUseCase>(),
    mock<ClearDependedIssueURLUseCase>(),
    mock<SetDependedIssueUrlForOpenTaskPRsUseCase>(),
    mock<StaleTaskPullRequestCloseUseCase>(),
    mock<CreateEstimationIssueUseCase>(),
    mock<ChangeStatusByStoryColorUseCase>(),
    dependedIssueURLRestore,
    mock<SetNoStoryIssueToStoryUseCase>(),
    mock<CreateNewStoryByLabelUseCase>(),
    mock<AssignNoAssigneeIssueToManagerUseCase>(),
    mock<UpdateIssueStatusByLabelUseCase>(),
    issueNoStatusUpdate,
    startPreparation,
    revertOrphaned,
    mock<NonPreparationWorkerScopeStopUseCase>(),
    mock<ConflictedIssueRevertUseCase>(),
    mock<OwnerRepliedIssueRevertUseCase>(),
    mock<ClosedAwaitingOwnerIssueRevertUseCase>(),
    mock<RevertNotReadyReviewQueueIssueUseCase>(),
    mock<AgentDesignationLabelAdoptUseCase>(),
    updateRateLimitCache,
    mock<DailySecurityScanUseCase>(),
    mock<QualityCheckAdvanceUseCase>(),
    mock<ReopenedDoneIssueRevertUseCase>(),
    mock<ClosedStoryIssueReopenUseCase>(),
    dateRepository,
    spreadsheetRepository,
    projectRepository,
    issueRepository,
    mock<IssueAgentCommentWakeUseCase>(),
    clock.sleep,
  );
  jest
    .spyOn(useCase, 'shouldRunSlowSweep')
    .mockResolvedValue(options.runSlowSweep === true);

  return {
    clock,
    marks,
    launches,
    concurrency,
    trackedIssue,
    useCase,
    mocks: {
      startPreparation,
      revertOrphaned,
      actionAnnouncement,
      updateRateLimitCache,
      issueNoStatusUpdate,
      dependedIssueURLRestore,
      issueRepository,
    },
  };
};

const deferred = (): {
  promise: Promise<void>;
  release: () => void;
  isSettled: () => boolean;
} => {
  let settled = false;
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  }).then(() => {
    settled = true;
  });
  return { promise, release: () => release(), isSettled: () => settled };
};

const advanceUntil = async (
  clock: VirtualClock,
  predicate: () => boolean,
): Promise<void> => {
  await flushPendingWork();
  while (!predicate()) {
    if (!clock.fireNextTimer()) {
      break;
    }
    await flushPendingWork();
  }
};

type Harness = ReturnType<typeof buildHarness>;

const buildRunInput = (
  dispatchRepeatIntervalSeconds: number = DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS,
): RunInput => ({
  projectName: 'test-project',
  org: 'test-org',
  projectUrl: 'https://github.com/test-org/test-project',
  manager: 'test-manager',
  workingReport: {
    repo: 'test-repo',
    members: ['member1'],
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
  },
  urlOfStoryView: 'https://github.com/test-org/test-project/issues',
  disabled: false,
  startPreparation: {
    defaultAgentName: 'chore',
    configFilePath: '/path/to/config.yml',
    maximumPreparingIssuesCount: null,
    preparationProcessCheckCommand: 'check-preparation-process',
    dispatchRepeatIntervalSeconds,
  },
});

const runCycle = (harness: Harness, input: RunInput): Promise<unknown> =>
  runVirtual(harness.clock, harness.useCase.run(input));

const gapsBetweenLaunches = (launches: LaunchObservation[]): number[] =>
  launches.slice(1).map((launch, index) => launch.atMs - launches[index].atMs);

const reportedBeforeLaunch = (
  plan: ReadonlyMap<number, LaunchScript>,
  launchIndex: number,
): { issueUrls: string[]; countByToken: Record<string, number> } => {
  const issueUrls = new Set<string>();
  const countByToken = new Map<string, number>();
  for (const [scriptIndex, script] of plan) {
    if (scriptIndex >= launchIndex) {
      continue;
    }
    script.spawnedIssueUrls.forEach((url) => issueUrls.add(url));
    for (const [token, count] of Object.entries(script.countByToken)) {
      countByToken.set(token, (countByToken.get(token) ?? 0) + count);
    }
  }
  return {
    issueUrls: [...issueUrls].sort(),
    countByToken: Object.fromEntries(countByToken),
  };
};

const collectErrorMessages = (error: unknown): string[] => {
  if (!(error instanceof Error)) {
    return [String(error)];
  }
  const children: unknown[] = [];
  if ('errors' in error && Array.isArray(error.errors)) {
    error.errors.forEach((child: unknown) => {
      children.push(child);
    });
  }
  if ('cause' in error && error.cause !== undefined) {
    children.push(error.cause);
  }
  return [
    error.message,
    ...children.flatMap((child) => collectErrorMessages(child)),
  ];
};

const scriptRevertTakingThirteenMinutes = (harness: Harness): void => {
  harness.mocks.revertOrphaned.run.mockImplementation(async () => {
    harness.marks.revertStartMs = harness.clock.nowMs;
    await harness.clock.sleep(REVERT_DURATION_MS);
    harness.marks.revertEndMs = harness.clock.nowMs;
  });
};

describe('HandleScheduledEventUseCase dispatch repeat', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps consecutive start launches at most 60 virtual seconds apart while a 13-minute slow sweep runs', async () => {
    const harness = buildHarness({ runSlowSweep: true });

    await runCycle(harness, buildRunInput());

    expect(harness.launches.length).toBeGreaterThanOrEqual(2);
    expect(
      Math.max(...gapsBetweenLaunches(harness.launches)),
    ).toBeLessThanOrEqual(MAX_LAUNCH_GAP_MS);
    const lastLaunchAtMs = harness.launches[harness.launches.length - 1].atMs;
    expect(harness.clock.nowMs - lastLaunchAtMs).toBeLessThanOrEqual(
      MAX_LAUNCH_GAP_MS,
    );
  });

  it('still makes a first start launch before the slow sweep ends when the slow sweep runs', async () => {
    const harness = buildHarness({ runSlowSweep: true });

    await runCycle(harness, buildRunInput());

    expect(harness.launches.length).toBeGreaterThan(0);
    expect(harness.launches[0].atMs).toBeLessThan(harness.marks.slowSweepEndMs);
  });

  it('makes the first start launch at the time the issue list was read, before the slow sweep and the reverts', async () => {
    const rows = [
      { name: 'slow sweep runs', runSlowSweep: true },
      { name: 'slow sweep does not run', runSlowSweep: false },
    ];
    const outcomes: { name: string; firstLaunchAtListRead: boolean }[] = [];
    for (const row of rows) {
      const harness = buildHarness({ runSlowSweep: row.runSlowSweep });
      scriptRevertTakingThirteenMinutes(harness);

      await runCycle(harness, buildRunInput());

      outcomes.push({
        name: row.name,
        firstLaunchAtListRead:
          harness.launches.length > 0 &&
          harness.launches[0].atMs === harness.marks.listReadMs,
      });
    }
    expect(outcomes).toEqual(
      rows.map((row) => ({ name: row.name, firstLaunchAtListRead: true })),
    );
  });

  it('starts launches during a 13-minute revert and keeps them at most 60 virtual seconds apart', async () => {
    const harness = buildHarness({ runSlowSweep: false });
    scriptRevertTakingThirteenMinutes(harness);

    await runCycle(harness, buildRunInput());

    const launchesDuringRevert = harness.launches.filter(
      (launch) =>
        launch.atMs >= harness.marks.revertStartMs &&
        launch.atMs < harness.marks.revertEndMs,
    );
    expect(launchesDuringRevert.length).toBeGreaterThanOrEqual(2);
    expect(
      Math.max(...gapsBetweenLaunches(harness.launches)),
    ).toBeLessThanOrEqual(MAX_LAUNCH_GAP_MS);
  });

  it('launches a task that a revert moved to Awaiting Workspace during the same cycle, before the revert ends', async () => {
    const harness = buildHarness({ runSlowSweep: false });
    harness.mocks.revertOrphaned.run.mockImplementation(async () => {
      harness.marks.revertStartMs = harness.clock.nowMs;
      await harness.clock.sleep(5 * MINUTE_MS);
      harness.trackedIssue.status = AWAITING_WORKSPACE_STATUS_NAME;
      harness.marks.revertedToAwaitingWorkspaceMs = harness.clock.nowMs;
      await harness.clock.sleep(8 * MINUTE_MS);
      harness.marks.revertEndMs = harness.clock.nowMs;
    });

    await runCycle(harness, buildRunInput());

    const nextLaunch = harness.launches.find(
      (launch) => launch.atMs > harness.marks.revertedToAwaitingWorkspaceMs,
    );
    expect(nextLaunch).toBeDefined();
    expect(nextLaunch?.trackedIssueStatus).toBe(AWAITING_WORKSPACE_STATUS_NAME);
    expect(nextLaunch?.atMs).toBeLessThan(harness.marks.revertEndMs);
  });

  it('never has two start launches in flight at once', async () => {
    const harness = buildHarness({
      runSlowSweep: true,
      launchScript: () => ({ ...NO_EFFECT_LAUNCH, durationMs: 30 * SECOND_MS }),
    });

    await runCycle(harness, buildRunInput());

    expect(harness.launches.length).toBeGreaterThanOrEqual(2);
    expect(harness.concurrency.maxInFlight).toBe(1);
  });

  it('passes each later launch every URL and per-token count that earlier launches in the cycle reported as spawned', async () => {
    const plan = new Map<number, LaunchScript>([
      [0, spawnPlan([issueUrlFor(11), issueUrlFor(12)], { 'token-a': 2 })],
      [2, spawnPlan([issueUrlFor(13)], { 'token-a': 1, 'token-b': 1 })],
      [4, spawnPlan([issueUrlFor(14)], { 'token-b': 1 })],
    ]);
    const harness = buildHarness({
      runSlowSweep: true,
      launchScript: (launchIndex) => plan.get(launchIndex) ?? NO_EFFECT_LAUNCH,
    });

    await runCycle(harness, buildRunInput());

    expect(harness.launches.length).toBeGreaterThan(4);
    const actual = harness.launches.map((launch) => ({
      issueUrls: launch.preSpawnedIssueUrls,
      countByToken: launch.preSpawnedCountByToken,
    }));
    const expected = harness.launches.map((_, launchIndex) =>
      reportedBeforeLaunch(plan, launchIndex),
    );
    expect(actual).toEqual(expected);
  });

  it('includes a URL spawned by an earlier launch in the preSpawned set of every later launch of the cycle', async () => {
    const spawnedUrl = issueUrlFor(21);
    const rows = [
      { name: 'spawned by the first launch', spawningLaunchIndex: 0 },
      { name: 'spawned by a later launch', spawningLaunchIndex: 2 },
    ];
    const outcomes: {
      name: string;
      hasLaterLaunch: boolean;
      laterLaunchesReceiveUrl: boolean;
      earlierLaunchesDoNotReceiveUrl: boolean;
    }[] = [];
    for (const row of rows) {
      const harness = buildHarness({
        runSlowSweep: true,
        launchScript: (launchIndex) =>
          launchIndex === row.spawningLaunchIndex
            ? spawnPlan([spawnedUrl], { 'token-a': 1 })
            : NO_EFFECT_LAUNCH,
      });

      await runCycle(harness, buildRunInput());

      outcomes.push({
        name: row.name,
        hasLaterLaunch: harness.launches.length > row.spawningLaunchIndex + 1,
        laterLaunchesReceiveUrl: harness.launches.every(
          (launch, launchIndex) =>
            launchIndex <= row.spawningLaunchIndex ||
            launch.preSpawnedIssueUrls.includes(spawnedUrl),
        ),
        earlierLaunchesDoNotReceiveUrl: harness.launches.every(
          (launch, launchIndex) =>
            launchIndex > row.spawningLaunchIndex ||
            !launch.preSpawnedIssueUrls.includes(spawnedUrl),
        ),
      });
    }
    expect(outcomes).toEqual(
      rows.map((row) => ({
        name: row.name,
        hasLaterLaunch: true,
        laterLaunchesReceiveUrl: true,
        earlierLaunchesDoNotReceiveUrl: true,
      })),
    );
  });

  it('keeps repeating after a failed launch, rejects once with every failure message, and launches nothing after the cycle has ended', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = buildHarness({
      runSlowSweep: true,
      launchScript: (launchIndex) => {
        if (launchIndex === 1) {
          return {
            ...NO_EFFECT_LAUNCH,
            error: new Error('repeat launch 2 failed'),
          };
        }
        if (launchIndex === 3) {
          return {
            ...NO_EFFECT_LAUNCH,
            error: new Error('repeat launch 4 failed'),
          };
        }
        return NO_EFFECT_LAUNCH;
      },
    });

    const error: unknown = await runCycle(harness, buildRunInput()).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    const messages = collectErrorMessages(error).join('\n');
    expect(messages).toContain('repeat launch 2 failed');
    expect(messages).toContain('repeat launch 4 failed');
    expect(harness.launches.length).toBeGreaterThan(4);
    const launchesAtSettle = harness.launches.length;
    await harness.clock.runFor(10 * MINUTE_MS);
    expect(harness.launches.length).toBe(launchesAtSettle);
  });

  it('stops the repeat loop and waits for it when another step throws mid-cycle', async () => {
    const rows: {
      name: string;
      failureMessage: string;
      arrangeFailure: (harness: Harness) => void;
    }[] = [
      {
        name: 'rate limit cache update throws',
        failureMessage: 'rate limit cache update failed',
        arrangeFailure: (harness) => {
          harness.mocks.updateRateLimitCache.run.mockImplementation(
            async () => {
              await harness.clock.sleep(2 * MINUTE_MS);
              throw new Error('rate limit cache update failed');
            },
          );
        },
      },
      {
        name: 'issue no-status update throws',
        failureMessage: 'issue no-status update failed',
        arrangeFailure: (harness) => {
          harness.mocks.issueNoStatusUpdate.run.mockImplementation(async () => {
            await harness.clock.sleep(2 * MINUTE_MS);
            throw new Error('issue no-status update failed');
          });
        },
      },
    ];
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const outcomes: {
      name: string;
      rejectedWithFailure: boolean;
      launchedBeforeFailure: boolean;
      launchedAfterSettle: boolean;
    }[] = [];
    for (const row of rows) {
      const harness = buildHarness({ runSlowSweep: false });
      row.arrangeFailure(harness);

      const error: unknown = await runCycle(harness, buildRunInput()).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      const launchesAtSettle = harness.launches.length;
      await harness.clock.runFor(10 * MINUTE_MS);

      outcomes.push({
        name: row.name,
        rejectedWithFailure: collectErrorMessages(error).some((message) =>
          message.includes(row.failureMessage),
        ),
        launchedBeforeFailure: launchesAtSettle >= 2,
        launchedAfterSettle: harness.launches.length !== launchesAtSettle,
      });
    }
    expect(outcomes).toEqual(
      rows.map((row) => ({
        name: row.name,
        rejectedWithFailure: true,
        launchedBeforeFailure: true,
        launchedAfterSettle: false,
      })),
    );
  });

  it('reads the issue list once per cycle however many repeats the cycle makes', async () => {
    const harness = buildHarness({ runSlowSweep: true });

    await runCycle(harness, buildRunInput());

    expect(harness.launches.length).toBeGreaterThan(5);
    expect(harness.mocks.issueRepository.getAllIssues).toHaveBeenCalledTimes(1);
  });

  it('spaces repeats by the configured dispatch repeat interval', async () => {
    const rows = [30, 60];
    const outcomes: {
      intervalSeconds: number;
      gapsWithinInterval: boolean;
      repeatCountMatchesInterval: boolean;
    }[] = [];
    for (const intervalSeconds of rows) {
      const harness = buildHarness({ runSlowSweep: true });

      await runCycle(harness, buildRunInput(intervalSeconds));

      const intervalMs = intervalSeconds * SECOND_MS;
      outcomes.push({
        intervalSeconds,
        gapsWithinInterval: gapsBetweenLaunches(harness.launches).every(
          (gapMs) => gapMs <= intervalMs,
        ),
        repeatCountMatchesInterval:
          harness.launches.length >=
          Math.floor(SLOW_SWEEP_DURATION_MS / intervalMs),
      });
    }
    expect(outcomes).toEqual(
      rows.map((intervalSeconds) => ({
        intervalSeconds,
        gapsWithinInterval: true,
        repeatCountMatchesInterval: true,
      })),
    );
  });

  it('keeps an awaiting issue with a depended issue URL out of every launch that runs before the depended-issue restore finishes', async () => {
    const dependedIssueUrl = issueUrlFor(41);
    const ordinaryIssueUrl = issueUrlFor(42);
    const rows: {
      name: string;
      restoreOutcome: 'reports failure' | 'throws';
    }[] = [
      {
        name: 'restore reports the issue as failed',
        restoreOutcome: 'reports failure',
      },
      { name: 'restore throws', restoreOutcome: 'throws' },
    ];
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const outcomes: {
      name: string;
      restoreRan: boolean;
      launchedBeforeRestoreEnd: boolean;
      dependedDispatchedBeforeRestoreEnd: boolean;
      ordinaryDispatchedBeforeSweepEnd: boolean;
    }[] = [];
    for (const row of rows) {
      const harness = buildHarness({
        runSlowSweep: true,
        issues: [
          buildIssue({
            url: dependedIssueUrl,
            number: 41,
            status: AWAITING_WORKSPACE_STATUS_NAME,
            agent: 'chore',
            dependedIssueUrls: [issueUrlFor(99)],
          }),
          buildIssue({
            url: ordinaryIssueUrl,
            number: 42,
            status: AWAITING_WORKSPACE_STATUS_NAME,
            agent: 'chore',
          }),
        ],
      });
      harness.mocks.dependedIssueURLRestore.run.mockImplementation(
        async (params) => {
          await harness.clock.sleep(2 * MINUTE_MS);
          harness.marks.restoreEndMs = harness.clock.nowMs;
          if (row.restoreOutcome === 'throws') {
            throw new Error('depended issue restore failed');
          }
          params.onIssueRestoreFailed?.(dependedIssueUrl);
        },
      );

      await runCycle(harness, buildRunInput()).catch(() => undefined);

      const restoreEndMs = harness.marks.restoreEndMs;
      const launchesBeforeRestoreEnd = harness.launches.filter(
        (launch) => launch.atMs < restoreEndMs,
      );
      outcomes.push({
        name: row.name,
        restoreRan: !Number.isNaN(restoreEndMs),
        launchedBeforeRestoreEnd: launchesBeforeRestoreEnd.length > 0,
        dependedDispatchedBeforeRestoreEnd: launchesBeforeRestoreEnd.some(
          (launch) => launch.dispatchableIssueUrls.includes(dependedIssueUrl),
        ),
        ordinaryDispatchedBeforeSweepEnd: harness.launches.some(
          (launch) =>
            launch.atMs < harness.marks.slowSweepEndMs &&
            launch.dispatchableIssueUrls.includes(ordinaryIssueUrl),
        ),
      });
    }
    expect(outcomes).toEqual(
      rows.map((row) => ({
        name: row.name,
        restoreRan: true,
        launchedBeforeRestoreEnd: true,
        dependedDispatchedBeforeRestoreEnd: false,
        ordinaryDispatchedBeforeSweepEnd: true,
      })),
    );
  });

  it('starts the interrupted-task revert before the first start launch has resolved', async () => {
    const firstLaunchGate = deferred();
    const awaitingIssue = buildIssue({
      url: issueUrlFor(43),
      number: 43,
      status: AWAITING_WORKSPACE_STATUS_NAME,
      agent: 'chore',
    });
    const harness = buildHarness({
      runSlowSweep: false,
      issues: [awaitingIssue],
      launchScript: (launchIndex) =>
        launchIndex === 0
          ? { ...NO_EFFECT_LAUNCH, gate: firstLaunchGate.promise }
          : NO_EFFECT_LAUNCH,
    });
    const runPromise = harness.useCase.run(buildRunInput());

    await advanceUntil(
      harness.clock,
      () => harness.mocks.revertOrphaned.run.mock.calls.length > 0,
    );
    const outcome = {
      firstLaunchStarted: harness.launches.length > 0,
      revertStartedWhileFirstLaunchPending:
        harness.mocks.revertOrphaned.run.mock.calls.length > 0 &&
        !firstLaunchGate.isSettled(),
    };
    firstLaunchGate.release();
    await runVirtual(harness.clock, runPromise);

    expect(outcome).toEqual({
      firstLaunchStarted: true,
      revertStartedWhileFirstLaunchPending: true,
    });
  });

  it('tells the concurrent orphan revert which issue is still in flight', async () => {
    const firstLaunchGate = deferred();
    const awaitingIssue = buildIssue({
      url: issueUrlFor(44),
      number: 44,
      status: AWAITING_WORKSPACE_STATUS_NAME,
      agent: 'chore',
    });
    const harness = buildHarness({
      issues: [awaitingIssue],
      launchScript: (launchIndex) =>
        launchIndex === 0
          ? { ...NO_EFFECT_LAUNCH, gate: firstLaunchGate.promise }
          : NO_EFFECT_LAUNCH,
    });
    const runPromise = harness.useCase.run(buildRunInput());

    await advanceUntil(
      harness.clock,
      () => harness.mocks.revertOrphaned.run.mock.calls.length > 0,
    );
    expect(harness.mocks.revertOrphaned.run).toHaveBeenCalledWith(
      expect.objectContaining({
        inFlightIssueUrls: expect.arrayContaining([awaitingIssue.url]),
      }),
    );

    firstLaunchGate.release();
    await runVirtual(harness.clock, runPromise);
  });
});
