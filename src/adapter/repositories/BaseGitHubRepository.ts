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

/**
 * Reads with the GitHub App read tokens, most remaining quota first. A refusal
 * (401, 403 or 404 without a rate-limit signal) from an App token that comes
 * before any rate-limited token reads with the owner token at once, as the App
 * cannot serve that repository. Once any App token is rate-limited, the owner
 * token is never used: the read moves on to the next App token, and if none
 * can read, throws GitHubRateLimitError carrying the latest reset time. With no
 * App token, reads with the owner token.
 */
export const withGithubReadToken = async <T>(
  bucket: ReadQuotaBucket,
  readTokenSource: ReadTokenSource,
  ownerToken: string,
  call: (token: string) => Promise<T>,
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
  let exhaustedTokenCount = 0;
  const anyTokenQuotaExhausted = quotas.some(
    (quota) => quota !== null && quota[bucket] === 0,
  );
  for (const index of orderIndicesByRemainingQuota(quotas, bucket)) {
    const token = readTokens[index];
    try {
      return await call(token);
    } catch (error) {
      if (await isExhaustedReadTokenError(error)) {
        console.error(
          `GitHub App read token #${index} is rate-limited for the ${bucket} bucket; trying the next token`,
        );
        exhaustedTokenCount += 1;
        const resetAt = rateLimitResetAtOfExhaustedError(error);
        if (resetAt !== null) {
          exhaustedResetAts.push(resetAt);
        }
        continue;
      }
      if (isGitHubAppReadRefusedError(error)) {
        if (exhaustedTokenCount > 0) {
          console.error(
            `GitHub App read token #${index} refused the ${bucket} read after another token was rate-limited; not reading with the owner token`,
          );
          break;
        }
        if (anyTokenQuotaExhausted) {
          console.error(
            `GitHub App read token #${index} refused the ${bucket} read while another token has no ${bucket} quota left; trying the next token, not the owner token`,
          );
          continue;
        }
        console.error(
          `GitHub App read token #${index} refused the ${bucket} read; retrying with the owner token`,
        );
        return call(ownerToken);
      }
      throw error;
    }
  }
  throw new GitHubRateLimitError(
    `GitHub App read tokens are rate-limited for the ${bucket} bucket; not reading with the owner token`,
    latestResetAt(exhaustedResetAts),
  );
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
