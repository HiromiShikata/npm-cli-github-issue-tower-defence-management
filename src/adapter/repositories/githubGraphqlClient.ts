import { isRateLimitWaitAllowed } from './issue/githubRateLimitWaitPolicy';
import {
  GitHubRateLimitError,
  hasRateLimitSignals,
  isGitHubRateLimitError,
  rateLimitResponseResetAt,
} from './issue/githubRateLimitRetry';
import ky, { HTTPError } from 'ky';
import { githubRequestConnectionLossKyOptions } from './githubRequestConnectionLossObserver';
import {
  extractCallSite,
  CALL_SITE_FRAME_COUNT,
  CALL_SITE_SEPARATOR,
  UNKNOWN_CALL_SITE,
} from './stackFrameUtils';

export const GITHUB_GRAPHQL_ENDPOINT = 'https://api.github.com/graphql';

export const GITHUB_GRAPHQL_REQUEST_TIMEOUT_MS = 120_000;

export const RATE_LIMIT_SELECTION = 'rateLimit { cost remaining }';

export type GithubGraphqlRateLimit = {
  cost: number;
  remaining: number;
};

export const isMutationOperation = (query: string): boolean =>
  query.trimStart().startsWith('mutation');

export const extractGraphqlOperationName = (query: string): string => {
  const match = query.match(
    /^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/,
  );
  return match ? match[1] : 'anonymous';
};

export const injectRateLimitSelection = (query: string): string => {
  if (isMutationOperation(query)) {
    return query;
  }
  const lastBraceIndex = query.lastIndexOf('}');
  if (lastBraceIndex === -1) {
    return query;
  }
  return `${query.slice(0, lastBraceIndex)}  ${RATE_LIMIT_SELECTION}\n${query.slice(lastBraceIndex)}`;
};

const extractRateLimit = (
  responseBody: unknown,
): GithubGraphqlRateLimit | null => {
  if (
    typeof responseBody !== 'object' ||
    responseBody === null ||
    !('data' in responseBody)
  ) {
    return null;
  }
  const data: unknown = responseBody.data;
  if (typeof data !== 'object' || data === null || !('rateLimit' in data)) {
    return null;
  }
  const rateLimit: unknown = data.rateLimit;
  if (
    typeof rateLimit !== 'object' ||
    rateLimit === null ||
    !('cost' in rateLimit) ||
    !('remaining' in rateLimit)
  ) {
    return null;
  }
  const { cost, remaining } = rateLimit;
  if (typeof cost !== 'number' || typeof remaining !== 'number') {
    return null;
  }
  return { cost, remaining };
};

export const GRAPHQL_CALL_SITE_FRAME_COUNT = CALL_SITE_FRAME_COUNT;
export const GRAPHQL_CALL_SITE_SEPARATOR = CALL_SITE_SEPARATOR;
export const UNKNOWN_GRAPHQL_CALL_SITE = UNKNOWN_CALL_SITE;

const GRAPHQL_CLIENT_MODULE_NAME = 'githubGraphqlClient';

export const extractGraphqlCallSite = (
  stack: string | undefined,
  modulePath: string = __filename,
): string =>
  extractCallSite(
    stack,
    (name) => name === GRAPHQL_CLIENT_MODULE_NAME,
    modulePath,
  );

export const captureGraphqlCallSite = (): string =>
  extractGraphqlCallSite(new Error().stack);

export const logGithubGraphqlCost = (params: {
  query: string;
  responseBody: unknown;
  callSite?: string;
  now?: () => Date;
}): void => {
  const rateLimit = extractRateLimit(params.responseBody);
  if (!rateLimit) {
    return;
  }
  const now = params.now ?? (() => new Date());
  const callSite = params.callSite ?? UNKNOWN_GRAPHQL_CALL_SITE;
  try {
    console.log(
      `${now().toISOString()} githubGraphqlClient: query=${extractGraphqlOperationName(params.query)} cost=${rateLimit.cost} remaining=${rateLimit.remaining} caller=${callSite}`,
    );
  } catch (error: unknown) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'EPIPE'
    ) {
      return;
    }
    throw error;
  }
};

export const GRAPHQL_RETRY_LIMIT = 2;
export const GRAPHQL_RETRY_STATUS_CODES: number[] = [500, 502, 503, 504];

export const GRAPHQL_TRANSIENT_ERROR_PATTERN = /something went wrong/i;
export const GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS = 5_000;

export const isTransientGraphqlResponse = (response: unknown): boolean => {
  if (typeof response !== 'object' || response === null) {
    return false;
  }
  if (!('errors' in response)) {
    return false;
  }
  const errors: unknown = response.errors;
  if (!Array.isArray(errors)) {
    return false;
  }
  return errors.some((e: unknown) => {
    if (typeof e !== 'object' || e === null || !('message' in e)) {
      return false;
    }
    const message: unknown = e.message;
    return (
      typeof message === 'string' &&
      GRAPHQL_TRANSIENT_ERROR_PATTERN.test(message)
    );
  });
};

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const KNOWN_GRAPHQL_MUTATION_FIELD_NAMES = [
  'updateProjectV2ItemFieldValue',
  'clearProjectV2ItemFieldValue',
  'updateProjectV2Field',
  'addProjectV2ItemById',
  'createProjectV2Field',
  'deleteProjectV2Item',
] as const;

const extractInvokedGraphqlMutationFieldName = (
  query: string,
): (typeof KNOWN_GRAPHQL_MUTATION_FIELD_NAMES)[number] | null => {
  const invokedFieldNames = KNOWN_GRAPHQL_MUTATION_FIELD_NAMES.filter(
    (fieldName) => query.includes(`${fieldName}(`),
  );
  return invokedFieldNames.length === 1 ? invokedFieldNames[0] : null;
};

const hasDefinedNonNullId = (option: unknown): boolean => {
  if (typeof option !== 'object' || option === null || !('id' in option)) {
    return false;
  }
  return option.id !== undefined && option.id !== null;
};

export const isMutationSafeToRetryOnParseFailure = (
  query: string,
  variables?: Record<string, unknown>,
): boolean => {
  if (!isMutationOperation(query)) {
    return true;
  }
  const invokedFieldName = extractInvokedGraphqlMutationFieldName(query);
  if (
    invokedFieldName === 'updateProjectV2ItemFieldValue' ||
    invokedFieldName === 'clearProjectV2ItemFieldValue'
  ) {
    return true;
  }
  if (invokedFieldName === 'updateProjectV2Field') {
    const options: unknown = variables?.options;
    return Array.isArray(options) && options.every(hasDefinedNonNullId);
  }
  return false;
};

export const postGithubGraphqlJson = async <T>(
  params: {
    ghToken: string;
    query: string;
    variables?: Record<string, unknown>;
  },
  sleep: (ms: number) => Promise<void> = realSleep,
): Promise<T> => {
  const callSite = captureGraphqlCallSite();
  const operationName = extractGraphqlOperationName(params.query);
  let attempt = 0;
  for (;;) {
    if (isMutationOperation(params.query)) {
      console.log(
        `${new Date().toISOString()} githubGraphqlClient: mutation=${extractGraphqlOperationName(params.query)} caller=${callSite}`,
      );
    }
    let response: T;
    try {
      response = await ky
        .post(GITHUB_GRAPHQL_ENDPOINT, {
          ...githubRequestConnectionLossKyOptions(),
          json: {
            query: injectRateLimitSelection(params.query),
            ...(params.variables !== undefined
              ? { variables: params.variables }
              : {}),
          },
          headers: {
            Authorization: `Bearer ${params.ghToken}`,
          },
          timeout: GITHUB_GRAPHQL_REQUEST_TIMEOUT_MS,
          retry: {
            limit: GRAPHQL_RETRY_LIMIT,
            methods: ['post'],
            statusCodes: GRAPHQL_RETRY_STATUS_CODES,
          },
          hooks: {
            beforeRetry: [
              ({ error, retryCount }) => {
                const status =
                  error instanceof HTTPError ? error.response.status : 'none';
                console.log(
                  `${new Date().toISOString()} githubGraphqlClient: retry operation=${operationName} attempt=${retryCount} status=${status}`,
                );
              },
            ],
          },
        })
        .json<T>();
    } catch (error) {
      if (error instanceof SyntaxError) {
        const isRetryEligible = isMutationSafeToRetryOnParseFailure(
          params.query,
          params.variables,
        );
        if (isRetryEligible && attempt < GRAPHQL_RETRY_LIMIT) {
          console.log(
            `postGithubGraphqlJson: GitHub GraphQL API returned a non-JSON response. Backing off ${GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS}ms before retry ${attempt + 1}/${GRAPHQL_RETRY_LIMIT}.`,
          );
          await sleep(GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS);
          attempt++;
          continue;
        }
        throw new Error(
          `GitHub GraphQL API returned a non-JSON response: ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }
    logGithubGraphqlCost({
      query: params.query,
      responseBody: response,
      callSite,
    });
    if (
      attempt < GRAPHQL_RETRY_LIMIT &&
      isMutationOperation(params.query) &&
      isTransientGraphqlResponse(response)
    ) {
      console.log(
        `postGithubGraphqlJson: GitHub returned a transient error. Backing off ${GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS}ms before retry ${attempt + 1}/${GRAPHQL_RETRY_LIMIT}.`,
      );
      await sleep(GRAPHQL_TRANSIENT_ERROR_BACKOFF_MS);
      attempt++;
      continue;
    }
    return response;
  }
};

export const fetchGithubGraphql = async (params: {
  ghToken: string;
  query: string;
  variables?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<Response> => {
  const callSite = captureGraphqlCallSite();
  const response = await fetch(GITHUB_GRAPHQL_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.ghToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: injectRateLimitSelection(params.query),
      variables: params.variables,
    }),
    signal: AbortSignal.timeout(
      params.timeoutMs ?? GITHUB_GRAPHQL_REQUEST_TIMEOUT_MS,
    ),
  });
  if (response.ok) {
    const responseBody: unknown = await response
      .clone()
      .json()
      .catch((): null => null);
    if (!isRateLimitWaitAllowed() && isGitHubRateLimitError(responseBody)) {
      throw new GitHubRateLimitError(
        'GitHub GraphQL rate limit exceeded',
        rateLimitResponseResetAt(response.headers, Date.now()),
      );
    }
    logGithubGraphqlCost({
      query: params.query,
      responseBody,
      callSite,
    });
  }
  if (
    !isRateLimitWaitAllowed() &&
    !response.ok &&
    (response.status === 429 ||
      hasRateLimitSignals(
        response.status,
        response.headers,
        await response.clone().text(),
      ))
  ) {
    throw new GitHubRateLimitError(
      `GitHub GraphQL rate limit exceeded (HTTP ${response.status})`,
      rateLimitResponseResetAt(response.headers, Date.now()),
    );
  }
  return response;
};
