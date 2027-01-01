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
  GitHubAppReadRefusedError,
  hasRateLimitSignals,
  rateLimitResponseResetAt,
} from './issue/githubRateLimitRetry';

export type ReadTokenSource = () => Promise<string[]>;

export const noReadTokens: ReadTokenSource = async () => [];

/**
 * `owner-token`: when every App read token is exhausted, read with the owner
 * token. `rate-limit-error`: when every App read token is exhausted, throw
 * GitHubRateLimitError carrying the latest reset time, so the caller reads
 * again after the reset and the owner token's quota is not spent.
 */
export type ExhaustedReadTokenPolicy = 'owner-token' | 'rate-limit-error';

const latestResetAt = (resetAts: string[]): string | null =>
  resetAts.reduce<string | null>(
    (latest, resetAt) =>
      latest === null || Date.parse(resetAt) > Date.parse(latest)
        ? resetAt
        : latest,
    null,
  );

const rateLimitResetAtOfExhaustedError = (error: unknown): string | null => {
  if (error instanceof GitHubRateLimitError) {
    return error.rateLimitResetAt;
  }
  const response: unknown =
    typeof error === 'object' && error !== null && 'response' in error
      ? error.response
      : undefined;
  return isHttpResponseLike(response)
    ? rateLimitResponseResetAt(response.headers, Date.now())
    : null;
};

export const withGithubReadToken = async <T>(
  bucket: ReadQuotaBucket,
  readTokenSource: ReadTokenSource,
  ownerToken: string,
  call: (token: string) => Promise<T>,
  exhaustedReadTokenPolicy: ExhaustedReadTokenPolicy = 'owner-token',
): Promise<T> => {
  const readTokens = await readTokenSource();
  if (readTokens.length === 0) {
    return call(ownerToken);
  }
  const quotas = await Promise.all(
    readTokens.map((token) =>
      readGithubRateLimitQuota(token, fetchGithubRateLimitJson),
    ),
  );
  const exhaustedResetAts: string[] = [];
  for (const index of orderIndicesByRemainingQuota(quotas, bucket)) {
    const token = readTokens[index];
    try {
      return await call(token);
    } catch (error) {
      if (await isExhaustedReadTokenError(error)) {
        console.error(
          `GitHub App read token #${index} cannot serve the ${bucket} bucket (rate limit or rejected); trying the next token`,
        );
        const resetAt = rateLimitResetAtOfExhaustedError(error);
        if (resetAt !== null) {
          exhaustedResetAts.push(resetAt);
        }
        continue;
      }
      if (isGitHubAppReadRefusedError(error)) {
        console.error(
          `GitHub App read token #${index} refused the ${bucket} read; retrying with the owner token`,
        );
        return call(ownerToken);
      }
      throw error;
    }
  }
  if (exhaustedReadTokenPolicy === 'rate-limit-error') {
    throw new GitHubRateLimitError(
      `All GitHub App read tokens are exhausted for the ${bucket} bucket; not reading with the owner token`,
      latestResetAt(exhaustedResetAts),
    );
  }
  console.error(
    `All GitHub App read tokens are exhausted for the ${bucket} bucket; falling back to the owner token`,
  );
  return call(ownerToken);
};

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
 * 401, 403 or 404, are retried once with the owner token. A 304 is a valid
 * conditional-request answer.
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
    return withGithubReadToken(
      bucket,
      this.readTokenSource,
      this.ghToken,
      call,
    );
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

const isGitHubAppReadRefusedError = (error: unknown): boolean => {
  if (error instanceof GitHubAppReadRefusedError) {
    return true;
  }
  const response: unknown =
    typeof error === 'object' && error !== null && 'response' in error
      ? error.response
      : undefined;
  return (
    isHttpResponseLike(response) &&
    (response.status === 401 ||
      response.status === 403 ||
      response.status === 404)
  );
};
