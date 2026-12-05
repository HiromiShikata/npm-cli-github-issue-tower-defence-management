import {
  IssueRepository,
  RelatedPullRequest,
} from './adapter-interfaces/IssueRepository';

export type PrRejectedReasonType =
  | 'PULL_REQUEST_NOT_FOUND'
  | 'MULTIPLE_PULL_REQUESTS_FOUND'
  | 'PULL_REQUEST_IS_DRAFT'
  | 'PULL_REQUEST_CONFLICTED'
  | 'ANY_CI_JOB_FAILED_OR_IN_PROGRESS'
  | 'REQUIRED_CI_JOB_NEVER_STARTED'
  | 'ANY_REVIEW_COMMENT_NOT_RESOLVED'
  | 'REVIEW_DECISION_CHANGES_REQUESTED'
  | 'CHANGE_TARGET_MUST_PATH_NOT_CHANGED';

export type PrRejectionResult = {
  rejections: { type: PrRejectedReasonType; detail: string }[];
  approvedPrUrl: string | null;
};

export type EvaluateOptions = {
  // When provided, the related open pull requests for a non-PR issue are
  // resolved from these prebuilt URLs via getOpenPullRequest instead of
  // discovering them with a per-issue findRelatedOpenPRs timeline query.
  // Callers that already hold the bulk project items (e.g. the per-cycle
  // review-readiness sweep) derive these URLs in memory from PR items'
  // closingIssueReferenceUrls, eliminating the per-issue timeline fan-out.
  // When null or undefined, behaviour is unchanged: findRelatedOpenPRs runs.
  relatedOpenPrUrls?: string[] | null;
  // Pull request states the caller already resolved in one batched query for
  // the whole cycle. A URL present as a key is taken from here and costs no
  // further request; a URL absent from the map falls back to the per-URL
  // getOpenPullRequest call, which keeps the transient-failure handling that
  // distinguishes an unknown state from an absent pull request.
  resolvedOpenPrByUrl?: ReadonlyMap<string, RelatedPullRequest | null> | null;
  // The agent names treated as developer agents for PR/CI/conflict checks.
  // When null or empty, no issue is treated as a developer agent issue.
  developerAgentNames?: string[] | null;
  detectConflictEvenIfEvaluationSkipped?: boolean;
  // When true, a missing `change-target-must:` path also submits a "request
  // changes" review on the pull request. Only the notification flow that is
  // documented to post sets this; every other caller evaluates read-only.
  requestChangesOnMissingMustPath?: boolean;
};

export class IssueRejectionEvaluator {
  constructor(
    private readonly issueRepository: Pick<
      IssueRepository,
      | 'findRelatedOpenPRs'
      | 'getOpenPullRequest'
      | 'getPullRequestChangedFilePaths'
      | 'requestChangesWithInlineComment'
    >,
  ) {}

  evaluate = async (
    issue: {
      url: string;
      labels: string[];
      isPr: boolean;
      body?: string | null;
      agent?: string | null;
    },
    labelsNotRequiringPullRequest: string[] = [],
    options: EvaluateOptions = {},
  ): Promise<PrRejectionResult> => {
    const rejections: { type: PrRejectedReasonType; detail: string }[] = [];
    let approvedPrUrl: string | null = null;

    if (
      this.requiresPullRequestEvaluation(
        issue,
        labelsNotRequiringPullRequest,
        options.developerAgentNames,
      )
    ) {
      let prsToCheck: RelatedPullRequest[];
      let anyPrResolutionFailed = false;
      if (issue.isPr) {
        const resolved = await this.resolveOpenPrsForPrItem(
          issue.url,
          options.resolvedOpenPrByUrl ?? null,
        );
        if (resolved === null) {
          // getOpenPullRequest failed transiently: the PR's state is unknown
          // for this cycle, so skip it without emitting any rejection.
          return { rejections, approvedPrUrl };
        }
        prsToCheck = resolved;
      } else if (options.relatedOpenPrUrls != null) {
        const resolved = await this.resolveOpenPrsFromUrls(
          options.relatedOpenPrUrls,
          options.resolvedOpenPrByUrl ?? null,
        );
        prsToCheck = resolved.prs;
        anyPrResolutionFailed = resolved.anyResolutionFailed;
      } else {
        prsToCheck = await this.issueRepository.findRelatedOpenPRs(issue.url);
      }

      if (prsToCheck.length <= 0) {
        if (!anyPrResolutionFailed) {
          rejections.push({
            type: 'PULL_REQUEST_NOT_FOUND',
            detail: 'PULL_REQUEST_NOT_FOUND',
          });
        }
        // When a resolution failed and no PR resolved, the related PR state is
        // unknown for this cycle; emit no rejection so a transient GraphQL
        // error cannot cause a false PULL_REQUEST_NOT_FOUND revert.
      } else if (prsToCheck.length > 1) {
        rejections.push({
          type: 'MULTIPLE_PULL_REQUESTS_FOUND',
          detail: `MULTIPLE_PULL_REQUESTS_FOUND: ${prsToCheck.map((pr) => pr.url).join(', ')}`,
        });
      } else {
        const pr = prsToCheck[0];
        if (pr.isDraft) {
          rejections.push({
            type: 'PULL_REQUEST_IS_DRAFT',
            detail: `PULL_REQUEST_IS_DRAFT: ${pr.url}`,
          });
        }
        if (pr.isConflicted) {
          rejections.push({
            type: 'PULL_REQUEST_CONFLICTED',
            detail: `PULL_REQUEST_CONFLICTED: ${pr.url}`,
          });
        }
        if (!pr.isPassedAllCiJob) {
          const missingChecks = pr.missingRequiredCheckNames;
          const missingSuffix =
            missingChecks.length > 0
              ? ` (missing: ${missingChecks.join(', ')})`
              : '';
          if (pr.isCiStateSuccess && missingChecks.length > 0) {
            rejections.push({
              type: 'REQUIRED_CI_JOB_NEVER_STARTED',
              detail: `REQUIRED_CI_JOB_NEVER_STARTED: ${pr.url}${missingSuffix}`,
            });
          } else {
            rejections.push({
              type: 'ANY_CI_JOB_FAILED_OR_IN_PROGRESS',
              detail: `ANY_CI_JOB_FAILED_OR_IN_PROGRESS: ${pr.url}${missingSuffix}`,
            });
          }
        }
        if (!pr.isResolvedAllReviewComments) {
          rejections.push({
            type: 'ANY_REVIEW_COMMENT_NOT_RESOLVED',
            detail: `ANY_REVIEW_COMMENT_NOT_RESOLVED: ${pr.url}`,
          });
        }
        if (pr.reviewDecision === 'CHANGES_REQUESTED') {
          rejections.push({
            type: 'REVIEW_DECISION_CHANGES_REQUESTED',
            detail: `REVIEW_DECISION_CHANGES_REQUESTED: ${pr.url}`,
          });
        }

        const mustPaths = this.extractChangeTargetMustPaths(issue.labels);
        if (mustPaths.length > 0) {
          const changedFilePaths =
            await this.issueRepository.getPullRequestChangedFilePaths(pr.url);
          for (const mustPath of mustPaths) {
            const hasChange = changedFilePaths.some((filePath) =>
              this.isFilePathUnderPath(filePath, mustPath),
            );
            if (!hasChange) {
              rejections.push({
                type: 'CHANGE_TARGET_MUST_PATH_NOT_CHANGED',
                detail: `CHANGE_TARGET_MUST_PATH_NOT_CHANGED: ${mustPath}`,
              });
              if (options.requestChangesOnMissingMustPath === true) {
                const firstChangedFile =
                  changedFilePaths.length > 0 ? changedFilePaths[0] : null;
                const commentBody = `The directory \`${mustPath}\` must contain at least one changed file in this pull request.`;
                await this.issueRepository.requestChangesWithInlineComment(
                  pr.url,
                  firstChangedFile,
                  commentBody,
                );
              }
            }
          }
        }

        if (
          !pr.isDraft &&
          !pr.isConflicted &&
          pr.isPassedAllCiJob &&
          pr.isResolvedAllReviewComments &&
          pr.reviewDecision !== 'CHANGES_REQUESTED' &&
          rejections.filter(
            (r) => r.type === 'CHANGE_TARGET_MUST_PATH_NOT_CHANGED',
          ).length === 0
        ) {
          approvedPrUrl = pr.url;
        }
      }
    } else if (options.detectConflictEvenIfEvaluationSkipped) {
      let prsToCheck: RelatedPullRequest[];
      if (issue.isPr) {
        const resolved = await this.resolveOpenPrsForPrItem(
          issue.url,
          options.resolvedOpenPrByUrl ?? null,
        );
        if (resolved === null) {
          return { rejections, approvedPrUrl };
        }
        prsToCheck = resolved;
      } else if (options.relatedOpenPrUrls != null) {
        const resolved = await this.resolveOpenPrsFromUrls(
          options.relatedOpenPrUrls,
          options.resolvedOpenPrByUrl ?? null,
        );
        prsToCheck = resolved.prs;
      } else {
        prsToCheck = await this.issueRepository.findRelatedOpenPRs(issue.url);
      }
      for (const pr of prsToCheck) {
        if (pr.isConflicted) {
          rejections.push({
            type: 'PULL_REQUEST_CONFLICTED',
            detail: `PULL_REQUEST_CONFLICTED: ${pr.url}`,
          });
          break;
        }
      }
    }

    return { rejections, approvedPrUrl };
  };

  // Whether this item's pull requests are looked at at all. A caller that
  // resolves pull request state in one batch for a whole cycle asks this first,
  // so the batch covers exactly the items evaluate would have resolved.
  requiresPullRequestEvaluation = (
    issue: { labels: string[]; body?: string | null; agent?: string | null },
    labelsNotRequiringPullRequest: string[] = [],
    developerAgentNames?: string[] | null,
  ): boolean => {
    const categoryLabels = issue.labels.filter((label) =>
      label.startsWith('category:'),
    );
    const effectiveDeveloperAgentNames = developerAgentNames ?? [];
    const isDeveloperAgent =
      issue.agent != null && effectiveDeveloperAgentNames.includes(issue.agent);
    const hasLabelNotRequiringPullRequest = issue.labels.some(
      (label) =>
        labelsNotRequiringPullRequest.includes(label) &&
        !effectiveDeveloperAgentNames.includes(label),
    );
    return (
      isDeveloperAgent &&
      !hasLabelNotRequiringPullRequest &&
      (categoryLabels.length <= 0 || categoryLabels.includes('category:e2e'))
    );
  };

  // Returns null when getOpenPullRequest throws (e.g. a transient GitHub
  // GraphQL server error): the PR's state is unknown for this cycle and the
  // caller skips it instead of letting the error abort the schedule cycle.
  private resolveOpenPrsForPrItem = async (
    prUrl: string,
    resolvedOpenPrByUrl: ReadonlyMap<string, RelatedPullRequest | null> | null,
  ): Promise<RelatedPullRequest[] | null> => {
    if (resolvedOpenPrByUrl?.has(prUrl)) {
      const alreadyResolved = resolvedOpenPrByUrl.get(prUrl) ?? null;
      return alreadyResolved === null ? [] : [alreadyResolved];
    }
    let pr: RelatedPullRequest | null;
    try {
      pr = await this.issueRepository.getOpenPullRequest(prUrl);
    } catch (error) {
      console.warn(
        `IssueRejectionEvaluator: getOpenPullRequest failed, skipping PR for this cycle. prUrl: ${prUrl} error: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    if (pr === null) {
      return [];
    }
    return [pr];
  };

  // Resolves the status of each prebuilt related PR URL via getOpenPullRequest,
  // dropping any URL whose PR is not open (getOpenPullRequest returns null).
  // This mirrors findRelatedOpenPRs, which also returns only OPEN pull requests,
  // so the resulting set is equivalent while avoiding the per-issue timeline
  // query. Duplicate URLs are de-duplicated to mirror findRelatedOpenPRs, which
  // collapses duplicates via its internal Map keyed by PR URL.
  //
  // When getOpenPullRequest throws for a URL (e.g. a transient GitHub GraphQL
  // server error), that PR is logged and skipped for this cycle while the
  // remaining URLs are still resolved; anyResolutionFailed reports whether at
  // least one URL failed so the caller can avoid treating an unknown state as
  // PULL_REQUEST_NOT_FOUND.
  private resolveOpenPrsFromUrls = async (
    prUrls: string[],
    resolvedOpenPrByUrl: ReadonlyMap<string, RelatedPullRequest | null> | null,
  ): Promise<{ prs: RelatedPullRequest[]; anyResolutionFailed: boolean }> => {
    const uniquePrUrls = Array.from(new Set(prUrls));
    const resolvedPrs: RelatedPullRequest[] = [];
    let anyResolutionFailed = false;
    for (const prUrl of uniquePrUrls) {
      if (resolvedOpenPrByUrl?.has(prUrl)) {
        const alreadyResolved = resolvedOpenPrByUrl.get(prUrl) ?? null;
        if (alreadyResolved !== null) {
          resolvedPrs.push(alreadyResolved);
        }
        continue;
      }
      let pr: RelatedPullRequest | null;
      try {
        pr = await this.issueRepository.getOpenPullRequest(prUrl);
      } catch (error) {
        console.warn(
          `IssueRejectionEvaluator: getOpenPullRequest failed, skipping PR for this cycle. prUrl: ${prUrl} error: ${error instanceof Error ? error.message : String(error)}`,
        );
        anyResolutionFailed = true;
        continue;
      }
      if (pr !== null) {
        resolvedPrs.push(pr);
      }
    }
    return { prs: resolvedPrs, anyResolutionFailed };
  };

  private extractChangeTargetMustPaths = (labels: string[]): string[] => {
    const prefix = 'change-target-must:';
    const paths: string[] = [];
    for (const label of labels) {
      if (!label.startsWith(prefix)) continue;
      const raw = label.slice(prefix.length).trim();
      if (raw.length === 0) continue;
      const normalized = raw.replace(/^\/+/, '').replace(/\/+$/, '');
      if (normalized.length === 0) continue;
      paths.push(normalized);
    }
    return paths;
  };

  private isFilePathUnderPath = (
    filePath: string,
    targetPath: string,
  ): boolean =>
    filePath === targetPath || filePath.startsWith(`${targetPath}/`);
}
