import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import type { WorkerLaunchHostLock } from './adapter-interfaces/WorkerLaunchHostLock';
import type { WorkerLaunchHostPauseStore } from './adapter-interfaces/WorkerLaunchHostPauseStore';
import type {
  WorkerLaunchHostSelection,
  WorkerLaunchHostSelector,
} from './adapter-interfaces/WorkerLaunchHostSelector';
import {
  StartPreparationUseCase,
  WORKER_LAUNCH_HOST_PAUSE_MILLISECONDS,
} from './StartPreparationUseCase';
import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';

const ISSUE_URL = 'https://github.com/user/repo/issues/1';
const AWAITING_WORKSPACE_OPTION_ID = '1';
const PREPARATION_OPTION_ID = '2';

type RunCommandCall = Parameters<LocalCommandRunner['runCommand']>;
type SelectParams = { localOnly: boolean; excludedHostNames: string[] };

const awCallsOf = (calls: RunCommandCall[]): RunCommandCall[] =>
  calls.filter(([program]) => program === 'aw');

const createWorkerLaunchHarness = (params: {
  selectFor: (selectParams: SelectParams) => WorkerLaunchHostSelection;
  awExitCodes: number[];
  withAdmission?: boolean;
}) => {
  const base = createHarness([0, 0]);
  const awExitCodes = [...params.awExitCodes];
  const runCommand = jest.fn<
    ReturnType<LocalCommandRunner['runCommand']>,
    RunCommandCall
  >(async (program: string) => ({
    stdout: '',
    stderr: '',
    exitCode: program === 'aw' ? (awExitCodes.shift() ?? 0) : 0,
  }));
  const localCommandRunner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: jest.fn(),
  };
  const claudeTokenUsageRepository: ClaudeTokenUsageRepository = {
    ...base.claudeTokenUsageRepository,
    reserveTokenLaunchSlot: jest.fn().mockResolvedValue(true),
  };
  const select = jest.fn<Promise<WorkerLaunchHostSelection>, [SelectParams]>(
    async (selectParams) => params.selectFor(selectParams),
  );
  const releaseLock = jest.fn();
  const acquire = jest.fn<Promise<() => void>, [string]>(
    async () => releaseLock,
  );
  const pause = jest.fn<void, [string, number]>();
  const pausedHostNames = jest.fn<string[], [number]>(() => []);
  const selector: WorkerLaunchHostSelector = { select };
  const lock: WorkerLaunchHostLock = { acquire };
  const pauseStore: WorkerLaunchHostPauseStore = {
    pausedHostNames,
    pause,
  };
  const useCase = new StartPreparationUseCase(
    base.projectRepository,
    base.issueRepository,
    localCommandRunner,
    claudeTokenUsageRepository,
    base.takeOwnershipSpawnRepository,
    base.gitHubGraphqlRateLimitRepository,
    base.issueLatestSessionBranchRepository,
    undefined,
    undefined,
    undefined,
    undefined,
    params.withAdmission === false ? null : { selector, lock, pauseStore },
  );
  return {
    ...base,
    runCommand,
    select,
    acquire,
    pause,
    pausedHostNames,
    releaseLock,
    useCase,
  };
};

const admitted = (launchHost: string): WorkerLaunchHostSelection => ({
  launchHost,
  refusals: [],
});

describe('StartPreparationUseCase worker launch host selection', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('keeps the aw call as before when no selector is configured', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: () => admitted('unused'),
      awExitCodes: [0],
      withAdmission: false,
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    const [launch] = awCallsOf(harness.runCommand.mock.calls);
    expect(launch?.[2]?.env).not.toHaveProperty('AW_LAUNCH_ID');
    expect(launch?.[2]?.env).not.toHaveProperty('AW_LAUNCH_HOST');
    expect(harness.select).not.toHaveBeenCalled();
  });

  it('selects and locks before the Preparation write, then pins the admitted host and drops the load-average variable', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: () => admitted('remote-a'),
      awExitCodes: [0],
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    const [launch] = awCallsOf(harness.runCommand.mock.calls);
    expect(launch?.[2]?.env).toMatchObject({ AW_LAUNCH_HOST: 'remote-a' });
    expect(launch?.[2]?.env).not.toHaveProperty('AW_CPU_LOAD_ADMITTED_HOSTS');
    expect(harness.acquire).toHaveBeenCalledWith('remote-a');
    expect(harness.releaseLock).toHaveBeenCalledTimes(1);
    expect(harness.select.mock.invocationCallOrder[0]).toBeLessThan(
      harness.issueRepository.updateStatus.mock.invocationCallOrder[0] ??
        Number.POSITIVE_INFINITY,
    );
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      PREPARATION_OPTION_ID,
    );
  });

  it('writes nothing, launches nothing, and remembers the refusal for the same dispatch target', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: () => ({
        launchHost: null,
        refusals: [{ host: 'local', reasons: ['memory'] }],
      }),
      awExitCodes: [],
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.select).toHaveBeenCalledTimes(1);
    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(awCallsOf(harness.runCommand.mock.calls)).toHaveLength(0);
  });

  it('removes a failed host from the candidates and launches the same task on the next eligible host', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: ({ excludedHostNames }) =>
        admitted(excludedHostNames.includes('remote-a') ? 'local' : 'remote-a'),
      awExitCodes: [1, 0],
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    const launches = awCallsOf(harness.runCommand.mock.calls);
    expect(launches).toHaveLength(2);
    expect(launches[0]?.[2]?.env).toMatchObject({ AW_LAUNCH_HOST: 'remote-a' });
    expect(launches[1]?.[2]?.env).toMatchObject({ AW_LAUNCH_HOST: 'local' });
    expect(launches[0]?.[2]?.env?.AW_LAUNCH_ID).not.toBe(
      launches[1]?.[2]?.env?.AW_LAUNCH_ID,
    );
    expect(harness.select).toHaveBeenLastCalledWith({
      localOnly: false,
      excludedHostNames: ['remote-a'],
    });
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledTimes(1);
  });

  it('pauses the host whose aw failed, for the pause length, before it moves the task on', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: ({ excludedHostNames }) =>
        admitted(excludedHostNames.includes('remote-a') ? 'local' : 'remote-a'),
      awExitCodes: [1, 0],
    });
    const before = Date.now();

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.pause).toHaveBeenCalledTimes(1);
    const [pausedHost, untilEpochMilliseconds] =
      harness.pause.mock.calls[0] ?? [];
    expect(pausedHost).toBe('remote-a');
    expect(untilEpochMilliseconds).toBeGreaterThanOrEqual(
      before + WORKER_LAUNCH_HOST_PAUSE_MILLISECONDS,
    );
    expect(harness.releaseLock).toHaveBeenCalledTimes(2);
  });

  it('waits for the preferred host lock instead of falling through to a later host while the preferred host is eligible', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: () => admitted('remote-a'),
      awExitCodes: [0],
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.acquire.mock.calls).toEqual([['remote-a']]);
    const launches = awCallsOf(harness.runCommand.mock.calls);
    expect(launches).toHaveLength(1);
    expect(launches[0]?.[2]?.env).toMatchObject({ AW_LAUNCH_HOST: 'remote-a' });
  });

  it('leaves out a host that is paused by another schedule process before selecting', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: ({ excludedHostNames }) =>
        admitted(excludedHostNames.includes('remote-a') ? 'local' : 'remote-a'),
      awExitCodes: [0],
    });
    harness.pausedHostNames.mockReturnValue(['remote-a']);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.select.mock.calls[0]?.[0]).toMatchObject({
      excludedHostNames: ['remote-a'],
    });
    const launches = awCallsOf(harness.runCommand.mock.calls);
    expect(launches[0]?.[2]?.env).toMatchObject({ AW_LAUNCH_HOST: 'local' });
  });

  it('returns the task to Awaiting Workspace without retrying when aw reports not started (exit 75)', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: () => admitted('remote-a'),
      awExitCodes: [75],
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(awCallsOf(harness.runCommand.mock.calls)).toHaveLength(1);
    expect(harness.select).toHaveBeenCalledTimes(3);
    expect(harness.issueRepository.updateStatus).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      AWAITING_WORKSPACE_OPTION_ID,
    );
  });

  it('reverts to Awaiting Workspace after one failed attempt when no other host is eligible', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: ({ excludedHostNames }) =>
        excludedHostNames.length === 0
          ? admitted('remote-a')
          : {
              launchHost: null,
              refusals: [{ host: 'local', reasons: ['cpu'] }],
            },
      awExitCodes: [1],
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(awCallsOf(harness.runCommand.mock.calls)).toHaveLength(1);
    expect(harness.issueRepository.updateStatus).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      AWAITING_WORKSPACE_OPTION_ID,
    );
  });

  it('passes localOnly to the selector for run-on:main-machine and keeps the aw local-only pin', async () => {
    const harness = createWorkerLaunchHarness({
      selectFor: () => admitted('local'),
      awExitCodes: [0],
    });
    const originalGetStoryObjectMap =
      harness.issueRepository.getStoryObjectMap.getMockImplementation();
    if (originalGetStoryObjectMap === undefined) {
      throw new Error('The test fixture has no story object map');
    }
    harness.issueRepository.getStoryObjectMap.mockImplementation(
      async (project) => {
        const map = await originalGetStoryObjectMap(project);
        for (const story of map.values()) {
          for (const issue of story.issues) {
            if (issue.url === ISSUE_URL) {
              issue.labels = ['category:impl', 'run-on:main-machine'];
            }
          }
        }
        return map;
      },
    );

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.select).toHaveBeenCalledWith({
      localOnly: true,
      excludedHostNames: [],
    });
    const [launch] = awCallsOf(harness.runCommand.mock.calls);
    expect(launch?.[2]?.env).toMatchObject({
      AW_RUN_LOCAL_ONLY: '1',
      AW_LAUNCH_HOST: 'local',
    });
  });
});
