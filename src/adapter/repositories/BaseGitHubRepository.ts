import { LocalStorageRepository } from './LocalStorageRepository';
import {
  fetchGithubRateLimitJson,
  readGithubRateLimitQuota,
} from './githubRateLimitQuota';
import {
  orderIndicesByRemainingQuota,
  type ReadQuotaBucket,
} from './githubReadQuotaOrdering';
import {
  GitHubRateLimitError,
  hasRateLimitSignals,
} from './issue/githubRateLimitRetry';

export type ReadTokenSource = () => Promise<string[]>;

export const noReadTokens: ReadTokenSource = async () => [];

type HttpResponseLike = {
  status: number;
  headers: Headers;
  clone: () => { text: () => Promise<string> };
};

const isHttpResponseLike = (value: unknown): value is HttpResponseLike =>
  typeof value === 'object' &&
  value !== null &&
  'status' in value &&
  typeof value.status === 'number' &&
  'headers' in value &&
  'clone' in value &&
  typeof value.clone === 'function';

/**
 * A GitHub App read token is exhausted only when GitHub reports a rate limit
 * (429, or a rate-limit signal in the headers or body). Other refusals, such as
 * 401, 403 or 404, are not quota exhaustion and are returned to the caller. A 304
 * is a valid conditional-request answer.
 */
export const isExhaustedReadTokenResponse = async (
  response: unknown,
): Promise<boolean> => {
  if (!isHttpResponseLike(response)) {
    return false;
  }
  if (response.status === 429) {
    return true;
  }
  const bodyText = await response
    .clone()
    .text()
    .catch(() => '');
  return hasRateLimitSignals(response.status, response.headers, bodyText);
};

const isExhaustedReadTokenError = async (error: unknown): Promise<boolean> => {
  if (error instanceof GitHubRateLimitError) {
    return true;
  }
  const response: unknown =
    typeof error === 'object' && error !== null && 'response' in error
      ? error.response
      : undefined;
  return isExhaustedReadTokenResponse(response);
};

export class BaseGitHubRepository {
  constructor(
    readonly localStorageRepository: LocalStorageRepository,
    readonly ghToken: string = process.env.GH_TOKEN || 'dummy',
    readonly readTokenSource: ReadTokenSource = noReadTokens,
  ) {}

  protected async withReadToken<T>(
    bucket: ReadQuotaBucket,
    call: (token: string) => Promise<T>,
  ): Promise<T> {
    const readTokens = await this.readTokenSource();
    if (readTokens.length === 0) {
      return call(this.ghToken);
    }
    const quotas = await Promise.all(
      readTokens.map((token) =>
        readGithubRateLimitQuota(token, fetchGithubRateLimitJson),
      ),
    );
    for (const index of orderIndicesByRemainingQuota(quotas, bucket)) {
      const token = readTokens[index];
      try {
        return await call(token);
      } catch (error) {
        if (!(await isExhaustedReadTokenError(error))) {
          throw error;
        }
        console.error(
          `GitHub App read token #${index} cannot serve the ${bucket} bucket (rate limit or rejected); trying the next token`,
        );
      }
    }
    console.error(
      `All GitHub App read tokens are exhausted for the ${bucket} bucket; falling back to the owner token`,
    );
    return call(this.ghToken);
  }

  protected extractIssueFromUrl = (
    issueUrl: string,
  ): { owner: string; repo: string; issueNumber: number; isIssue: boolean } => {
    const match = issueUrl.match(
      /https:\/\/github.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/,
    );
    if (!match) {
      throw new Error(`Invalid issue URL: ${issueUrl}`);
    }
    const [, owner, repo, pullOrIssue, issueNumberStr] = match;
    const issueNumber = parseInt(issueNumberStr, 10);
    if (isNaN(issueNumber)) {
      throw new Error(
        `Invalid issue number: ${issueNumberStr}. URL: ${issueUrl}`,
      );
    }
    return { owner, repo, issueNumber, isIssue: pullOrIssue === 'issues' };
  };
}
