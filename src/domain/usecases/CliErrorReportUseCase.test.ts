import { mock } from 'jest-mock-extended';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { CliErrorReportUseCase } from './CliErrorReportUseCase';
import { WorkerHostCredentialRejectedError } from './workerHostCredentialRejection';

describe('CliErrorReportUseCase', () => {
  jest.setTimeout(30 * 1000);

  const mockIssueRepository = mock<IssueRepository>();
  const useCase = new CliErrorReportUseCase(mockIssueRepository);

  beforeEach(() => {
    jest.clearAllMocks();
    mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
  });

  const owner = 'test-owner';
  const repo = 'test-repo';
  const commandLine =
    'github-issue-tower-defence-management startDaemon --configFilePath config.yml';

  describe('run', () => {
    it('should call createNewIssue when searchIssue returns no matching open issue', async () => {
      const error = new Error('something went wrong');
      error.name = 'TypeError';
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(42);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).toHaveBeenCalledWith({
        owner,
        repositoryName: repo,
        type: 'issue',
        state: 'open',
        title: 'CLI error: TypeError: something went wrong',
      });
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        owner,
        repo,
        'CLI error: TypeError: something went wrong',
        expect.stringContaining('something went wrong'),
        [],
        [],
      );
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('should call createCommentByUrl when searchIssue returns a result whose title matches exactly', async () => {
      const error = new Error('something went wrong');
      error.name = 'TypeError';
      const title = 'CLI error: TypeError: something went wrong';
      const existingIssueUrl =
        'https://github.com/test-owner/test-repo/issues/10';
      mockIssueRepository.searchIssue.mockResolvedValue([
        { url: existingIssueUrl, title, number: '10' },
      ]);
      mockIssueRepository.createCommentByUrl.mockResolvedValue({
        id: 1,
        author: 'bot',
        body: 'CLI error: TypeError: something went wrong',
        createdAt: new Date(0),
      });

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
        existingIssueUrl,
        expect.stringContaining('something went wrong'),
      );
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
    });

    it('should retry once and succeed when createCommentByUrl first fails with a transient 502 error, backing off via the injected sleep before retrying', async () => {
      const error = new Error('something went wrong');
      error.name = 'TypeError';
      const title = 'CLI error: TypeError: something went wrong';
      const existingIssueUrl =
        'https://github.com/test-owner/test-repo/issues/10';
      mockIssueRepository.searchIssue.mockResolvedValue([
        { url: existingIssueUrl, title, number: '10' },
      ]);
      const mockSleep = jest
        .fn<Promise<void>, [number]>()
        .mockResolvedValue(undefined);
      const retryingUseCase = new CliErrorReportUseCase(
        mockIssueRepository,
        mockSleep,
      );
      const transientError = Object.assign(
        new Error(
          'Failed to create comment via GitHub REST API: 502 Bad Gateway',
        ),
        { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
      );
      mockIssueRepository.createCommentByUrl
        .mockRejectedValueOnce(transientError)
        .mockResolvedValueOnce({
          id: 2,
          author: 'bot',
          body: 'CLI error: TypeError: something went wrong',
          createdAt: new Date(0),
        });

      await retryingUseCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
      expect(mockSleep).toHaveBeenCalledTimes(1);
    });

    it('should not re-post when createCommentByUrl first fails with a transient 502 error and a duplicate comment is found on re-check', async () => {
      const error = new Error('something went wrong');
      error.name = 'TypeError';
      const title = 'CLI error: TypeError: something went wrong';
      const existingIssueUrl =
        'https://github.com/test-owner/test-repo/issues/10';
      mockIssueRepository.searchIssue.mockResolvedValue([
        { url: existingIssueUrl, title, number: '10' },
      ]);
      const mockSleep = jest
        .fn<Promise<void>, [number]>()
        .mockResolvedValue(undefined);
      const retryingUseCase = new CliErrorReportUseCase(
        mockIssueRepository,
        mockSleep,
      );
      const transientError = Object.assign(
        new Error(
          'Failed to create comment via GitHub REST API: 502 Bad Gateway',
        ),
        { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
      );
      mockIssueRepository.createCommentByUrl.mockRejectedValueOnce(
        transientError,
      );
      mockIssueRepository.getIssueOrPullRequestComments
        .mockResolvedValueOnce([])
        .mockImplementationOnce(async () => [
          {
            id: 3,
            author: 'bot',
            body:
              mockIssueRepository.createCommentByUrl.mock.calls[0]?.[1] ?? '',
            createdAt: new Date(),
          },
        ]);

      await retryingUseCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(mockSleep).toHaveBeenCalledTimes(1);
    });

    it('should not call createCommentByUrl when searchIssue returns a result with a different title', async () => {
      const error = new Error('something went wrong');
      error.name = 'TypeError';
      mockIssueRepository.searchIssue.mockResolvedValue([
        {
          url: 'https://github.com/test-owner/test-repo/issues/9',
          title: 'CLI error: TypeError: something else entirely',
          number: '9',
        },
      ]);
      mockIssueRepository.createNewIssue.mockResolvedValue(11);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('should suppress issue filing for a GraphQL transient error whose message wraps the GitHub phrase onto a later line', async () => {
      const error = new Error(
        'updateProjectField failed: projectId=PVT_x, fieldId=PVTSSF_x, itemId=PVTI_x, value={"singleSelectOptionId":"abc"}\nSomething went wrong while executing your query on 2026-12-10T17:05:04Z. Please include `AE4C:185E9E:1B045B8:4D66AF2:6B1ADBBE` when reporting this issue.',
      );
      mockIssueRepository.searchIssue.mockResolvedValue([]);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('should truncate long messages to 80 characters in the title', async () => {
      const longMessage = 'a'.repeat(120);
      const error = new Error(longMessage);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(1);

      await useCase.run({ error, owner, repo, commandLine });

      const expectedTitle = `CLI error: Error: ${'a'.repeat(80)}`;
      expect(mockIssueRepository.searchIssue).toHaveBeenCalledWith(
        expect.objectContaining({ title: expectedTitle }),
      );
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        owner,
        repo,
        expectedTitle,
        expect.any(String),
        [],
        [],
      );
    });

    it('should not throw when searchIssue rejects', async () => {
      const error = new Error('some error');
      mockIssueRepository.searchIssue.mockRejectedValue(
        new Error('network error'),
      );
      const consoleSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      await expect(
        useCase.run({ error, owner, repo, commandLine }),
      ).resolves.toBeUndefined();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should include the command line in the issue body', async () => {
      const error = new Error('cmd error');
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(2);

      await useCase.run({ error, owner, repo, commandLine });

      const bodyArg = mockIssueRepository.createNewIssue.mock.calls[0][3];
      expect(bodyArg).toContain(commandLine);
    });

    it('should not include the From: :robot: prefix in the new issue body', async () => {
      const error = new Error('prefix check');
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(5);

      await useCase.run({ error, owner, repo, commandLine });

      const bodyArg = mockIssueRepository.createNewIssue.mock.calls[0][3];
      expect(bodyArg).not.toContain('From: :robot:');
    });

    it('should redact a secret-shaped substring from the error message before it reaches the title and issue body', async () => {
      const secret = ['gh', 'p', '_', 'x'.repeat(36)].join('');
      const error = new Error(`token exchange failed for ${secret}`);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(7);

      await useCase.run({ error, owner, repo, commandLine });

      const [, , titleArg, bodyArg] =
        mockIssueRepository.createNewIssue.mock.calls[0];
      expect(titleArg).not.toContain(secret);
      expect(bodyArg).not.toContain(secret);
      expect(bodyArg).toContain('token exchange failed for');
    });

    it('should handle non-Error values', async () => {
      const error = 'plain string error';
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(3);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        owner,
        repo,
        expect.stringContaining('CLI error: Error:'),
        expect.any(String),
        [],
        [],
      );
    });

    it('should make no repository calls when the error has name GitHubRateLimitError', async () => {
      const error = new Error('rate limit exceeded');
      error.name = 'GitHubRateLimitError';
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should make no repository calls when the error message contains HTTP 403 status', async () => {
      const error = new Error(
        'Failed to fetch comments from GitHub REST API: 403',
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should make no repository calls when the error message has HTTP 429 after a colon', async () => {
      const error = new Error(
        'Failed to fetch comments from GitHub REST API: 429 Too Many Requests',
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should report errors where 403 appears as an issue number, not an HTTP status', async () => {
      const error = new Error('Failed to update issue 403 in repository foo');
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(7);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
    });

    it('should make no repository calls when the error message contains "secondary rate limit"', async () => {
      const error = new Error(
        'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should make no repository calls when the error message contains a rate-limit phrase', async () => {
      const error = new Error('API rate limit exceeded for user ID 123456789');
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should still report ordinary errors that are not rate-limit related', async () => {
      const error = new Error('unexpected null pointer');
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(99);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
    });

    it('should make no repository calls when the error matches GitHub GraphQL transient "Something went wrong while executing your query"', async () => {
      const error = new Error(
        'Something went wrong while executing your query on 2026-09-09T23:34:05Z. Please include `BE9A:BD63D:2E4757E:95BB975:6AA1ECEC` when reporting this issue.',
      );
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should report errors where "Something went wrong" appears in a non-GitHub-transient context', async () => {
      const error = new Error('Something went wrong in the database layer');
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(8);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.searchIssue).toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
    });
  });

  describe('shared transient-error classifier (isTransientApiError) consultation', () => {
    const transientErrorMessage =
      'The single select option Id does not belong to the field';
    const nonTransientErrorMessage = "Validation Failed: Title can't be blank";

    it('should make no repository calls and only log a warning when the shared classifier recognizes the error and no matching open issue exists', async () => {
      const error = new Error(transientErrorMessage);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should still create a new issue for a non-transient error when no matching open issue exists (no regression)', async () => {
      const error = new Error(nonTransientErrorMessage);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(21);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
        owner,
        repo,
        expect.stringContaining('CLI error:'),
        expect.any(String),
        [],
        [],
      );
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('should not comment on an existing matching open issue and should only log a warning when the shared classifier recognizes the error', async () => {
      const error = new Error(transientErrorMessage);
      const title = `CLI error: Error: ${transientErrorMessage}`;
      const existingIssueUrl =
        'https://github.com/test-owner/test-repo/issues/20';
      mockIssueRepository.searchIssue.mockResolvedValue([
        { url: existingIssueUrl, title, number: '20' },
      ]);
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('should still comment on an existing matching open issue for a non-transient error (no regression)', async () => {
      const error = new Error(nonTransientErrorMessage);
      const title = `CLI error: Error: ${nonTransientErrorMessage}`;
      const existingIssueUrl =
        'https://github.com/test-owner/test-repo/issues/21';
      mockIssueRepository.searchIssue.mockResolvedValue([
        { url: existingIssueUrl, title, number: '21' },
      ]);
      mockIssueRepository.createCommentByUrl.mockResolvedValue({
        id: 4,
        author: 'bot',
        body: 'CLI error recurrence',
        createdAt: new Date(0),
      });

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
        existingIssueUrl,
        expect.any(String),
      );
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: 'HTTP 401 Unauthorized',
        message: 'HTTP 401 Unauthorized',
        reports: true,
      },
      { name: 'bad credentials', message: 'Bad credentials', reports: true },
      {
        name: 'HTTP 503 Service Unavailable',
        message: 'HTTP 503 Service Unavailable',
        reports: false,
      },
    ])('handles a plain $name error', async ({ message, reports }) => {
      const error = new Error(message);
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(1);

      await useCase.run({ error, owner, repo, commandLine });

      if (reports) {
        expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
      } else {
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      }
    });

    it.each([
      {
        name: 'suppresses an aggregate whose inner errors are all transient',
        error: new AggregateError([
          new Error('HTTP 503'),
          new Error(
            'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
          ),
        ]),
        reports: false,
      },
      {
        name: 'reports an aggregate containing a non-transient error',
        error: new AggregateError(
          [new Error('HTTP 503'), new Error('Validation Failed')],
          'rate limit : 403',
        ),
        reports: true,
      },
      {
        name: 'reports an aggregate with only non-transient errors',
        error: new AggregateError([new Error('Validation Failed')]),
        reports: true,
      },
      {
        name: 'suppresses the nested production transient structure',
        error: new AggregateError(
          [
            new AggregateError([
              new Error(
                'https://github.com/example-org/example-repo/issues/780: Something went wrong while executing your query on 2026-12-10T17:07:44Z. Please include `ABCD:1234` when reporting this issue.',
              ),
            ]),
          ],
          'Failed 1 operation(s) in runSlowSweepUseCases: rate limit : 403',
        ),
        reports: false,
      },
    ])('handles AggregateError when it $name', async ({ error, reports }) => {
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(1);

      await useCase.run({ error, owner, repo, commandLine });

      if (reports) {
        expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
      } else {
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
      }
    });

    it.each([
      {
        name: 'reports a worker host credential rejection',
        error: new WorkerHostCredentialRejectedError({
          hostName: 'worker-a',
          exitCode: 77,
          awStdoutLine: 'gh api rate_limit failed; Bad credentials (HTTP 401)',
          occurredAt: '2026-12-13T00:00:00.000Z',
        }),
      },
      {
        name: 'reports a worker host credential rejection inside an aggregate',
        error: new AggregateError([
          new WorkerHostCredentialRejectedError({
            hostName: 'worker-a',
            exitCode: 77,
            awStdoutLine:
              'gh api rate_limit failed; Bad credentials (HTTP 401)',
            occurredAt: '2026-12-13T00:00:00.000Z',
          }),
        ]),
      },
    ])('$name instead of suppressing it', async ({ error }) => {
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.createNewIssue.mockResolvedValue(1);

      await useCase.run({ error, owner, repo, commandLine });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
      expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('comments on one existing report for a repeated worker host rejection', async () => {
      const firstError = new WorkerHostCredentialRejectedError({
        hostName: 'worker-a',
        exitCode: 77,
        awStdoutLine: 'first',
        occurredAt: '2026-12-13T00:00:00.000Z',
      });
      const secondError = new WorkerHostCredentialRejectedError({
        hostName: 'worker-a',
        exitCode: 77,
        awStdoutLine: 'second',
        occurredAt: '2026-12-13T00:01:00.000Z',
      });
      const firstTitle = `CLI error: ${firstError.name}: ${firstError.message.slice(0, 80)}`;
      mockIssueRepository.searchIssue
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            url: 'https://github.com/test-owner/test-repo/issues/10',
            title: firstTitle,
            number: '10',
          },
        ]);
      mockIssueRepository.createNewIssue.mockResolvedValue(1);

      await useCase.run({ error: firstError, owner, repo, commandLine });
      await useCase.run({ error: secondError, owner, repo, commandLine });

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.searchIssue.mock.calls[0][0].title).toBe(
        mockIssueRepository.searchIssue.mock.calls[1][0].title,
      );
    });
  });
});
