import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';
import type { Project } from '../entities/Project';

const ISSUE_URL = 'https://github.com/user/repo/issues/1';

describe('StartPreparationUseCase CPU-load admission contract', () => {
  let consoleLogSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleLogSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('pins the existing admitted dispatch: it still launches aw for an eligible issue', async () => {
    const harness = createHarness([0]);

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(
      harness.localCommandRunner.runCommand.mock.calls.some(
        ([command, args]) => command === 'aw' && args[0] === ISSUE_URL,
      ),
    ).toBe(true);
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      '2',
    );
  });

  it('measures dispatch-host load before writing Preparation and launching aw', async () => {
    const harness = createHarness([0]);
    harness.localCommandRunner.runCommand.mockImplementation(
      async (command, args) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load'
          ? { stdout: 'local 1 4\n', stderr: '', exitCode: 0 }
          : { stdout: '', stderr: '', exitCode: 0 },
    );

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.localCommandRunner.runCommand).toHaveBeenNthCalledWith(
      1,
      'aw',
      ['--print-dispatch-host-load'],
      expect.objectContaining({ timeout: 60000 }),
    );
    expect(harness.localCommandRunner.runCommand).toHaveBeenNthCalledWith(
      2,
      'aw',
      expect.arrayContaining([ISSUE_URL]),
      expect.objectContaining({
        env: expect.objectContaining({ AW_CPU_LOAD_ADMITTED_HOSTS: 'local' }),
      }),
    );
  });

  it('refuses an overloaded dispatch host without Preparation, token reservation, or aw', async () => {
    const harness = createHarness([0]);
    harness.localCommandRunner.runCommand.mockResolvedValue({
      stdout: 'local 13 4\n',
      stderr: '',
      exitCode: 0,
    });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.localCommandRunner.runCommand).toHaveBeenCalledWith(
      'aw',
      ['--print-dispatch-host-load'],
      expect.objectContaining({ timeout: 60000 }),
    );
    expect(
      harness.localCommandRunner.runCommand.mock.calls.some(
        ([command, args]) => command === 'aw' && args[0] === ISSUE_URL,
      ),
    ).toBe(false);
    expect(harness.issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(
      harness.claudeTokenUsageRepository.reserveTokenLaunchSlot,
    ).not.toHaveBeenCalled();
    expect(
      consoleLogSpy.mock.calls.some(
        ([line]) =>
          typeof line === 'string' &&
          line.includes(ISSUE_URL) &&
          line.includes('local 13 4'),
      ),
    ).toBe(true);
  });

  it('passes AW_RUN_LOCAL_ONLY to the load probe and worker launch for a main-machine issue', async () => {
    const harness = createHarness([0]);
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
    harness.localCommandRunner.runCommand.mockImplementation(
      async (command, args) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load'
          ? { stdout: 'local 1 4\n', stderr: '', exitCode: 0 }
          : { stdout: '', stderr: '', exitCode: 0 },
    );

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.localCommandRunner.runCommand.mock.calls[0][2]).toEqual(
      expect.objectContaining({
        env: { AW_RUN_LOCAL_ONLY: '1' },
        timeout: 60000,
      }),
    );
    expect(harness.localCommandRunner.runCommand.mock.calls[1][2]).toEqual(
      expect.objectContaining({
        env: expect.objectContaining({
          AW_RUN_LOCAL_ONLY: '1',
          AW_CPU_LOAD_ADMITTED_HOSTS: 'local',
        }),
      }),
    );
  });

  it('keeps the existing dispatch path when the load probe fails', async () => {
    const harness = createHarness([0]);
    harness.localCommandRunner.runCommand
      .mockResolvedValueOnce({
        stdout: '',
        stderr: 'probe failed',
        exitCode: 1,
      })
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.localCommandRunner.runCommand.mock.calls[1][0]).toBe('aw');
    expect(harness.localCommandRunner.runCommand.mock.calls[1][2]).not.toEqual(
      expect.objectContaining({
        env: expect.objectContaining({ AW_CPU_LOAD_ADMITTED_HOSTS: 'local' }),
      }),
    );
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      '2',
    );
  });

  it.each([
    { load1: '12', admits: true },
    { load1: '12.01', admits: false },
  ])(
    'uses cpuCount * 3 as the inclusive admission boundary for load1 $load1',
    async ({ load1, admits }) => {
      const harness = createHarness([0]);
      harness.localCommandRunner.runCommand.mockImplementation(
        async (command, args) =>
          command === 'aw' && args[0] === '--print-dispatch-host-load'
            ? { stdout: `local ${load1} 4\n`, stderr: '', exitCode: 0 }
            : { stdout: '', stderr: '', exitCode: 0 },
      );

      await harness.useCase.run({
        ...parameters,
        onlyIssueUrls: new Set([ISSUE_URL]),
      });

      const awCalls = harness.localCommandRunner.runCommand.mock.calls.filter(
        ([command, args]) => command === 'aw' && args[0] === ISSUE_URL,
      );
      expect(awCalls).toHaveLength(admits ? 1 : 0);
      if (admits) {
        expect(awCalls[0][2]).toEqual(
          expect.objectContaining({
            env: expect.objectContaining({
              AW_CPU_LOAD_ADMITTED_HOSTS: 'local',
            }),
          }),
        );
      }
    },
  );

  it('admits when any printed dispatch host is at or below its threshold', async () => {
    const harness = createHarness([0]);
    harness.localCommandRunner.runCommand.mockImplementation(
      async (command, args) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load'
          ? {
              stdout: 'delegated-a 1 4\ndelegated-b 12 4\nlocal 13 4\n',
              stderr: '',
              exitCode: 0,
            }
          : { stdout: '', stderr: '', exitCode: 0 },
    );

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    expect(harness.localCommandRunner.runCommand).toHaveBeenNthCalledWith(
      1,
      'aw',
      ['--print-dispatch-host-load'],
      expect.objectContaining({ timeout: 60000 }),
    );
    expect(
      harness.localCommandRunner.runCommand.mock.calls.some(
        ([command, args, options]) =>
          command === 'aw' &&
          args[0] === ISSUE_URL &&
          options?.env?.AW_CPU_LOAD_ADMITTED_HOSTS ===
            'delegated-a delegated-b',
      ),
    ).toBe(true);
  });

  it('skips later refused candidates for the same target but probes a main-machine candidate', async () => {
    const harness = createHarness([0]);
    const storyMap = await harness.issueRepository.getStoryObjectMap(
      {} as Project,
    );
    const story = storyMap.get('Default Story')!;
    const mainMachineIssue = {
      ...story.issues[1],
      url: 'https://github.com/user/repo/issues/3',
      number: 3,
      itemId: 'item-3',
      labels: ['category:impl', 'run-on:main-machine'],
    };
    story.issues.push(mainMachineIssue);
    harness.issueRepository.get.mockImplementation(
      async (url) => story.issues.find((issue) => issue.url === url) ?? null,
    );
    harness.issueRepository.getIssueByUrl.mockImplementation(
      async (url) => story.issues.find((issue) => issue.url === url) ?? null,
    );
    harness.localCommandRunner.runCommand.mockImplementation(
      async (command, args) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load'
          ? { stdout: 'local 13 4\n', stderr: '', exitCode: 0 }
          : { stdout: '', stderr: '', exitCode: 0 },
    );

    await harness.useCase.run({
      ...parameters,
      maximumPreparingIssuesCount: 3,
      onlyIssueUrls: new Set(story.issues.map((issue) => issue.url)),
    });

    const probeCalls = harness.localCommandRunner.runCommand.mock.calls.filter(
      ([command, args]) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load',
    );
    expect(probeCalls).toHaveLength(2);
    expect(probeCalls[0][2]).toEqual(expect.objectContaining({ env: {} }));
    expect(probeCalls[1][2]).toEqual(
      expect.objectContaining({ env: { AW_RUN_LOCAL_ONLY: '1' } }),
    );
  });

  it('measures an admitted reading again for the next candidate', async () => {
    const harness = createHarness([0]);
    let probeCount = 0;
    harness.localCommandRunner.runCommand.mockImplementation(
      async (command, args) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load'
          ? {
              stdout: `${probeCount++ === 0 ? 'local 1 4' : 'local 13 4'}\n`,
              stderr: '',
              exitCode: 0,
            }
          : { stdout: '', stderr: '', exitCode: 0 },
    );

    await harness.useCase.run({ ...parameters });

    const probeCalls = harness.localCommandRunner.runCommand.mock.calls.filter(
      ([command, args]) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load',
    );
    expect(probeCalls).toHaveLength(2);
  });

  it('proceeds without AW_CPU_LOAD_ADMITTED_HOSTS when the probe has unparsable output', async () => {
    const harness = createHarness([0]);
    harness.localCommandRunner.runCommand.mockImplementationOnce(
      async (command, args) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load'
          ? { stdout: 'not a host reading\n', stderr: '', exitCode: 0 }
          : { stdout: '', stderr: '', exitCode: 0 },
    );
    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });
    expect(
      harness.localCommandRunner.runCommand.mock.calls.filter(
        ([command, args]) =>
          command === 'aw' && args[0] === '--print-dispatch-host-load',
      ),
    ).toHaveLength(1);
    expect(
      harness.localCommandRunner.runCommand.mock.calls.some(
        ([command, args, options]) =>
          command === 'aw' &&
          args[0] === ISSUE_URL &&
          !options?.env?.AW_CPU_LOAD_ADMITTED_HOSTS,
      ),
    ).toBe(true);
  });

  it('proceeds without AW_CPU_LOAD_ADMITTED_HOSTS when the probe throws', async () => {
    const harness = createHarness([0]);
    harness.localCommandRunner.runCommand
      .mockRejectedValueOnce(new Error('probe unavailable'))
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });
    expect(
      harness.localCommandRunner.runCommand.mock.calls.filter(
        ([command, args]) =>
          command === 'aw' && args[0] === '--print-dispatch-host-load',
      ),
    ).toHaveLength(1);

    expect(
      harness.localCommandRunner.runCommand.mock.calls.some(
        ([command, args, options]) =>
          command === 'aw' &&
          args[0] === ISSUE_URL &&
          !options?.env?.AW_CPU_LOAD_ADMITTED_HOSTS,
      ),
    ).toBe(true);
  });

  it.each([
    {
      name: 'throws',
      probe: async () => {
        throw new Error('probe unavailable');
      },
      reason: 'probe unavailable',
    },
    {
      name: 'exits non-zero',
      probe: async () => ({ stdout: '', stderr: 'ssh failed', exitCode: 7 }),
      reason: 'exit code 7: ssh failed',
    },
    {
      name: 'prints no parsable line',
      probe: async () => ({ stdout: 'garbage\n', stderr: '', exitCode: 0 }),
      reason: 'no parsable host load line: garbage',
    },
  ])('warns once when the load probe $name', async ({ probe, reason }) => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const harness = createHarness([0]);
    harness.localCommandRunner.runCommand.mockImplementation(
      async (command, args) =>
        command === 'aw' && args[0] === '--print-dispatch-host-load'
          ? probe()
          : { stdout: '', stderr: '', exitCode: 0 },
    );

    await harness.useCase.run({
      ...parameters,
      onlyIssueUrls: new Set([ISSUE_URL]),
    });

    const probeWarnings = warn.mock.calls.filter(([message]) =>
      String(message).includes('dispatch host load probe'),
    );
    expect(probeWarnings).toEqual([
      [`The dispatch host load probe for ${ISSUE_URL} failed: ${reason}`],
    ]);
  });
});
