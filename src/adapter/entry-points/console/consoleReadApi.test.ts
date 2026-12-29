import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import type { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import {
  ISSUE_TITLE_CACHE_TTL_MS,
  IssueTitleStateCache,
  PULL_REQUEST_STATUS_CACHE_TTL_MS,
  PullRequestStatusCache,
  handleComments,
  handleCrossReferences,
  handleIssueTitle,
  handleItemBody,
  handlePrCommits,
  handlePrFiles,
  handleProjectReadmeConfig,
  handlePullRequestStatus,
  handleRelatedPrs,
} from './consoleReadApi';
import * as projectConfig from '../cli/projectConfig';
import type { ConsoleProjectResolver } from './consoleOperationApi';
import { currentOwnerSeen } from './consoleRateLimitWriteRouting';

describe('consoleReadApi', () => {
  const RATE_LIMIT_ERROR_MESSAGE =
    'Failed to fetch body for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';

  describe('read failure logging', () => {
    const itemUrl = 'https://github.com/o/r/issues/1';
    let consoleErrorSpy: jest.SpyInstance;

    beforeEach(() => {
      consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      consoleErrorSpy.mockRestore();
    });

    it('logs the target, the 429 status and the GitHub error message when a read is rate-limited', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError(RATE_LIMIT_ERROR_MESSAGE),
      );

      await handleItemBody(issueRepository, itemUrl);

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        `console read failed: target=${itemUrl} responseStatus=429 githubStatus=403 error=${RATE_LIMIT_ERROR_MESSAGE}`,
      );
    });

    it('logs the target, the 502 status and the error message when a read fails with a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestBody.mockRejectedValue(
        new Error('Network timeout'),
      );

      await handleItemBody(issueRepository, itemUrl);

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        `console read failed: target=${itemUrl} responseStatus=502 githubStatus=unknown error=Network timeout`,
      );
    });
  });

  describe('read failure logging on stale-cache fallbacks', () => {
    const issueUrl = 'https://github.com/o/r/issues/1';
    const rateLimitMessage =
      'Failed to read for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded';

    it('logs the target, the stale-cache served status and the message before serving the stale issue title', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const issueRepository = mock<IssueRepository>();
      const staleState = {
        state: 'OPEN',
        merged: false,
        isPullRequest: false,
        title: 'Stale title',
        stateReason: '',
      };
      issueRepository.getIssueOrPullRequestState
        .mockResolvedValueOnce(staleState)
        .mockRejectedValue(new GitHubRateLimitError(rateLimitMessage));
      let now = 0;
      const cache = new IssueTitleStateCache(() => now);
      await handleIssueTitle(issueRepository, cache, issueUrl);
      now = ISSUE_TITLE_CACHE_TTL_MS + 1;

      const response = await handleIssueTitle(issueRepository, cache, issueUrl);

      expect(response.body).toEqual(staleState);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        `console read failed: target=${issueUrl} responseStatus=200 servedFrom=staleCache githubStatus=403 error=${rateLimitMessage}`,
      );
      consoleErrorSpy.mockRestore();
    });

    it('logs the target, the stale-cache served status and the message before serving the stale pull request status', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const issueRepository = mock<IssueRepository>();
      const staleStatus = { found: false, status: null };
      issueRepository.getOpenPullRequestCiStatus
        .mockResolvedValueOnce(null)
        .mockRejectedValue(new GitHubRateLimitError(rateLimitMessage));
      let now = 0;
      const cache = new PullRequestStatusCache(() => now);
      await handlePullRequestStatus(issueRepository, cache, issueUrl);
      now = PULL_REQUEST_STATUS_CACHE_TTL_MS + 1;

      const response = await handlePullRequestStatus(
        issueRepository,
        cache,
        issueUrl,
      );

      expect(response.body).toEqual(staleStatus);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        `console read failed: target=${issueUrl} responseStatus=200 servedFrom=staleCache githubStatus=403 error=${rateLimitMessage}`,
      );
      consoleErrorSpy.mockRestore();
    });
  });

  describe('handleItemBody', () => {
    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const response = await handleItemBody(issueRepository, null);
      expect(response.statusCode).toBe(400);
    });

    it('returns the body from the repository', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestBody.mockResolvedValue('body text');
      const response = await handleItemBody(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ body: 'body text' });
      expect(issueRepository.getIssueOrPullRequestBody).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
    });

    it('returns 429 with the error message when the repository throws a GitHub rate limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestBody.mockRejectedValue(
        new GitHubRateLimitError(RATE_LIMIT_ERROR_MESSAGE),
      );
      const response = await handleItemBody(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: RATE_LIMIT_ERROR_MESSAGE });
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestBody.mockRejectedValue(
        new Error('Network timeout'),
      );
      const response = await handleItemBody(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({ error: 'Network timeout' });
    });
  });

  describe('handleCrossReferences', () => {
    const itemUrl = 'https://github.com/o/r/issues/1';
    const crossReference = {
      referencedAt: new Date('2026-01-02T03:04:05Z'),
      source: {
        kind: 'pull_request' as const,
        repositoryNameWithOwner: 'o/r',
        number: 7,
        title: 'Example pull request',
        state: 'merged' as const,
        stateReason: null,
        url: 'https://github.com/o/r/pull/7',
      },
    };

    it('serializes referencedAt to an ISO string and keeps the source fields', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestCrossReferences.mockResolvedValue([
        crossReference,
      ]);
      const response = await handleCrossReferences(issueRepository, itemUrl);
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        crossReferences: [
          {
            referencedAt: '2026-01-02T03:04:05.000Z',
            source: crossReference.source,
          },
        ],
      });
    });

    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const response = await handleCrossReferences(issueRepository, null);
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.getIssueOrPullRequestCrossReferences,
      ).not.toHaveBeenCalled();
    });

    it('returns 429 with the error message when the repository throws a GitHub rate limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      const rateLimitMessage =
        'Failed to fetch cross references for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly';
      issueRepository.getIssueOrPullRequestCrossReferences.mockRejectedValue(
        new GitHubRateLimitError(rateLimitMessage),
      );
      const response = await handleCrossReferences(issueRepository, itemUrl);
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: rateLimitMessage });
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestCrossReferences.mockRejectedValue(
        new Error('GitHub GraphQL returned errors'),
      );
      const response = await handleCrossReferences(issueRepository, itemUrl);
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({
        error: 'GitHub GraphQL returned errors',
      });
    });
  });

  describe('handleComments', () => {
    it('sets the original comment body as the owner-seen value while rewriting it', async () => {
      const issueRepository = mock<IssueRepository>();
      const originalBody = '![file](server-attachment:attachment-id)';
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        {
          id: 42001,
          author: 'octocat',
          body: originalBody,
          createdAt: new Date('2026-01-02T03:04:05Z'),
        },
      ]);
      issueRepository.updateIssueCommentBody.mockImplementation(async () => {
        expect(currentOwnerSeen()).toEqual({ commentBody: originalBody });
      });
      const attachmentOutbox = mock<ConsoleAttachmentOutbox>();
      attachmentOutbox.resolveText.mockResolvedValue({
        ids: [],
        pending: false,
        text: '![file](https://github.com/user-attachments/file)',
      });

      await handleComments(
        issueRepository,
        'https://github.com/o/r/issues/1',
        attachmentOutbox,
      );
    });

    it('keeps every comment when resolving one attachment placeholder fails', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        {
          id: 42001,
          author: 'octocat',
          body: '![file](server-attachment:failed-attachment-id)',
          createdAt: new Date('2026-01-02T03:04:05Z'),
        },
        {
          id: 42002,
          author: 'octocat',
          body: '![file](server-attachment:successful-attachment-id)',
          createdAt: new Date('2026-01-03T03:04:05Z'),
        },
      ]);
      const attachmentOutbox = mock<ConsoleAttachmentOutbox>();
      attachmentOutbox.resolveText
        .mockRejectedValueOnce(new Error('Attachment resolution failed'))
        .mockResolvedValue({
          ids: [],
          pending: false,
          text: '![file](https://github.com/user-attachments/file)',
        });
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const response = await handleComments(
          issueRepository,
          'https://github.com/o/r/issues/1',
          attachmentOutbox,
        );
        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({
          comments: [
            {
              id: 42001,
              author: 'octocat',
              body: '![file](server-attachment:failed-attachment-id)',
              createdAt: '2026-01-02T03:04:05.000Z',
            },
            {
              id: 42002,
              author: 'octocat',
              body: '![file](https://github.com/user-attachments/file)',
              createdAt: '2026-01-03T03:04:05.000Z',
            },
          ],
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 42002 },
          '![file](https://github.com/user-attachments/file)',
        );
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          'console comment rewrite failed:',
          { url: 'https://github.com/o/r/issues/1', commentId: 42001 },
          expect.any(Error),
        );
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('keeps every comment and attempts the other rewrites when one attachment rewrite fails', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        {
          id: 42001,
          author: 'octocat',
          body: '![file](server-attachment:failed-attachment-id)',
          createdAt: new Date('2026-01-02T03:04:05Z'),
        },
        {
          id: 42002,
          author: 'octocat',
          body: '![file](server-attachment:successful-attachment-id)',
          createdAt: new Date('2026-01-03T03:04:05Z'),
        },
        {
          id: 42003,
          author: 'octocat',
          body: '![file](server-attachment:another-attachment-id)',
          createdAt: new Date('2026-01-04T03:04:05Z'),
        },
      ]);
      issueRepository.updateIssueCommentBody
        .mockRejectedValueOnce(new Error('GitHub write failed'))
        .mockResolvedValue(undefined);
      const attachmentOutbox = mock<ConsoleAttachmentOutbox>();
      attachmentOutbox.resolveText.mockImplementation(async (body) => ({
        ids: [],
        pending: false,
        text: body.replace(
          /server-attachment:[^)]+/,
          'https://github.com/user-attachments/file',
        ),
      }));
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const response = await handleComments(
          issueRepository,
          'https://github.com/o/r/issues/1',
          attachmentOutbox,
        );
        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({
          comments: [
            {
              id: 42001,
              author: 'octocat',
              body: '![file](https://github.com/user-attachments/file)',
              createdAt: '2026-01-02T03:04:05.000Z',
            },
            {
              id: 42002,
              author: 'octocat',
              body: '![file](https://github.com/user-attachments/file)',
              createdAt: '2026-01-03T03:04:05.000Z',
            },
            {
              id: 42003,
              author: 'octocat',
              body: '![file](https://github.com/user-attachments/file)',
              createdAt: '2026-01-04T03:04:05.000Z',
            },
          ],
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledTimes(3);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenNthCalledWith(
          2,
          { org: 'o', repo: 'r', commentId: 42002 },
          '![file](https://github.com/user-attachments/file)',
        );
        expect(issueRepository.updateIssueCommentBody).toHaveBeenNthCalledWith(
          3,
          { org: 'o', repo: 'r', commentId: 42003 },
          '![file](https://github.com/user-attachments/file)',
        );
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          'console comment rewrite failed:',
          { url: 'https://github.com/o/r/issues/1', commentId: 42001 },
          expect.any(Error),
        );
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('serializes comment createdAt to ISO string', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        {
          id: 42001,
          author: 'octocat',
          body: 'hello',
          createdAt: new Date('2026-01-02T03:04:05Z'),
        },
      ]);
      const response = await handleComments(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        comments: [
          {
            id: 42001,
            author: 'octocat',
            body: 'hello',
            createdAt: '2026-01-02T03:04:05.000Z',
          },
        ],
      });
    });

    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const response = await handleComments(issueRepository, null);
      expect(response.statusCode).toBe(400);
    });

    it('returns 429 with the error message when the repository throws a GitHub rate limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      const rateLimitMessage =
        'Failed to fetch comments for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
      issueRepository.getIssueOrPullRequestComments.mockRejectedValue(
        new GitHubRateLimitError(rateLimitMessage),
      );
      const response = await handleComments(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: rateLimitMessage });
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestComments.mockRejectedValue(
        new Error('Network timeout'),
      );
      const response = await handleComments(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({ error: 'Network timeout' });
    });
  });

  describe('handlePrFiles', () => {
    it('returns the files of the pull request detail', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getPullRequestDetail.mockResolvedValue({
        title: 't',
        state: 'OPEN',
        merged: false,
        isDraft: false,
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        headRefName: 'feature',
        baseRefName: 'main',
        author: 'octocat',
        files: [
          {
            filename: 'a.ts',
            status: 'modified',
            additions: 1,
            deletions: 0,
            patch: '@@ -1 +1 @@',
            rawUrl: null,
          },
        ],
      });
      const response = await handlePrFiles(
        issueRepository,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        files: [
          {
            filename: 'a.ts',
            status: 'modified',
            additions: 1,
            deletions: 0,
            patch: '@@ -1 +1 @@',
            rawUrl: null,
          },
        ],
      });
    });

    it('returns null files when detail is null', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getPullRequestDetail.mockResolvedValue(null);
      const response = await handlePrFiles(
        issueRepository,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ files: null });
    });

    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const response = await handlePrFiles(issueRepository, null);
      expect(response.statusCode).toBe(400);
    });

    it('returns 429 with the error message when the repository throws a GitHub rate limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      const rateLimitMessage =
        'Failed to fetch PR detail for https://github.com/o/r/pull/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
      issueRepository.getPullRequestDetail.mockRejectedValue(
        new GitHubRateLimitError(rateLimitMessage),
      );
      const response = await handlePrFiles(
        issueRepository,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: rateLimitMessage });
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getPullRequestDetail.mockRejectedValue(
        new Error('Network timeout'),
      );
      const response = await handlePrFiles(
        issueRepository,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({ error: 'Network timeout' });
    });
  });

  describe('handlePrCommits', () => {
    it('serializes commit authoredAt to ISO string', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getPullRequestCommits.mockResolvedValue([
        {
          sha: 'abc',
          message: 'msg',
          author: 'octocat',
          authoredAt: new Date('2026-01-02T03:04:05Z'),
        },
      ]);
      const response = await handlePrCommits(
        issueRepository,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        commits: [
          {
            sha: 'abc',
            message: 'msg',
            author: 'octocat',
            authoredAt: '2026-01-02T03:04:05.000Z',
          },
        ],
      });
    });

    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const response = await handlePrCommits(issueRepository, null);
      expect(response.statusCode).toBe(400);
    });

    it('returns 429 with the error message when the repository throws a GitHub rate limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      const rateLimitMessage =
        'Failed to fetch commits for https://github.com/o/r/pull/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
      issueRepository.getPullRequestCommits.mockRejectedValue(
        new GitHubRateLimitError(rateLimitMessage),
      );
      const response = await handlePrCommits(
        issueRepository,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: rateLimitMessage });
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getPullRequestCommits.mockRejectedValue(
        new Error('Network timeout'),
      );
      const response = await handlePrCommits(
        issueRepository,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({ error: 'Network timeout' });
    });
  });

  describe('handleRelatedPrs', () => {
    it('combines related pull requests with their summaries', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/o/r/pull/2',
          branchName: 'feature',
          createdAt: new Date('2026-01-02T03:04:05Z'),
          isDraft: false,
          isConflicted: false,
          mergeable: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
          reviewDecision: null,
          ciStatusAvailability: 'AVAILABLE',
        },
      ]);
      issueRepository.getPullRequestSummary.mockResolvedValue({
        title: 'summary title',
        body: 'summary body',
        additions: 3,
        deletions: 1,
        changedFiles: 2,
      });
      const response = await handleRelatedPrs(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        relatedPullRequests: [
          {
            url: 'https://github.com/o/r/pull/2',
            branchName: 'feature',
            createdAt: '2026-01-02T03:04:05.000Z',
            isDraft: false,
            isConflicted: false,
            mergeableStatus: 'MERGEABLE',
            isPassedAllCiJob: true,
            isCiStateSuccess: true,
            isResolvedAllReviewComments: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
            ciStatusAvailability: 'AVAILABLE',
            summary: {
              title: 'summary title',
              body: 'summary body',
              additions: 3,
              deletions: 1,
              changedFiles: 2,
            },
          },
        ],
      });
    });

    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const response = await handleRelatedPrs(issueRepository, null);
      expect(response.statusCode).toBe(400);
    });

    it.each([
      { ciStatusAvailability: 'AVAILABLE' as const },
      { ciStatusAvailability: 'UNAVAILABLE' as const },
    ])(
      'asks the repository to include unknown CI status and maps ciStatusAvailability $ciStatusAvailability into each item',
      async ({ ciStatusAvailability }) => {
        const issueRepository = mock<IssueRepository>();
        issueRepository.findRelatedOpenPRs.mockResolvedValue([
          {
            url: 'https://github.com/o/r/pull/2',
            branchName: 'feature',
            createdAt: new Date('2026-01-02T03:04:05Z'),
            isDraft: false,
            isConflicted: false,
            mergeable: 'MERGEABLE',
            isPassedAllCiJob: false,
            isCiStateSuccess: false,
            isResolvedAllReviewComments: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
            reviewDecision: null,
            ciStatusAvailability,
          },
        ]);
        issueRepository.getPullRequestSummary.mockResolvedValue({
          title: 'summary title',
          body: 'summary body',
          additions: 3,
          deletions: 1,
          changedFiles: 2,
        });
        const response = await handleRelatedPrs(
          issueRepository,
          'https://github.com/o/r/issues/1',
        );
        expect(issueRepository.findRelatedOpenPRs).toHaveBeenCalledWith(
          'https://github.com/o/r/issues/1',
          { includeCiStatusUnavailable: true },
        );
        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({
          relatedPullRequests: [
            expect.objectContaining({
              url: 'https://github.com/o/r/pull/2',
              ciStatusAvailability,
            }),
          ],
        });
      },
    );

    it('returns 429 with the error message when the repository throws a GitHub rate limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      const rateLimitMessage =
        'Failed to fetch related PRs for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
      issueRepository.findRelatedOpenPRs.mockRejectedValue(
        new GitHubRateLimitError(rateLimitMessage),
      );
      const response = await handleRelatedPrs(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: rateLimitMessage });
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.findRelatedOpenPRs.mockRejectedValue(
        new Error('Network timeout'),
      );
      const response = await handleRelatedPrs(
        issueRepository,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({ error: 'Network timeout' });
    });

    it('returns 400 when url is a pull request URL', async () => {
      const issueRepository = mock<IssueRepository>();
      const response = await handleRelatedPrs(
        issueRepository,
        'https://github.com/o/r/pull/42',
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.findRelatedOpenPRs).not.toHaveBeenCalled();
    });
  });

  describe('handleIssueTitle with the TTL cache', () => {
    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const cache = new IssueTitleStateCache();
      const response = await handleIssueTitle(issueRepository, cache, null);
      expect(response.statusCode).toBe(400);
    });

    it('fetches on a cache miss and caches the result', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestState.mockResolvedValue({
        state: 'OPEN',
        merged: false,
        isPullRequest: false,
        title: 'Issue title from repository',
        stateReason: '',
      });
      const cache = new IssueTitleStateCache(() => 0);
      const url = 'https://github.com/o/r/issues/1';
      const first = await handleIssueTitle(issueRepository, cache, url);
      expect(first.body).toEqual({
        state: 'OPEN',
        merged: false,
        isPullRequest: false,
        title: 'Issue title from repository',
        stateReason: '',
      });
      const second = await handleIssueTitle(issueRepository, cache, url);
      expect(second.body).toEqual(first.body);
      expect(issueRepository.getIssueOrPullRequestState).toHaveBeenCalledTimes(
        1,
      );
      expect(issueRepository.getIssueByUrl).not.toHaveBeenCalled();
    });

    it('passes a non-empty stateReason from the repository through to the response body unchanged', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestState.mockResolvedValue({
        state: 'CLOSED',
        merged: false,
        isPullRequest: false,
        title: 'Issue title from repository',
        stateReason: 'not_planned',
      });
      const cache = new IssueTitleStateCache(() => 0);
      const url = 'https://github.com/o/r/issues/5';
      const response = await handleIssueTitle(issueRepository, cache, url);
      expect(response.body).toEqual({
        state: 'CLOSED',
        merged: false,
        isPullRequest: false,
        title: 'Issue title from repository',
        stateReason: 'not_planned',
      });
    });

    it('returns the pull request title for pull request urls', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestState.mockResolvedValue({
        state: 'CLOSED',
        merged: true,
        isPullRequest: true,
        title: 'Pull request title from state',
        stateReason: '',
      });
      const cache = new IssueTitleStateCache(() => 0);
      const url = 'https://github.com/o/r/pull/2';
      const response = await handleIssueTitle(issueRepository, cache, url);
      expect(response.body).toEqual({
        state: 'CLOSED',
        merged: true,
        isPullRequest: true,
        title: 'Pull request title from state',
        stateReason: '',
      });
      expect(issueRepository.getPullRequestSummary).not.toHaveBeenCalled();
      expect(issueRepository.getIssueByUrl).not.toHaveBeenCalled();
    });

    it('returns the title of an issue that is not an item on the project board', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestState.mockResolvedValue({
        state: 'CLOSED',
        merged: false,
        isPullRequest: false,
        title: 'Title of an issue outside the board',
        stateReason: '',
      });
      issueRepository.getIssueByUrl.mockResolvedValue(null);
      const cache = new IssueTitleStateCache(() => 0);
      const response = await handleIssueTitle(
        issueRepository,
        cache,
        'https://github.com/o/off-board-repository/issues/656',
      );
      expect(response.body).toEqual({
        state: 'CLOSED',
        merged: false,
        isPullRequest: false,
        title: 'Title of an issue outside the board',
        stateReason: '',
      });
      expect(issueRepository.getIssueByUrl).not.toHaveBeenCalled();
    });

    it('re-fetches a non-merged result after the TTL elapses', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestState.mockResolvedValue({
        state: 'OPEN',
        merged: false,
        isPullRequest: true,
        title: 'Open pull request title',
        stateReason: '',
      });
      let now = 0;
      const cache = new IssueTitleStateCache(() => now);
      const url = 'https://github.com/o/r/pull/1';
      await handleIssueTitle(issueRepository, cache, url);
      now = ISSUE_TITLE_CACHE_TTL_MS - 1;
      await handleIssueTitle(issueRepository, cache, url);
      expect(issueRepository.getIssueOrPullRequestState).toHaveBeenCalledTimes(
        1,
      );
      now = ISSUE_TITLE_CACHE_TTL_MS;
      await handleIssueTitle(issueRepository, cache, url);
      expect(issueRepository.getIssueOrPullRequestState).toHaveBeenCalledTimes(
        2,
      );
    });

    it('caches a merged result permanently', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestState.mockResolvedValue({
        state: 'CLOSED',
        merged: true,
        isPullRequest: true,
        title: 'Merged pull request title',
        stateReason: '',
      });
      let now = 0;
      const cache = new IssueTitleStateCache(() => now);
      const url = 'https://github.com/o/r/pull/1';
      await handleIssueTitle(issueRepository, cache, url);
      now = ISSUE_TITLE_CACHE_TTL_MS * 1000;
      await handleIssueTitle(issueRepository, cache, url);
      expect(issueRepository.getIssueOrPullRequestState).toHaveBeenCalledTimes(
        1,
      );
    });

    it('returns 429 with the error message when the repository throws a GitHub rate limit error and cache is empty', async () => {
      const issueRepository = mock<IssueRepository>();
      const rateLimitMessage =
        'Failed to fetch state for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
      issueRepository.getIssueOrPullRequestState.mockRejectedValue(
        new GitHubRateLimitError(rateLimitMessage),
      );
      const cache = new IssueTitleStateCache(() => 0);
      const response = await handleIssueTitle(
        issueRepository,
        cache,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: rateLimitMessage });
    });

    it('serves the stale cached value when the repository throws a GitHub rate limit error and a cache entry exists', async () => {
      const issueRepository = mock<IssueRepository>();
      const staleState = {
        state: 'OPEN',
        merged: false,
        isPullRequest: false,
        title: 'Stale title',
        stateReason: '',
      };
      const rateLimitMessage =
        'Failed to fetch state for https://github.com/o/r/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly';
      issueRepository.getIssueOrPullRequestState
        .mockResolvedValueOnce(staleState)
        .mockRejectedValue(new GitHubRateLimitError(rateLimitMessage));
      let now = 0;
      const cache = new IssueTitleStateCache(() => now);
      const url = 'https://github.com/o/r/issues/1';
      await handleIssueTitle(issueRepository, cache, url);
      now = ISSUE_TITLE_CACHE_TTL_MS + 1;
      const response = await handleIssueTitle(issueRepository, cache, url);
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual(staleState);
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestState.mockRejectedValue(
        new Error('Network timeout'),
      );
      const cache = new IssueTitleStateCache(() => 0);
      const response = await handleIssueTitle(
        issueRepository,
        cache,
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({ error: 'Network timeout' });
    });
  });

  describe('handlePullRequestStatus with the TTL cache', () => {
    const openPullRequest = {
      url: 'https://github.com/o/r/pull/1',
      branchName: 'feature-branch',
      createdAt: '2024-01-01T00:00:00Z',
      isDraft: false,
      isConflicted: true,
      mergeable: 'CONFLICTING',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: true,
      missingRequiredCheckNames: ['build', 'test'],
    };

    it('returns 400 when url is missing', async () => {
      const issueRepository = mock<IssueRepository>();
      const cache = new PullRequestStatusCache();
      const response = await handlePullRequestStatus(
        issueRepository,
        cache,
        null,
      );
      expect(response.statusCode).toBe(400);
    });

    it('serializes the open pull request status fields', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getOpenPullRequestCiStatus.mockResolvedValue(
        openPullRequest,
      );
      const cache = new PullRequestStatusCache(() => 0);
      const response = await handlePullRequestStatus(
        issueRepository,
        cache,
        openPullRequest.url,
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        found: true,
        status: {
          isConflicted: true,
          mergeableStatus: 'CONFLICTING',
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isBranchOutOfDate: true,
          missingRequiredCheckNames: ['build', 'test'],
        },
      });
    });

    it('reports not found when the repository returns no open pull request', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getOpenPullRequestCiStatus.mockResolvedValue(null);
      const cache = new PullRequestStatusCache(() => 0);
      const response = await handlePullRequestStatus(
        issueRepository,
        cache,
        'https://github.com/o/r/pull/9',
      );
      expect(response.body).toEqual({ found: false, status: null });
    });

    it('does not reach the review thread read, which no field of this response needs', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getOpenPullRequestCiStatus.mockResolvedValue(
        openPullRequest,
      );
      const cache = new PullRequestStatusCache(() => 0);
      await handlePullRequestStatus(
        issueRepository,
        cache,
        openPullRequest.url,
      );
      expect(issueRepository.getOpenPullRequest).not.toHaveBeenCalled();
    });

    it('caches within the TTL and re-fetches after the TTL elapses', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getOpenPullRequestCiStatus.mockResolvedValue(
        openPullRequest,
      );
      let now = 0;
      const cache = new PullRequestStatusCache(() => now);
      await handlePullRequestStatus(
        issueRepository,
        cache,
        openPullRequest.url,
      );
      now = PULL_REQUEST_STATUS_CACHE_TTL_MS - 1;
      await handlePullRequestStatus(
        issueRepository,
        cache,
        openPullRequest.url,
      );
      expect(issueRepository.getOpenPullRequestCiStatus).toHaveBeenCalledTimes(
        1,
      );
      now = PULL_REQUEST_STATUS_CACHE_TTL_MS;
      await handlePullRequestStatus(
        issueRepository,
        cache,
        openPullRequest.url,
      );
      expect(issueRepository.getOpenPullRequestCiStatus).toHaveBeenCalledTimes(
        2,
      );
    });

    it('returns 429 with the error message when the repository throws a GitHub rate limit error and cache is empty', async () => {
      const issueRepository = mock<IssueRepository>();
      const rateLimitMessage =
        'Failed to fetch CI status for https://github.com/o/r/pull/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2026-01-01T01:00:00.000Z)';
      issueRepository.getOpenPullRequestCiStatus.mockRejectedValue(
        new GitHubRateLimitError(rateLimitMessage),
      );
      const cache = new PullRequestStatusCache(() => 0);
      const response = await handlePullRequestStatus(
        issueRepository,
        cache,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(429);
      expect(response.body).toEqual({ error: rateLimitMessage });
    });

    it('serves the stale cached value when the repository throws a GitHub rate limit error and a cache entry exists', async () => {
      const issueRepository = mock<IssueRepository>();
      const openPullRequest = {
        url: 'https://github.com/o/r/pull/1',
        branchName: 'feature-branch',
        createdAt: '2024-01-01T00:00:00Z',
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      };
      const rateLimitMessage =
        'Failed to fetch CI status for https://github.com/o/r/pull/1: HTTP 403 GitHub rate limit exceeded, please retry shortly';
      issueRepository.getOpenPullRequestCiStatus
        .mockResolvedValueOnce(openPullRequest)
        .mockRejectedValue(new GitHubRateLimitError(rateLimitMessage));
      let now = 0;
      const cache = new PullRequestStatusCache(() => now);
      const url = 'https://github.com/o/r/pull/1';
      await handlePullRequestStatus(issueRepository, cache, url);
      now = PULL_REQUEST_STATUS_CACHE_TTL_MS + 1;
      const response = await handlePullRequestStatus(
        issueRepository,
        cache,
        url,
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        found: true,
        status: {
          isConflicted: false,
          mergeableStatus: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        },
      });
    });

    it('returns 502 with the error message when the repository throws a non-rate-limit error', async () => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getOpenPullRequestCiStatus.mockRejectedValue(
        new Error('Network timeout'),
      );
      const cache = new PullRequestStatusCache(() => 0);
      const response = await handlePullRequestStatus(
        issueRepository,
        cache,
        'https://github.com/o/r/pull/1',
      );
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({ error: 'Network timeout' });
    });
  });

  describe('handleProjectReadmeConfig', () => {
    const projectUrl = 'https://github.com/orgs/acme/projects/1';

    const makeResolver = (): ConsoleProjectResolver => {
      const project = mock<Project>();
      project.id = 'PVT_1';
      project.url = projectUrl;
      return async (pjcode) => (pjcode === 'acme' ? { pjcode, project } : null);
    };

    let fetchProjectReadmeSpy: jest.SpyInstance;

    beforeEach(() => {
      fetchProjectReadmeSpy = jest
        .spyOn(projectConfig, 'fetchProjectReadme')
        .mockResolvedValue(
          '# P\n<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 7\n</details>\n',
        );
    });

    afterEach(() => {
      fetchProjectReadmeSpy.mockRestore();
    });

    it('returns 502 when resolveProject is null', async () => {
      const response = await handleProjectReadmeConfig(
        null,
        () => 'token',
        'acme',
      );
      expect(response.statusCode).toBe(502);
    });

    it('returns 502 when githubToken is null', async () => {
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        null,
        'acme',
      );
      expect(response.statusCode).toBe(502);
    });

    it('returns 400 when pjcode is null', async () => {
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        () => 'token',
        null,
      );
      expect(response.statusCode).toBe(400);
    });

    it('returns 404 when project is not found', async () => {
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        () => 'token',
        'unknown',
      );
      expect(response.statusCode).toBe(404);
    });

    it('returns maximumPreparingIssuesCount null when readme is null', async () => {
      fetchProjectReadmeSpy.mockResolvedValue(null);
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        () => 'token',
        'acme',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ maximumPreparingIssuesCount: null });
    });

    it('returns 502 with the read error when the README cannot be read', async () => {
      fetchProjectReadmeSpy.mockRejectedValue(
        new Error('GraphQL request failed: HTTP 403'),
      );
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        () => 'token',
        'acme',
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'GraphQL request failed: HTTP 403' },
      });
    });

    it.each([
      {
        case: 'the project resolver is not configured',
        resolveProject: null,
        resolveGithubToken: (): string => 'token',
        message: 'project resolver is not configured',
      },
      {
        case: 'the github token is not configured',
        resolveProject: makeResolver(),
        resolveGithubToken: null,
        message: 'github token is not configured',
      },
      {
        case: 'the project owner cannot be determined from the project URL',
        resolveProject: ((): ConsoleProjectResolver => {
          const project = mock<Project>();
          project.id = 'PVT_2';
          project.url = 'not a url';
          return async (pjcode) =>
            pjcode === 'acme' ? { pjcode, project } : null;
        })(),
        resolveGithubToken: (): string => 'token',
        message: 'cannot determine project owner from project URL',
      },
    ])(
      'logs the target, the 502 response status and the message when $case',
      async ({ resolveProject, resolveGithubToken, message }) => {
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        await handleProjectReadmeConfig(
          resolveProject,
          resolveGithubToken,
          'acme',
        );
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          `console read failed: target=project README config pjcode=acme responseStatus=502 githubStatus=unknown error=${message}`,
        );
        consoleErrorSpy.mockRestore();
      },
    );

    it('logs the project URL, the 502 response status and the error message when the README cannot be read', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      fetchProjectReadmeSpy.mockRejectedValue(
        new Error('GraphQL request failed: HTTP 403'),
      );
      await handleProjectReadmeConfig(makeResolver(), () => 'token', 'acme');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        `console read failed: target=${projectUrl} responseStatus=502 githubStatus=403 error=GraphQL request failed: HTTP 403`,
      );
      consoleErrorSpy.mockRestore();
    });

    it('returns 502 when the README config section is not valid YAML', async () => {
      fetchProjectReadmeSpy.mockResolvedValue(
        '# P\n<details>\n<summary>config</summary>\ninvalid: [unclosed\n</details>\n',
      );
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        () => 'token',
        'acme',
      );
      expect(response.statusCode).toBe(502);
    });

    it('returns maximumPreparingIssuesCount from parsed readme config', async () => {
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        (owner: string) => (owner === 'acme' ? 'gh-token' : 'default'),
        'acme',
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ maximumPreparingIssuesCount: 7 });
      expect(fetchProjectReadmeSpy).toHaveBeenCalledWith(
        projectUrl,
        'gh-token',
      );
    });

    it('resolves github token using the project organization owner', async () => {
      const tokenResolver = jest.fn((owner: string) =>
        owner === 'acme' ? 'acme-token' : 'other-token',
      );
      const response = await handleProjectReadmeConfig(
        makeResolver(),
        tokenResolver,
        'acme',
      );
      expect(response.statusCode).toBe(200);
      expect(tokenResolver).toHaveBeenCalledWith('acme');
      expect(fetchProjectReadmeSpy).toHaveBeenCalledWith(
        projectUrl,
        'acme-token',
      );
    });
  });
});
