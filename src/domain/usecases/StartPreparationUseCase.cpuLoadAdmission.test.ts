import { mock } from 'jest-mock-extended';
import type { Project } from '../entities/Project';
import type { ClaudeTokenUsageRepository } from './adapter-interfaces/ClaudeTokenUsageRepository';
import type {
  DispatchHostLoadReading,
  DispatchHostLoadRepository,
} from './adapter-interfaces/DispatchHostLoadRepository';
import type { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import {
  MAX_CONCURRENT_AW_LAUNCHES_PER_RUN,
  StartPreparationUseCase,
} from './StartPreparationUseCase';
import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';

const ISSUE_URL = 'https://github.com/user/repo/issues/1';

type RunCommandCall = Parameters<LocalCommandRunner['runCommand']>;

const workerLaunchCallsOf = (calls: RunCommandCall[]): RunCommandCall[] =>
  calls.filter(([program]) => program === 'aw');

const createCpuLoadHarness = (withDispatchHostLoads = true) => {
  const base = createHarness([0, 0]);
  const runCommand = jest
    .fn<ReturnType<LocalCommandRunner['runCommand']>, RunCommandCall>()
    .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
  const localCommandRunner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: jest.fn(),
  };
  const reserveTokenLaunchSlot = jest.fn().mockResolvedValue(true);
  const claudeTokenUsageRepository: ClaudeTokenUsageRepository = {
    ...base.claudeTokenUsageRepository,
    reserveTokenLaunchSlot,
  };
  const getDispatchHostLoads = jest.fn<
    Promise<DispatchHostLoadReading[]>,
    [{ localOnly: boolean }]
  >();
  const dispatchHostLoadRepository: DispatchHostLoadRepository = {
    getDispatchHostLoads,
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
    withDispatchHostLoads ? dispatchHostLoadRepository : null,
  );
  return {
    ...base,
    localCommandRunner,
    runCommand,
    claudeTokenUsageRepository,
    reserveTokenLaunchSlot,
    dispatchHostLoadRepository,
    getDispatchHostLoads,
    useCase,
  };
};

const waitForRunCommandCalls = async (
  runCommand: jest.Mock,
  expectedCount: number,
): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (runCommand.mock.calls.length >= expectedCount) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

describe('StartPreparationUseCase dispatch-host load admission', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('pins the existing admitted dispatch when the repository is null', async () => {
    const harness = createCpuLoadHarness(false);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.runCommand).toHaveBeenCalledWith(
      'aw',
      expect.arrayContaining([ISSUE_URL]),
      expect.anything(),
    );
    expect(harness.getDispatchHostLoads).not.toHaveBeenCalled();
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      '2',
    );
  });

  it('probes immediately before the Preparation write and aw launch', async () => {
    const harness = createCpuLoadHarness();
    harness.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 1, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    const awLaunchIndex = harness.runCommand.mock.calls.findIndex(
      ([program, args]) => program === 'aw' && args.includes(ISSUE_URL),
    );
    expect(
      harness.getDispatchHostLoads.mock.invocationCallOrder[0],
    ).toBeLessThan(
      harness.issueRepository.updateStatus.mock.invocationCallOrder[0],
    );
    expect(
      harness.getDispatchHostLoads.mock.invocationCallOrder[0],
    ).toBeLessThan(harness.runCommand.mock.invocationCallOrder[awLaunchIndex]);
  });

  it('waits for a launch slot before writing Preparation for the next candidate', async () => {
    const candidateCount = MAX_CONCURRENT_AW_LAUNCHES_PER_RUN + 1;
    const harness = createCpuLoadHarness();
    const storyMap =
      await harness.issueRepository.getStoryObjectMap(mock<Project>());
    const story = storyMap.get('Default Story');
    if (story === undefined) {
      throw new Error('The test fixture has no Default Story');
    }
    story.issues = Array.from({ length: candidateCount }, (_, index) => ({
      ...story.issues[0],
      number: index + 1,
      url: `https://github.com/user/repo/issues/${index + 1}`,
      itemId: `item-${index + 1}`,
    }));
    harness.issueRepository.get.mockImplementation(
      async (url) => story.issues.find((issue) => issue.url === url) ?? null,
    );
    const candidateUrl =
      story.issues[candidateCount - 1]?.url ??
      'https://github.com/user/repo/issues/missing';
    const launchResults = Array.from({ length: candidateCount }, () => {
      let resolve!: (result: {
        stdout: string;
        stderr: string;
        exitCode: number;
      }) => void;
      const promise = new Promise<{
        stdout: string;
        stderr: string;
        exitCode: number;
      }>((nextResolve) => {
        resolve = nextResolve;
      });
      return { promise, resolve };
    });
    let launchIndex = 0;
    harness.runCommand.mockImplementation(
      () =>
        launchResults[launchIndex++]?.promise ??
        Promise.resolve({
          stdout: '',
          stderr: '',
          exitCode: 0,
        }),
    );
    harness.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 1, cpuCount: 4 },
    ]);

    const run = harness.useCase.run({
      ...parameters,
      maximumPreparingIssuesCount: candidateCount,
      normalConcurrentLimit: candidateCount,
    });
    await waitForRunCommandCalls(
      harness.runCommand,
      MAX_CONCURRENT_AW_LAUNCHES_PER_RUN,
    );

    expect(
      harness.issueRepository.updateStatus.mock.calls.some(
        ([, issue, statusOptionId]) =>
          issue.url === candidateUrl && statusOptionId === '2',
      ),
    ).toBe(false);

    launchResults[0]?.resolve({ stdout: '', stderr: '', exitCode: 0 });
    await waitForRunCommandCalls(
      harness.runCommand,
      MAX_CONCURRENT_AW_LAUNCHES_PER_RUN + 1,
    );
    expect(
      harness.issueRepository.updateStatus.mock.calls.some(
        ([, issue, statusOptionId]) =>
          issue.url === candidateUrl && statusOptionId === '2',
      ),
    ).toBe(true);

    launchResults
      .slice(1)
      .forEach(({ resolve }) =>
        resolve({ stdout: '', stderr: '', exitCode: 0 }),
      );
    await run;
  });

  it.each([
    { load1: 12, admitted: true },
    { load1: 12.01, admitted: false },
  ])(
    'uses cpuCount * 3 as the inclusive admission boundary',
    async ({ load1, admitted }) => {
      const harness = createCpuLoadHarness();
      harness.getDispatchHostLoads.mockResolvedValue([
        { hostName: 'local', load1, cpuCount: 4 },
      ]);

      await harness.useCase.run({
        ...parameters,
        onlyIssueUrls: new Set([ISSUE_URL]),
      });

      expect(harness.getDispatchHostLoads).toHaveBeenCalledWith({
        localOnly: false,
      });
      expect(workerLaunchCallsOf(harness.runCommand.mock.calls)).toHaveLength(
        admitted ? 1 : 0,
      );
    },
  );

  it('admits when any dispatch host is at or below its threshold and passes all admitting hosts', async () => {
    const harness = createCpuLoadHarness();
    harness.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'delegated-a', load1: 1, cpuCount: 4 },
      { hostName: 'delegated-b', load1: 12, cpuCount: 4 },
      { hostName: 'local', load1: 13, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    const [launch] = workerLaunchCallsOf(harness.runCommand.mock.calls);
    expect(launch?.[2]?.env).toMatchObject({
      AW_CPU_LOAD_ADMITTED_HOSTS: 'delegated-a delegated-b',
    });
  });

  it('refuses an overloaded target without Preparation, aw, or token reservation', async () => {
    const harness = createCpuLoadHarness();
    harness.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 13, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(harness.reserveTokenLaunchSlot).not.toHaveBeenCalled();
    expect(workerLaunchCallsOf(harness.runCommand.mock.calls)).toHaveLength(0);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining(ISSUE_URL),
    );
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('local 13 4'),
    );
  });

  it('remembers a refusal per target and still probes a different target', async () => {
    const harness = createCpuLoadHarness();
    harness.getDispatchHostLoads
      .mockResolvedValueOnce([
        { hostName: 'delegated', load1: 13, cpuCount: 4 },
      ])
      .mockResolvedValueOnce([{ hostName: 'local', load1: 13, cpuCount: 4 }]);
    const storyMap =
      await harness.issueRepository.getStoryObjectMap(mock<Project>());
    const story = storyMap.get('Default Story');
    if (story === undefined) {
      throw new Error('The test fixture has no Default Story');
    }
    story.issues.push({
      ...story.issues[1],
      number: 3,
      url: 'https://github.com/user/repo/issues/3',
      itemId: 'item-3',
      labels: ['category:impl', 'run-on:main-machine'],
    });

    await harness.useCase.run({ ...parameters });

    expect(harness.getDispatchHostLoads).toHaveBeenNthCalledWith(1, {
      localOnly: false,
    });
    expect(harness.getDispatchHostLoads).toHaveBeenNthCalledWith(2, {
      localOnly: true,
    });
    expect(harness.getDispatchHostLoads).toHaveBeenCalledTimes(2);
  });

  it('measures once per pass, not once per candidate, after an admitted candidate', async () => {
    const harness = createCpuLoadHarness();
    harness.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 1, cpuCount: 4 },
    ]);

    await harness.useCase.run({ ...parameters });

    expect(harness.getDispatchHostLoads).toHaveBeenCalledTimes(1);
  });

  it('passes localOnly for run-on:main-machine and keeps the aw local-only pin', async () => {
    const harness = createCpuLoadHarness();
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
    harness.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 1, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.getDispatchHostLoads).toHaveBeenCalledWith({
      localOnly: true,
    });
    const [launch] = workerLaunchCallsOf(harness.runCommand.mock.calls);
    expect(launch?.[2]?.env).toMatchObject({ AW_RUN_LOCAL_ONLY: '1' });
  });

  it('warns once and skips the issue without writing Preparation or launching when probing is rejected', async () => {
    const harness = createCpuLoadHarness();
    harness.getDispatchHostLoads.mockRejectedValue(
      new Error('probe unavailable'),
    );

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      `The dispatch host load probe for ${ISSUE_URL} failed: probe unavailable`,
    );
    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(workerLaunchCallsOf(harness.runCommand.mock.calls)).toHaveLength(0);
  });

  it('does not re-probe and skips every candidate of a target after a probe failure, without writing Preparation or launching', async () => {
    const harness = createCpuLoadHarness();
    harness.getDispatchHostLoads.mockRejectedValue(
      new Error('probe unavailable'),
    );

    await harness.useCase.run({ ...parameters });

    expect(harness.getDispatchHostLoads).toHaveBeenCalledTimes(1);
    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(workerLaunchCallsOf(harness.runCommand.mock.calls)).toHaveLength(0);
  });

  it('probes the dispatch admission once per pass and starts the admitted launches without waiting for each other', async () => {
    const candidateCount = 3;
    const harness = createCpuLoadHarness();
    const storyMap =
      await harness.issueRepository.getStoryObjectMap(mock<Project>());
    const story = storyMap.get('Default Story');
    if (story === undefined) {
      throw new Error('The test fixture has no Default Story');
    }
    story.issues = Array.from({ length: candidateCount }, (_, index) => ({
      ...story.issues[0],
      number: index + 1,
      url: `https://github.com/user/repo/issues/${index + 1}`,
      itemId: `item-${index + 1}`,
    }));
    harness.issueRepository.get.mockImplementation(
      async (url) => story.issues.find((issue) => issue.url === url) ?? null,
    );
    harness.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 1, cpuCount: 4 },
    ]);
    const releases: Array<() => void> = [];
    harness.runCommand.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ stdout: '', stderr: '', exitCode: 0 }));
        }),
    );

    const run = harness.useCase.run({
      ...parameters,
      maximumPreparingIssuesCount: candidateCount,
      normalConcurrentLimit: candidateCount,
      onlyIssueUrls: new Set(story.issues.map((issue) => issue.url)),
    });
    await waitForRunCommandCalls(harness.runCommand, candidateCount);

    expect(harness.runCommand).toHaveBeenCalledTimes(candidateCount);
    expect(harness.getDispatchHostLoads).toHaveBeenCalledTimes(1);

    releases.forEach((release) => release());
    await run;
  });
});
