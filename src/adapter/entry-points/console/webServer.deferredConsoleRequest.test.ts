import * as http from 'http';
import * as os from 'os';
import * as path from 'path';

import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { startWebServer } from './webServer';

const request = (
  server: http.Server,
  requestPath: string,
  body: Record<string, unknown>,
): Promise<{ statusCode: number }> => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on a TCP port');
  }
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const httpRequest = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: requestPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        response.resume();
        response.on('end', () =>
          resolve({ statusCode: response.statusCode ?? 0 }),
        );
      },
    );
    httpRequest.on('error', reject);
    httpRequest.end(payload);
  });
};

const closeServer = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });

const project = (): Project => {
  const value = mock<Project>();
  value.id = 'PVT_1';
  return value;
};

const serverOptions = (
  issueRepository: IssueRepository,
  deferRateLimitedRequest: (request: {
    operation: 'create_issue' | 'review';
    body: Record<string, unknown>;
    rateLimitResetAt: string | null;
  }) => void,
) => ({
  accessToken: 'integration-test-token-value',
  uiDistDir: path.join(os.tmpdir(), 'missing-console-ui-dist'),
  consoleDataOutputDir: null,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  issueRepository,
  resolveProject: async () => ({ pjcode: 'acme', project: project() }),
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: () => true,
  deferRateLimitedRequest,
  port: 0,
});

describe('web server deferred console requests', () => {
  it('defers create_issue when authentication is rate limited', async () => {
    const issueRepository = mock<IssueRepository>();
    const rateLimitError = new GitHubRateLimitError(
      'authentication rate limited',
      '2026-12-29T01:00:00.000Z',
    );
    issueRepository.getAuthenticatedUserLogin.mockRejectedValue(rateLimitError);
    const deferRateLimitedRequest = jest.fn();
    const server = await startWebServer(
      serverOptions(issueRepository, deferRateLimitedRequest),
    );
    try {
      const body = {
        actionId: 'deferred-create-1',
        pjcode: 'acme',
        nameWithOwner: 'org/repo',
        title: 'Deferred issue',
      };
      const response = await request(
        server,
        '/api/createissue?k=integration-test-token-value',
        body,
      );
      expect(response.statusCode).toBe(200);
      expect(deferRateLimitedRequest).toHaveBeenCalledWith({
        operation: 'create_issue',
        body,
        rateLimitResetAt: '2026-12-29T01:00:00.000Z',
      });
    } finally {
      await closeServer(server);
    }
  });

  it('defers review when pull request detail is rate limited', async () => {
    const issueRepository = mock<IssueRepository>();
    issueRepository.getProjectItemById.mockResolvedValue({
      itemId: 'PVTI_1',
      projectId: 'PVT_1',
      url: 'https://github.com/org/repo/pull/1',
      isPr: true,
    });
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/org/repo/pull/1',
      branchName: 'feature',
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockRejectedValue(
      new GitHubRateLimitError(
        'pull request detail rate limited',
        '2026-12-29T02:00:00.000Z',
      ),
    );
    const deferRateLimitedRequest = jest.fn();
    const server = await startWebServer(
      serverOptions(issueRepository, deferRateLimitedRequest),
    );
    try {
      const body = {
        actionId: 'deferred-review-1',
        pjcode: 'acme',
        nameWithOwner: 'org/repo',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/org/repo/pull/1',
        projectItemId: 'PVTI_1',
      };
      const response = await request(
        server,
        '/api/review?k=integration-test-token-value',
        body,
      );
      expect(response.statusCode).toBe(200);
      expect(deferRateLimitedRequest).toHaveBeenCalledWith({
        operation: 'review',
        body,
        rateLimitResetAt: '2026-12-29T02:00:00.000Z',
      });
    } finally {
      await closeServer(server);
    }
  });
});
