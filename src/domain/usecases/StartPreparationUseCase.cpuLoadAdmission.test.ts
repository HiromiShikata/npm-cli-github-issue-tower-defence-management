import { mock } from 'jest-mock-extended';
import type { Project } from '../entities/Project';
import type { DispatchHostLoadRepository } from './adapter-interfaces/DispatchHostLoadRepository';
import { StartPreparationUseCase } from './StartPreparationUseCase';
import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';

const ISSUE_URL = 'https://github.com/user/repo/issues/1';

const createCpuLoadHarness = () => {
  const harness = createHarness([0, 0]);
  const dispatchHostLoadRepository = mock<DispatchHostLoadRepository>();
  harness.useCase = new StartPreparationUseCase(
    harness.projectRepository,
    harness.issueRepository,
    harness.localCommandRunner,
    harness.claudeTokenUsageRepository,
    harness.takeOwnershipSpawnRepository,
    harness.gitHubGraphqlRateLimitRepository,
    harness.issueLatestSessionBranchRepository,
    undefined,
    undefined,
    undefined,
    undefined,
    dispatchHostLoadRepository,
  );
  return { ...harness, dispatchHostLoadRepository };
};

describe('StartPreparationUseCase dispatch-host load admission', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('pins the existing admitted dispatch when the repository is null', async () => {
    const harness = createHarness([0]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledWith(
      'aw',
      expect.arrayContaining([ISSUE_URL]),
      expect.anything(),
    );
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      '2',
    );
  });

  it('probes immediately before the Preparation write and aw launch', async () => {
    const harness = createCpuLoadHarness();
    harness.dispatchHostLoadRepository.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 1, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(
      harness.dispatchHostLoadRepository.getDispatchHostLoads.mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      harness.issueRepository.updateStatus.mock.invocationCallOrder[0],
    );
    expect(
      harness.dispatchHostLoadRepository.getDispatchHostLoads.mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      harness.localCommandRunner.runCommand.mock.invocationCallOrder[
        harness.localCommandRunner.runCommand.mock.calls.findIndex(
          ([command, args]) => command === 'aw' && args[0] === ISSUE_URL,
        )
      ],
    );
  });

  it.each([
    { load1: 12, admitted: true },
    { load1: 12.01, admitted: false },
  ])(
    'uses cpuCount * 3 as the inclusive admission boundary',
    async ({ load1, admitted }) => {
      const harness = createCpuLoadHarness();
      harness.dispatchHostLoadRepository.getDispatchHostLoads.mockResolvedValue(
        [{ hostName: 'local', load1, cpuCount: 4 }],
      );

      await harness.useCase.run({
        ...parameters,
        onlyIssueUrls: new Set([ISSUE_URL]),
      });

      expect(
        harness.dispatchHostLoadRepository.getDispatchHostLoads,
      ).toHaveBeenCalledWith({
        localOnly: false,
      });
      const workerLaunches =
        harness.localCommandRunner.runCommand.mock.calls.filter(
          ([command, args]) => command === 'aw' && args[0] === ISSUE_URL,
        );
      expect(workerLaunches).toHaveLength(admitted ? 1 : 0);
    },
  );

  it('admits when any dispatch host is at or below its threshold and passes all admitting hosts', async () => {
    const harness = createCpuLoadHarness();
    harness.dispatchHostLoadRepository.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'delegated-a', load1: 1, cpuCount: 4 },
      { hostName: 'delegated-b', load1: 12, cpuCount: 4 },
      { hostName: 'local', load1: 13, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledWith(
      'aw',
      expect.arrayContaining([ISSUE_URL]),
      expect.objectContaining({
        env: expect.objectContaining({
          AW_CPU_LOAD_ADMITTED_HOSTS: 'delegated-a delegated-b',
        }),
      }),
    );
  });

  it('refuses an overloaded target without Preparation, aw, or token reservation', async () => {
    const harness = createCpuLoadHarness();
    harness.dispatchHostLoadRepository.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 13, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(
      harness.claudeTokenUsageRepository.reserveTokenLaunchSlot,
    ).not.toHaveBeenCalled();
    expect(
      harness.localCommandRunner.runCommand.mock.calls.some(
        ([command, args]) => command === 'aw' && args[0] === ISSUE_URL,
      ),
    ).toBe(false);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining(ISSUE_URL),
    );
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('local 13 4'),
    );
  });

  it('remembers a refusal per target and still probes a different target', async () => {
    const harness = createCpuLoadHarness();
    harness.dispatchHostLoadRepository.getDispatchHostLoads
      .mockResolvedValueOnce([
        { hostName: 'delegated', load1: 13, cpuCount: 4 },
      ])
      .mockResolvedValueOnce([{ hostName: 'local', load1: 13, cpuCount: 4 }]);
    const storyMap = await harness.issueRepository.getStoryObjectMap(
      {} as Project,
    );
    const story = storyMap.get('Default Story')!;
    story.issues.push({
      ...story.issues[1],
      number: 3,
      url: 'https://github.com/user/repo/issues/3',
      itemId: 'item-3',
      labels: ['category:impl', 'run-on:main-machine'],
    });

    await harness.useCase.run({ ...parameters });

    expect(
      harness.dispatchHostLoadRepository.getDispatchHostLoads,
    ).toHaveBeenNthCalledWith(1, { localOnly: false });
    expect(
      harness.dispatchHostLoadRepository.getDispatchHostLoads,
    ).toHaveBeenNthCalledWith(2, { localOnly: true });
    expect(
      harness.dispatchHostLoadRepository.getDispatchHostLoads,
    ).toHaveBeenCalledTimes(2);
  });

  it('measures again after an admitted candidate', async () => {
    const harness = createCpuLoadHarness();
    harness.dispatchHostLoadRepository.getDispatchHostLoads
      .mockResolvedValueOnce([{ hostName: 'local', load1: 1, cpuCount: 4 }])
      .mockResolvedValueOnce([{ hostName: 'local', load1: 13, cpuCount: 4 }]);

    await harness.useCase.run({ ...parameters });

    expect(
      harness.dispatchHostLoadRepository.getDispatchHostLoads,
    ).toHaveBeenCalledTimes(2);
  });

  it('passes localOnly for run-on:main-machine and does not add the probe flag to aw', async () => {
    const harness = createCpuLoadHarness();
    const originalGetStoryObjectMap =
      harness.issueRepository.getStoryObjectMap.getMockImplementation();
    harness.issueRepository.getStoryObjectMap.mockImplementation(
      async (project) => {
        const map = await originalGetStoryObjectMap!(project);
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
    harness.dispatchHostLoadRepository.getDispatchHostLoads.mockResolvedValue([
      { hostName: 'local', load1: 1, cpuCount: 4 },
    ]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(
      harness.dispatchHostLoadRepository.getDispatchHostLoads,
    ).toHaveBeenCalledWith({
      localOnly: true,
    });
    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledWith(
      'aw',
      expect.arrayContaining([ISSUE_URL]),
      expect.objectContaining({
        env: expect.not.objectContaining({ AW_RUN_LOCAL_ONLY: '1' }),
      }),
    );
  });

  it('warns once and proceeds without the admission environment when probing is rejected', async () => {
    const harness = createCpuLoadHarness();
    harness.dispatchHostLoadRepository.getDispatchHostLoads.mockRejectedValue(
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
    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledWith(
      'aw',
      expect.arrayContaining([ISSUE_URL]),
      expect.objectContaining({
        env: expect.not.objectContaining({
          AW_CPU_LOAD_ADMITTED_HOSTS: expect.anything(),
        }),
      }),
    );
  });
});
