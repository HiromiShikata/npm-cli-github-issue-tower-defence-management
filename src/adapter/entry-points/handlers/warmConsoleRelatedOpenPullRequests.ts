import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { issueUrlsMentionedByPullRequestBody } from '../../../domain/services/pullRequestBodyIssueReferences';

type WarmIssue = Pick<Issue, 'url' | 'isPr' | 'isClosed' | 'body'> &
  Partial<Pick<Issue, 'commentCount' | 'lastCommentId'>>;

export type PreviousConsoleRelatedPullRequestRecord = {
  body: string;
  commentCount: number;
  lastCommentId: number | null;
  relatedOpenPullRequestUrls: string[];
};

export type RelatedPullRequestBuildState = {
  searchedAt: string;
  lastFullLookupAt: string;
  pendingIssueUrls: string[];
};

export type RelatedPullRequestWarmRepository = Pick<
  IssueRepository,
  'findRelatedOpenPRs' | 'findPullRequestsUpdatedSince'
>;

export type RelatedPullRequestWarmResult = {
  relatedOpenPullRequestUrlsByIssueUrl: Record<string, string[]>;
  updatedOpenPullRequestUrls: string[];
  lookupFailedIssueUrls: string[];
  lookedUpIssueCount: number;
  buildState: RelatedPullRequestBuildState;
};

export const RELATED_PULL_REQUEST_SEARCH_OVERLAP_MS = 5 * 60 * 1000;
export const RELATED_PULL_REQUEST_FULL_LOOKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

const ownerLoginOf = (githubUrl: string): string | null => {
  const match = /^https:\/\/github\.com\/([^/]+)\//.exec(githubUrl);
  return match === null ? null : match[1];
};

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const newRelatedPullRequestUrlsToWarm = (
  relatedOpenPullRequestUrlsByIssueUrl: Readonly<
    Record<string, readonly string[] | undefined>
  >,
  previousBuild: Readonly<
    Record<string, PreviousConsoleRelatedPullRequestRecord | undefined>
  >,
): string[] => {
  const previousRelatedPullRequestUrls = new Set(
    Object.values(previousBuild).flatMap(
      (record) => record?.relatedOpenPullRequestUrls ?? [],
    ),
  );
  const relatedPullRequestUrlsToWarm = new Set<string>();

  for (const relatedPullRequestUrls of Object.values(
    relatedOpenPullRequestUrlsByIssueUrl,
  )) {
    if (relatedPullRequestUrls === undefined) continue;
    for (const relatedPullRequestUrl of relatedPullRequestUrls) {
      if (!previousRelatedPullRequestUrls.has(relatedPullRequestUrl)) {
        relatedPullRequestUrlsToWarm.add(relatedPullRequestUrl);
      }
    }
  }

  return [...relatedPullRequestUrlsToWarm];
};

export type RelatedPullRequestInfoItem = {
  url: string;
  isPr: true;
  isClosed: false;
  unchangedFilesAndCommits?: { files: unknown; commits: unknown };
};

/**
 * Lists every related open pull request of the build for the pull request info warm.
 * A pull request known from the previous build and not updated since reuses its stored files and commits, so only its CI status is read again.
 */
export const relatedPullRequestItemsToWarm = ({
  relatedOpenPullRequestUrlsByIssueUrl,
  previousBuild,
  updatedOpenPullRequestUrls,
  previousPullRequestInfoByUrl,
}: {
  relatedOpenPullRequestUrlsByIssueUrl: Readonly<
    Record<string, readonly string[] | undefined>
  >;
  previousBuild: Readonly<
    Record<string, PreviousConsoleRelatedPullRequestRecord | undefined>
  >;
  updatedOpenPullRequestUrls: readonly string[];
  previousPullRequestInfoByUrl: Readonly<
    Record<string, { files: unknown; commits: unknown } | undefined>
  >;
}): RelatedPullRequestInfoItem[] => {
  const newUrls = new Set(
    newRelatedPullRequestUrlsToWarm(
      relatedOpenPullRequestUrlsByIssueUrl,
      previousBuild,
    ),
  );
  const updatedUrls = new Set(updatedOpenPullRequestUrls);
  const relatedUrls = new Set(
    Object.values(relatedOpenPullRequestUrlsByIssueUrl).flatMap(
      (urls) => urls ?? [],
    ),
  );
  return [...relatedUrls].map((url): RelatedPullRequestInfoItem => {
    const previousInfo = previousPullRequestInfoByUrl[url];
    const filesAndCommitsAreCurrent =
      !newUrls.has(url) &&
      !updatedUrls.has(url) &&
      previousInfo !== undefined &&
      previousInfo.files !== null &&
      previousInfo.files !== undefined &&
      previousInfo.commits !== null &&
      previousInfo.commits !== undefined;
    return {
      url,
      isPr: true,
      isClosed: false,
      ...(filesAndCommitsAreCurrent
        ? {
            unchangedFilesAndCommits: {
              files: previousInfo.files,
              commits: previousInfo.commits,
            },
          }
        : {}),
    };
  });
};

export const warmConsoleRelatedOpenPullRequests = async ({
  issues,
  repository,
  previousBuild,
  previousState,
  now,
  reportFailure = (message) => console.error(message),
}: {
  issues: readonly WarmIssue[];
  repository: RelatedPullRequestWarmRepository;
  previousBuild: Readonly<
    Record<string, PreviousConsoleRelatedPullRequestRecord | undefined>
  >;
  previousState: RelatedPullRequestBuildState | null;
  now: Date;
  reportFailure?: (message: string) => void;
}): Promise<RelatedPullRequestWarmResult> => {
  const openTasks = issues.filter((issue) => !issue.isPr && !issue.isClosed);
  const nowIso = now.toISOString();
  let lookupEverything =
    previousState === null ||
    now.getTime() - new Date(previousState.lastFullLookupAt).getTime() >=
      RELATED_PULL_REQUEST_FULL_LOOKUP_INTERVAL_MS;
  const updatedOpenPullRequestUrls: string[] = [];
  const issueUrlsToLookUp = new Set<string>();

  if (!lookupEverything && previousState !== null) {
    const ownerLogins = new Set<string>();
    for (const issue of issues) {
      const ownerLogin = ownerLoginOf(issue.url);
      if (ownerLogin !== null) ownerLogins.add(ownerLogin);
    }
    for (const record of Object.values(previousBuild)) {
      for (const url of record?.relatedOpenPullRequestUrls ?? []) {
        const ownerLogin = ownerLoginOf(url);
        if (ownerLogin !== null) ownerLogins.add(ownerLogin);
      }
    }
    try {
      const updatedPullRequests = await repository.findPullRequestsUpdatedSince(
        [...ownerLogins],
        new Date(
          new Date(previousState.searchedAt).getTime() -
            RELATED_PULL_REQUEST_SEARCH_OVERLAP_MS,
        ),
      );
      const updatedUrls = new Set(
        updatedPullRequests.map((pullRequest) => pullRequest.url),
      );
      for (const pullRequest of updatedPullRequests) {
        if (pullRequest.isOpen)
          updatedOpenPullRequestUrls.push(pullRequest.url);
        for (const issueUrl of issueUrlsMentionedByPullRequestBody(
          pullRequest.url,
          pullRequest.body,
        ))
          issueUrlsToLookUp.add(issueUrl);
      }
      for (const issue of openTasks) {
        const previous = previousBuild[issue.url];
        if (
          previous === undefined ||
          previous.body !== issue.body ||
          previous.commentCount !== (issue.commentCount ?? 0) ||
          previous.lastCommentId !== (issue.lastCommentId ?? null) ||
          previous.relatedOpenPullRequestUrls.some((url) =>
            updatedUrls.has(url),
          )
        )
          issueUrlsToLookUp.add(issue.url);
      }
      for (const pendingIssueUrl of previousState.pendingIssueUrls)
        issueUrlsToLookUp.add(pendingIssueUrl);
    } catch (error) {
      reportFailure(
        `The search for pull requests updated since the previous build failed; every open task is looked up again: ${errorMessageOf(error)}`,
      );
      lookupEverything = true;
    }
  }

  const relatedOpenPullRequestUrlsByIssueUrl: Record<string, string[]> = {};
  const lookupFailedIssueUrls: string[] = [];
  let lookedUpIssueCount = 0;
  for (const issue of openTasks) {
    const previous = previousBuild[issue.url];
    if (!lookupEverything && !issueUrlsToLookUp.has(issue.url)) {
      relatedOpenPullRequestUrlsByIssueUrl[issue.url] = [
        ...(previous?.relatedOpenPullRequestUrls ?? []),
      ];
      continue;
    }
    lookedUpIssueCount += 1;
    try {
      const relatedPullRequests = await repository.findRelatedOpenPRs(
        issue.url,
        { bypassCache: true },
      );
      relatedOpenPullRequestUrlsByIssueUrl[issue.url] = relatedPullRequests.map(
        (pullRequest) => pullRequest.url,
      );
    } catch (error) {
      relatedOpenPullRequestUrlsByIssueUrl[issue.url] = [
        ...(previous?.relatedOpenPullRequestUrls ?? []),
      ];
      lookupFailedIssueUrls.push(issue.url);
      reportFailure(
        `The related pull request lookup of ${issue.url} failed; its previous related pull requests are kept and it is looked up again at the next build: ${errorMessageOf(error)}`,
      );
    }
  }

  return {
    relatedOpenPullRequestUrlsByIssueUrl,
    updatedOpenPullRequestUrls,
    lookupFailedIssueUrls,
    lookedUpIssueCount,
    buildState: {
      searchedAt: nowIso,
      lastFullLookupAt: lookupEverything
        ? nowIso
        : (previousState?.lastFullLookupAt ?? nowIso),
      pendingIssueUrls: lookupFailedIssueUrls,
    },
  };
};
