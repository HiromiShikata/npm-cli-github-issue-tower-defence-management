import {
  AW_EXIT_CODE_WORKER_HOST_CREDENTIAL_REJECTED,
  WorkerHostCredentialRejectedError,
} from './workerHostCredentialRejection';
import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';
import { StartPreparationUseCase } from './StartPreparationUseCase';
import { CliErrorReportUseCase } from './CliErrorReportUseCase';

describe('StartPreparationUseCase worker host credential rejection', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it.each([
    {
      stdout: 'gh api rate_limit failed\nBad credentials (HTTP 401)',
      stderr: 'stderr detail',
      expected: 'gh api rate_limit failed',
    },
    {
      stdout: '  \n',
      stderr: 'Bad credentials (HTTP 401)\nsecond line',
      expected: 'Bad credentials (HTTP 401)',
    },
    {
      stdout:
        'Opening workspace for URL: https://example.invalid/x\ngh api rate_limit failed (gh: Bad credentials (HTTP 401))\n',
      stderr: '',
      expected: 'gh api rate_limit failed (gh: Bad credentials (HTTP 401))',
    },
    {
      stdout:
        'Opening workspace for URL: https://example.invalid/x\nsome other line\n',
      stderr: 'Bad credentials (HTTP 401)',
      expected: 'Bad credentials (HTTP 401)',
    },
    {
      stdout: 'Opening workspace for URL: https://example.invalid/x\n',
      stderr: '',
      expected: 'Opening workspace for URL: https://example.invalid/x',
    },
    { stdout: '', stderr: '', expected: '' },
  ])(
    'throws a rejection with the selected output line: $expected',
    async ({ stdout, stderr, expected }) => {
      const harness = createHarness([
        AW_EXIT_CODE_WORKER_HOST_CREDENTIAL_REJECTED,
        0,
      ]);
      harness.localCommandRunner.runCommand.mockResolvedValueOnce({
        stdout,
        stderr,
        exitCode: 77,
      });

      const run = harness.useCase.run(parameters);
      await expect(run).rejects.toBeInstanceOf(
        WorkerHostCredentialRejectedError,
      );
      const occurredAtMatcher: unknown = expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      await expect(run).rejects.toMatchObject({
        hostName: 'unknown host',
        exitCode: 77,
        awStdoutLine: expected,
        occurredAt: occurredAtMatcher,
      });
      expect(harness.localCommandRunner.runCommand.mock.calls).toHaveLength(1);
    },
  );

  it('uses the worker host name passed as the last constructor argument and reverts the issue', async () => {
    const harness = createHarness([77, 0]);
    const useCase = new StartPreparationUseCase(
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
      'worker-a',
    );

    await expect(useCase.run(parameters)).rejects.toMatchObject({
      hostName: 'worker-a',
      exitCode: 77,
    });
    expect(
      harness.issueRepository.updateStatus.mock.calls.map((call) => call[2]),
    ).toContain('1');
  });

  it('reports repeated rejections once and comments on the matching issue', async () => {
    const harness = createHarness([77, 77]);
    const firstUseCase = new StartPreparationUseCase(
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
      'worker-a',
    );
    const secondUseCase = new StartPreparationUseCase(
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
      'worker-a',
    );
    const reportUseCase = new CliErrorReportUseCase(harness.issueRepository);
    harness.issueRepository.searchIssue
      .mockResolvedValueOnce([])
      .mockImplementationOnce(async (input) => [
        {
          url: 'https://github.com/user/repo/issues/1',
          title: input.title ?? '',
          number: '1',
        },
      ]);
    harness.issueRepository.createNewIssue.mockResolvedValue(1);

    let firstError: unknown;
    try {
      await firstUseCase.run(parameters);
    } catch (error) {
      firstError = error;
    }
    let secondError: unknown;
    try {
      await secondUseCase.run(parameters);
    } catch (error) {
      secondError = error;
    }

    await reportUseCase.run({
      error: firstError,
      owner: 'user',
      repo: 'repo',
      commandLine: 'startDaemon',
    });
    await reportUseCase.run({
      error: secondError,
      owner: 'user',
      repo: 'repo',
      commandLine: 'startDaemon',
    });

    expect(harness.issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(harness.issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(harness.issueRepository.createNewIssue.mock.calls[0]?.[2]).toBe(
      harness.issueRepository.searchIssue.mock.calls[0]?.[0]?.title,
    );
    expect(harness.issueRepository.searchIssue.mock.calls[0]?.[0]?.title).toBe(
      harness.issueRepository.searchIssue.mock.calls[1]?.[0]?.title,
    );
  });
});
