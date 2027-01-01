import {
  githubRateLimitResetAt,
  isGitHubRateLimitError,
} from '../../repositories/issue/githubRateLimitRetry';
import { isRateLimitWaitAllowed } from '../../repositories/issue/githubRateLimitWaitPolicy';
import {
  projectConfigForRepositoryResolve,
  projectUrlKeyOf,
} from '../../../domain/services/projectRepositoryScope';
import { projectRepositoryListsByPjcodeLoad } from '../../repositories/projectRepositoryListsLoad';

export type ConsoleGithubTokenResolver = (repositoryOwner: string) => string;

export type ConsoleGithubTokenByRepositoryResolver = (
  repositoryOwner: string,
  repositoryName: string,
) => string;

export type ConsoleGithubTokenByProjectUrlResolver = (
  projectUrl: string,
) => string;

export type ConsoleProjectRepositories = Record<string, string[]>;

export const extractRepositoryOwner = (
  issueOrPullRequestUrl: string,
): string | null => {
  const match = issueOrPullRequestUrl.match(
    /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/[A-Za-z0-9._-]+\/(?:issues|pull)\/\d+/,
  );
  return match ? match[1] : null;
};

export const extractRepositoryReference = (
  issueOrPullRequestUrl: string,
): { owner: string; repo: string } | null => {
  const match = issueOrPullRequestUrl.match(
    /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/\d+/,
  );
  return match ? { owner: match[1], repo: match[2] } : null;
};

export const createConsoleIssueRepositoryResolver = <IssueRepositoryType>(
  resolveGithubToken: ConsoleGithubTokenResolver,
  buildIssueRepositoryForToken: (githubToken: string) => IssueRepositoryType,
  resolveGithubTokenByRepository?: ConsoleGithubTokenByRepositoryResolver,
): ((issueOrPullRequestUrl: string) => IssueRepositoryType) => {
  return (issueOrPullRequestUrl: string): IssueRepositoryType => {
    const reference = extractRepositoryReference(issueOrPullRequestUrl);
    if (reference === null) {
      throw new Error(
        `The repository owner cannot be read from the operated url: ${issueOrPullRequestUrl}`,
      );
    }
    const githubToken =
      resolveGithubTokenByRepository === undefined
        ? resolveGithubToken(reference.owner)
        : resolveGithubTokenByRepository(reference.owner, reference.repo);
    return buildIssueRepositoryForToken(githubToken);
  };
};

export const extractProjectOwner = (projectUrl: string): string | null => {
  const match = projectUrl.match(
    /^https:\/\/github\.com\/(?:orgs|users)\/([A-Za-z0-9._-]+)\/projects\/\d+/,
  );
  return match ? match[1] : null;
};

export const createConsoleProjectRepositoryResolver = <ProjectRepositoryType>(
  resolveGithubToken: ConsoleGithubTokenResolver,
  buildProjectRepositoryForToken: (
    githubToken: string,
  ) => ProjectRepositoryType,
  resolveGithubTokenByProjectUrl?: ConsoleGithubTokenByProjectUrlResolver,
): ((projectUrl: string) => ProjectRepositoryType) => {
  return (projectUrl: string): ProjectRepositoryType => {
    const projectOwner = extractProjectOwner(projectUrl);
    if (projectOwner === null) {
      throw new Error(
        `The project owner cannot be read from the project url: ${projectUrl}`,
      );
    }
    const githubToken =
      resolveGithubTokenByProjectUrl === undefined
        ? resolveGithubToken(projectOwner)
        : resolveGithubTokenByProjectUrl(projectUrl);
    return buildProjectRepositoryForToken(githubToken);
  };
};

export const createConsoleGithubTokenResolverByItemUrl = (
  resolveGithubToken: ConsoleGithubTokenResolver,
  resolveGithubTokenByRepository?: ConsoleGithubTokenByRepositoryResolver,
): ((itemUrl: string) => string) => {
  return (itemUrl: string): string => {
    const reference = extractRepositoryReference(itemUrl);
    if (reference === null) {
      throw new Error(
        `The repository owner cannot be read from the url: ${itemUrl}`,
      );
    }
    return resolveGithubTokenByRepository === undefined
      ? resolveGithubToken(reference.owner)
      : resolveGithubTokenByRepository(reference.owner, reference.repo);
  };
};

export const createConsoleProjectNameResolver = (
  consoleProjectUrls: Record<string, string> | null,
): ((repositoryOwner: string) => string | null) => {
  return (repositoryOwner: string): string | null => {
    if (consoleProjectUrls === null) {
      return null;
    }
    const normalizedOwner = repositoryOwner.toLowerCase();
    return (
      Object.entries(consoleProjectUrls).find(
        ([, projectUrl]) =>
          extractProjectOwner(projectUrl)?.toLowerCase() === normalizedOwner,
      )?.[0] ?? null
    );
  };
};

export const createConsoleRepositoryProjectNameResolver = (
  consoleProjectUrls: Record<string, string> | null,
  consoleProjectRepositories: ConsoleProjectRepositories | null,
): ((repositoryOwner: string, repositoryName?: string) => string | null) => {
  return (repositoryOwner: string, repositoryName?: string): string | null => {
    if (consoleProjectUrls === null) {
      return null;
    }
    if (repositoryName === undefined) {
      return createConsoleProjectNameResolver(consoleProjectUrls)(
        repositoryOwner,
      );
    }
    const matched = projectConfigForRepositoryResolve(
      Object.entries(consoleProjectUrls).map(([pjcode, projectUrl]) => ({
        pjcode,
        org: extractProjectOwner(projectUrl) ?? '',
        projectUrl,
        repositories: consoleProjectRepositories?.[pjcode] ?? null,
      })),
      { owner: repositoryOwner, repo: repositoryName },
    );
    return matched?.pjcode ?? null;
  };
};

export const createConsoleGithubTokenResolverByRepository = (
  defaultToken: string,
  consoleProjectUrls: Record<string, string> | null,
  consoleGithubTokens: Record<string, string> | null,
  consoleProjectRepositories: ConsoleProjectRepositories | null = null,
): ConsoleGithubTokenByRepositoryResolver => {
  const resolveProjectName = createConsoleRepositoryProjectNameResolver(
    consoleProjectUrls,
    consoleProjectRepositories,
  );
  const resolvedTokenByRepositoryKey = new Map<string, string>();
  return (repositoryOwner: string, repositoryName: string): string => {
    const cacheKey = `repository:${repositoryOwner}/${repositoryName}`;
    const alreadyResolved = resolvedTokenByRepositoryKey.get(cacheKey);
    if (alreadyResolved !== undefined) {
      return alreadyResolved;
    }
    if (consoleProjectUrls === null || consoleGithubTokens === null) {
      return defaultToken;
    }
    const matchedPjcode = resolveProjectName(repositoryOwner, repositoryName);
    if (matchedPjcode === null) {
      return defaultToken;
    }
    const token = consoleGithubTokens[matchedPjcode];
    if (token === undefined || token.trim().length === 0) {
      throw new Error(
        `The GitHub token for pjcode "${matchedPjcode}" is not configured: set consoleGithubTokens.${matchedPjcode} in the console config file`,
      );
    }
    const trimmedToken = token.trim();
    resolvedTokenByRepositoryKey.set(cacheKey, trimmedToken);
    return trimmedToken;
  };
};

export const createConsoleGithubTokenResolverByProjectUrl = (
  defaultToken: string,
  consoleProjectUrls: Record<string, string> | null,
  consoleGithubTokens: Record<string, string> | null,
): ConsoleGithubTokenByProjectUrlResolver => {
  const resolveProjectName =
    createConsoleProjectNameResolver(consoleProjectUrls);
  const resolvedTokenByProjectUrl = new Map<string, string>();
  return (projectUrl: string): string => {
    const cacheKey = `project:${projectUrlKeyOf(projectUrl)}`;
    const alreadyResolved = resolvedTokenByProjectUrl.get(cacheKey);
    if (alreadyResolved !== undefined) {
      return alreadyResolved;
    }
    if (consoleProjectUrls === null || consoleGithubTokens === null) {
      return defaultToken;
    }
    const matchedPjcode =
      Object.entries(consoleProjectUrls).find(
        ([, configuredProjectUrl]) =>
          projectUrlKeyOf(configuredProjectUrl) === projectUrlKeyOf(projectUrl),
      )?.[0] ?? resolveProjectName(extractProjectOwner(projectUrl) ?? '');
    if (matchedPjcode === null) {
      return defaultToken;
    }
    const token = consoleGithubTokens[matchedPjcode];
    if (token === undefined || token.trim().length === 0) {
      throw new Error(
        `The GitHub token for pjcode "${matchedPjcode}" is not configured: set consoleGithubTokens.${matchedPjcode} in the console config file`,
      );
    }
    const trimmedToken = token.trim();
    resolvedTokenByProjectUrl.set(cacheKey, trimmedToken);
    return trimmedToken;
  };
};

export const createConsoleGithubTokenResolver = (
  defaultToken: string,
  consoleProjectUrls: Record<string, string> | null,
  consoleGithubTokens: Record<string, string> | null,
  _consoleProjectRepositories: ConsoleProjectRepositories | null = null,
): ConsoleGithubTokenResolver => {
  const resolvedTokenByRepositoryKey = new Map<string, string>();
  const resolveProjectName =
    createConsoleProjectNameResolver(consoleProjectUrls);
  return (repositoryOwner: string): string => {
    const cacheKey = `owner:${repositoryOwner}`;
    const alreadyResolved = resolvedTokenByRepositoryKey.get(cacheKey);
    if (alreadyResolved !== undefined) {
      return alreadyResolved;
    }
    if (consoleProjectUrls === null || consoleGithubTokens === null) {
      return defaultToken;
    }
    const matchedPjcode = resolveProjectName(repositoryOwner);
    if (matchedPjcode === null) {
      return defaultToken;
    }
    const token = consoleGithubTokens[matchedPjcode];
    if (token === undefined || token.trim().length === 0) {
      throw new Error(
        `The GitHub token for pjcode "${matchedPjcode}" is not configured: set consoleGithubTokens.${matchedPjcode} in the console config file`,
      );
    }
    const trimmedToken = token.trim();
    resolvedTokenByRepositoryKey.set(cacheKey, trimmedToken);
    return trimmedToken;
  };
};

export const createConsoleGithubTokenCandidatesResolver = (
  defaultToken: string,
  consoleProjectUrls: Record<string, string> | null,
  consoleGithubTokens: Record<string, string> | null,
): ((owner: string) => string[]) => {
  const tokensByOwner = new Map<string, Set<string>>();
  for (const [pjcode, projectUrl] of Object.entries(consoleProjectUrls ?? {})) {
    const owner = extractProjectOwner(projectUrl)?.toLowerCase();
    const token = consoleGithubTokens?.[pjcode]?.trim();
    if (owner === undefined || !token) continue;
    const tokens = tokensByOwner.get(owner) ?? new Set<string>();
    tokens.add(token);
    tokensByOwner.set(owner, tokens);
  }
  return (owner) => [
    ...(tokensByOwner.get(owner.toLowerCase()) ?? [defaultToken]),
  ];
};

export const runWithRateLimitFallback = async <T>(
  primary: () => Promise<T>,
  fallbacks: () => readonly (() => Promise<T>)[],
): Promise<T> => {
  try {
    return await primary();
  } catch (error) {
    if (!isGitHubRateLimitError(error)) throw error;
    const nowMs = Date.now();
    let firstResetError = error;
    let firstResetAt = githubRateLimitResetAt(error, nowMs);
    for (const fallback of fallbacks()) {
      try {
        return await fallback();
      } catch (fallbackError) {
        if (!isGitHubRateLimitError(fallbackError)) throw fallbackError;
        const resetAt = githubRateLimitResetAt(fallbackError, nowMs);
        if (
          resetAt !== null &&
          (firstResetAt === null ||
            Date.parse(resetAt) < Date.parse(firstResetAt))
        ) {
          firstResetError = fallbackError;
          firstResetAt = resetAt;
        }
      }
    }
    throw firstResetError;
  }
};

export const withConsoleGithubTokenFallback = <T extends object>(
  target: T,
  primaryToken: () => string,
  owner: string | null,
  resolveCandidates: (owner: string) => string[],
  build: (token: string) => T,
): T =>
  new Proxy(target, {
    get(repository, property, receiver) {
      const method: unknown = Reflect.get(repository, property, receiver);
      if (typeof method !== 'function' || owner === null) {
        return method;
      }
      return (...args: unknown[]): unknown => {
        const result: unknown = Reflect.apply(method, repository, args);
        if (isRateLimitWaitAllowed() || !(result instanceof Promise))
          return result;
        return runWithRateLimitFallback(
          () => result,
          () => {
            const candidates = resolveCandidates(owner);
            if (candidates.length < 2) return [];
            const initialToken = primaryToken();
            return candidates
              .filter((token) => token !== initialToken)
              .map((token) => async () => {
                const fallback = build(token);
                const fallbackMethod: unknown = Reflect.get(fallback, property);
                if (typeof fallbackMethod !== 'function')
                  throw new Error(
                    `Missing repository method: ${String(property)}`,
                  );
                const fallbackResult: unknown = Reflect.apply(
                  fallbackMethod,
                  fallback,
                  args,
                );
                return fallbackResult;
              });
          },
        );
      };
    },
  });

export const createConsoleProjectItemRepositoryResolver = <
  IssueRepositoryType extends object,
>(
  resolveGithubToken: ConsoleGithubTokenResolver,
  buildIssueRepositoryForToken: (githubToken: string) => IssueRepositoryType,
  resolveGithubTokenByProjectUrl: ConsoleGithubTokenByProjectUrlResolver,
  resolveTokenCandidates: (owner: string) => string[],
): ((projectUrl: string) => IssueRepositoryType) => {
  const resolvePrimaryItemRepository =
    createConsoleProjectRepositoryResolver<IssueRepositoryType>(
      resolveGithubToken,
      buildIssueRepositoryForToken,
      resolveGithubTokenByProjectUrl,
    );
  return (projectUrl: string): IssueRepositoryType =>
    withConsoleGithubTokenFallback(
      resolvePrimaryItemRepository(projectUrl),
      () => resolveGithubTokenByProjectUrl(projectUrl),
      extractProjectOwner(projectUrl),
      resolveTokenCandidates,
      buildIssueRepositoryForToken,
    );
};

export type ConsoleProjectItemTokenConfig = {
  consoleProjects?: Record<string, string> | null;
  consoleGithubTokens?: Record<string, string> | null;
  consoleProjectConfigDirectory?: string | null;
};

export const createConsoleProjectItemRepositoryResolverByConsoleConfig = <
  IssueRepositoryType extends object,
>(
  defaultToken: string,
  config: ConsoleProjectItemTokenConfig,
  buildIssueRepositoryForToken: (githubToken: string) => IssueRepositoryType,
): ((projectUrl: string) => IssueRepositoryType) => {
  const consoleProjects = config.consoleProjects ?? null;
  const consoleGithubTokens = config.consoleGithubTokens ?? null;
  const consoleProjectRepositories = projectRepositoryListsByPjcodeLoad(
    config.consoleProjectConfigDirectory ?? null,
    consoleProjects,
  );
  return createConsoleProjectItemRepositoryResolver(
    createConsoleGithubTokenResolver(
      defaultToken,
      consoleProjects,
      consoleGithubTokens,
      consoleProjectRepositories,
    ),
    buildIssueRepositoryForToken,
    createConsoleGithubTokenResolverByProjectUrl(
      defaultToken,
      consoleProjects,
      consoleGithubTokens,
    ),
    createConsoleGithubTokenCandidatesResolver(
      defaultToken,
      consoleProjects,
      consoleGithubTokens,
    ),
  );
};
