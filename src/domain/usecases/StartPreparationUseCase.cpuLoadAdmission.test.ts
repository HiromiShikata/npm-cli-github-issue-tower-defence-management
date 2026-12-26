import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';

const ISSUE_URL = 'https://github.com/user/repo/issues/1';

describe('StartPreparationUseCase CPU-load admission contract', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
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
        env: expect.objectContaining({ AW_CPU_LOAD_ADMITTED: '1' }),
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
          AW_CPU_LOAD_ADMITTED: '1',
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
        env: expect.objectContaining({ AW_CPU_LOAD_ADMITTED: '1' }),
      }),
    );
    expect(harness.issueRepository.updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: ISSUE_URL }),
      '2',
    );
  });
});
