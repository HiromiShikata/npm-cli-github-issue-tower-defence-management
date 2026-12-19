import { Issue } from '../entities/Issue';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { createErrorAggregate } from './isTransientApiError';
import { Project } from '../entities/Project';
import { ICEBOX_STATUS_NAME } from '../entities/WorkflowStatus';
import {
  ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD,
  ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD,
  CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD,
  DEPENDENCY_REMOVED_COMMENT_HEAD,
  SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD,
  SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import {
  commentCreateWithDedupRetry,
  realSleep,
  Sleep,
} from '../services/commentCreateWithDedupRetry';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

export class GitHubConfirmedNotFoundError extends Error {
  constructor(public readonly url: string) {
    super(`GitHub confirmed not found (404): ${url}`);
    this.name = 'GitHubConfirmedNotFoundError';
  }
}

export class ClearDependedIssueURLUseCase {
  constructor(
    readonly issueRepository: Pick<
      IssueRepository,
      | 'clearProjectField'
      | 'createComment'
      | 'updateProjectTextField'
      | 'getIssueOrPullRequestComments'
      | 'getIssueOrPullRequestState'
    > & { get?: IssueRepository['get'] },
    private readonly sleep: Sleep = realSleep,
  ) {}

  run = async (input: {
    project: Project;
    issues: Issue[];
    cacheUsed: boolean;
    allowedExternalRepoNameWithOwner?: string | null;
  }): Promise<void> => {
    const dependedIssueUrlSeparatedByComma =
      input.project.dependedIssueUrlSeparatedByComma;
    if (!dependedIssueUrlSeparatedByComma) {
      return;
    }
    const failedIssueDescriptions: string[] = [];
    const failures: unknown[] = [];
    for (const issue of input.issues) {
      if (issue.dependedIssueUrls.length <= 0 || issue.isClosed) {
        continue;
      }
      try {
        await this.removeResolvedDependedIssueUrlsFromIssue({
          project: input.project,
          issues: input.issues,
          allowedExternalRepoNameWithOwner:
            input.allowedExternalRepoNameWithOwner,
          dependedIssueUrlSeparatedByComma,
          issue,
          absentDependedIssueIsResolvable: !input.cacheUsed,
        });
      } catch (error) {
        if (error instanceof StaleProjectItemError) {
          console.warn(
            `Skipping stale project item while clearing depended issue URL: ${issue.url} (itemId=${error.itemId})`,
          );
          continue;
        }
        failures.push(error);
        failedIssueDescriptions.push(
          `${issue.url}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (failedIssueDescriptions.length > 0) {
      throw createErrorAggregate(
        failures,
        `Failed to clear depended issue URL for ${failedIssueDescriptions.length} issue(s): ${failedIssueDescriptions.join('; ')}`,
      );
    }
  };

  removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue =
    async (input: { project: Project; issues: Issue[] }): Promise<void> => {
      const dependedIssueUrlSeparatedByComma =
        input.project.dependedIssueUrlSeparatedByComma;
      if (!dependedIssueUrlSeparatedByComma) {
        return;
      }
      const closedIssueUrls = new Set(
        input.issues
          .filter((issue) => issue.isClosed)
          .map((issue) => issue.url),
      );
      const failedIssueDescriptions: string[] = [];
      const failures: unknown[] = [];
      for (const issue of input.issues) {
        if (
          issue.isClosed ||
          !issue.dependedIssueUrls.some((dependedIssueUrl) =>
            closedIssueUrls.has(dependedIssueUrl),
          )
        ) {
          continue;
        }
        try {
          await this.removeResolvedDependedIssueUrlsFromIssue({
            project: input.project,
            issues: input.issues,
            allowedExternalRepoNameWithOwner: null,
            dependedIssueUrlSeparatedByComma,
            issue,
            absentDependedIssueIsResolvable: false,
          });
        } catch (error) {
          if (error instanceof StaleProjectItemError) {
            console.warn(
              `Skipping stale project item while removing resolved depended issue URLs: ${issue.url} (itemId=${error.itemId})`,
            );
            continue;
          }
          failures.push(error);
          failedIssueDescriptions.push(
            `${issue.url}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (failedIssueDescriptions.length > 0) {
        throw createErrorAggregate(
          failures,
          `Failed to remove resolved depended issue URLs from ${failedIssueDescriptions.length} issue(s): ${failedIssueDescriptions.join('; ')}`,
        );
      }
    };

  private removeResolvedDependedIssueUrlsFromIssue = async (input: {
    project: Project;
    issues: Issue[];
    allowedExternalRepoNameWithOwner?: string | null;
    dependedIssueUrlSeparatedByComma: NonNullable<
      Project['dependedIssueUrlSeparatedByComma']
    >;
    issue: Issue;
    absentDependedIssueIsResolvable: boolean;
  }): Promise<void> => {
    const {
      dependedIssueUrlSeparatedByComma,
      absentDependedIssueIsResolvable,
    } = input;
    const liveIssue = this.issueRepository.get
      ? await this.issueRepository.get(input.issue.url, input.project)
      : null;
    const issue = liveIssue ?? input.issue;
    const circularDependedIssueUrls = absentDependedIssueIsResolvable
      ? this.findCircularDependedIssueUrls(issue, input.issues)
      : [];
    if (circularDependedIssueUrls.length > 0) {
      await this.applyDependedIssueUrlFieldMutation({
        operation: 'clear',
        project: input.project,
        fieldId: dependedIssueUrlSeparatedByComma.fieldId,
        issue,
      });
      await this.createCommentWithDedup(
        issue,
        `${CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD}\n${circularDependedIssueUrls.map((url) => `- ${url}`).join('\n')}`,
      );
      return;
    }
    const allowedExternalDependedIssueUrls = absentDependedIssueIsResolvable
      ? issue.dependedIssueUrls.filter(
          (url) =>
            this.isFromAllowedExternalRepo(
              url,
              input.allowedExternalRepoNameWithOwner,
            ) && !input.issues.some((depIssue) => depIssue.url === url),
        )
      : [];
    const absentFromProjectIssuesDependedIssueUrls =
      absentDependedIssueIsResolvable
        ? issue.dependedIssueUrls.filter(
            (dependedIssueUrl) =>
              !input.issues.some(
                (depIssue) => depIssue.url === dependedIssueUrl,
              ) &&
              !this.isFromAllowedExternalRepo(
                dependedIssueUrl,
                input.allowedExternalRepoNameWithOwner,
              ),
          )
        : [];
    const liveConfirmedOpenSameRepoDependedIssueUrls =
      absentDependedIssueIsResolvable
        ? await this.findLiveConfirmedOpenSameRepoDependedIssueUrls(
            issue,
            absentFromProjectIssuesDependedIssueUrls,
          )
        : [];
    const rawNotFoundDependedIssueUrls =
      absentFromProjectIssuesDependedIssueUrls.filter(
        (dependedIssueUrl) =>
          !liveConfirmedOpenSameRepoDependedIssueUrls.includes(
            dependedIssueUrl,
          ),
      );
    const notFoundDependedIssueUrls = rawNotFoundDependedIssueUrls;
    const iceboxDependedIssueUrls = issue.dependedIssueUrls.filter(
      (dependedIssueUrl) =>
        input.issues.some(
          (depIssue) =>
            depIssue.url === dependedIssueUrl &&
            !depIssue.isClosed &&
            depIssue.status === ICEBOX_STATUS_NAME,
        ),
    );
    const openDependedIssueUrls = issue.dependedIssueUrls.filter(
      (dependedIssueUrl) =>
        input.issues.some(
          (depIssue) =>
            depIssue.url === dependedIssueUrl &&
            !depIssue.isClosed &&
            depIssue.status !== ICEBOX_STATUS_NAME,
        ),
    );
    const closedDependedIssueUrls = issue.dependedIssueUrls.filter(
      (dependedIssueUrl) =>
        input.issues.some(
          (depIssue) => depIssue.url === dependedIssueUrl && depIssue.isClosed,
        ),
    );
    if (
      notFoundDependedIssueUrls.length === 0 &&
      closedDependedIssueUrls.length === 0 &&
      iceboxDependedIssueUrls.length === 0
    ) {
      return;
    }
    const remainingDependedIssueUrls = absentDependedIssueIsResolvable
      ? [
          ...openDependedIssueUrls,
          ...allowedExternalDependedIssueUrls,
          ...liveConfirmedOpenSameRepoDependedIssueUrls,
        ]
      : issue.dependedIssueUrls.filter(
          (dependedIssueUrl) =>
            !closedDependedIssueUrls.includes(dependedIssueUrl) &&
            !iceboxDependedIssueUrls.includes(dependedIssueUrl),
        );
    if (remainingDependedIssueUrls.length === 0) {
      await this.applyDependedIssueUrlFieldMutation({
        operation: 'clear',
        project: input.project,
        fieldId: dependedIssueUrlSeparatedByComma.fieldId,
        issue,
      });
    } else {
      await this.applyDependedIssueUrlFieldMutation({
        operation: 'update',
        project: input.project,
        fieldId: dependedIssueUrlSeparatedByComma.fieldId,
        issue,
        remainingDependedIssueUrlsCommaSeparated:
          remainingDependedIssueUrls.join(','),
      });
    }
    if (closedDependedIssueUrls.length > 0) {
      const allCleared =
        remainingDependedIssueUrls.length === 0 &&
        notFoundDependedIssueUrls.length === 0 &&
        iceboxDependedIssueUrls.length === 0;
      await this.createCommentWithDedup(
        issue,
        `${allCleared ? ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD : SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD}\n${closedDependedIssueUrls.map((url) => `- ${url}`).join('\n')}`,
      );
    }
    if (notFoundDependedIssueUrls.length > 0) {
      await this.createCommentWithDedup(
        issue,
        `${DEPENDENCY_REMOVED_COMMENT_HEAD}\n${notFoundDependedIssueUrls.map((url) => `- ${url}`).join('\n')}`,
      );
    }
    if (iceboxDependedIssueUrls.length > 0) {
      const iceboxAllCleared =
        remainingDependedIssueUrls.length === 0 &&
        closedDependedIssueUrls.length === 0 &&
        notFoundDependedIssueUrls.length === 0;
      await this.createCommentWithDedup(
        issue,
        `${iceboxAllCleared ? ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD : SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD}\n${iceboxDependedIssueUrls.map((url) => `- ${url}`).join('\n')}`,
      );
    }
  };

  private applyDependedIssueUrlFieldMutation = async (
    input:
      | {
          operation: 'clear';
          project: Project;
          fieldId: string;
          issue: Issue;
        }
      | {
          operation: 'update';
          project: Project;
          fieldId: string;
          issue: Issue;
          remainingDependedIssueUrlsCommaSeparated: string;
        },
  ): Promise<void> => {
    console.log(
      `Depended issue URL field mutation: operation=${input.operation} issueUrl=${input.issue.url}`,
    );
    if (input.operation === 'clear') {
      await this.issueRepository.clearProjectField(
        input.project,
        input.fieldId,
        input.issue,
      );
      return;
    }
    await this.issueRepository.updateProjectTextField(
      input.project,
      input.fieldId,
      input.issue,
      input.remainingDependedIssueUrlsCommaSeparated,
    );
  };

  private isSameRepoDependedIssueUrl = (
    issue: Issue,
    dependedIssueUrl: string,
  ): boolean =>
    dependedIssueUrl.startsWith(
      `https://github.com/${issue.org}/${issue.repo}/`,
    );

  private findLiveConfirmedOpenSameRepoDependedIssueUrls = async (
    issue: Issue,
    absentFromProjectIssuesDependedIssueUrls: string[],
  ): Promise<string[]> => {
    const sameRepoDependedIssueUrls =
      absentFromProjectIssuesDependedIssueUrls.filter((dependedIssueUrl) =>
        this.isSameRepoDependedIssueUrl(issue, dependedIssueUrl),
      );
    if (sameRepoDependedIssueUrls.length === 0) {
      return [];
    }
    const liveConfirmedOpenFlags = await Promise.all(
      sameRepoDependedIssueUrls.map(async (dependedIssueUrl) => {
        try {
          const liveState =
            await this.issueRepository.getIssueOrPullRequestState(
              dependedIssueUrl,
            );
          return liveState.state.toLowerCase() === 'open';
        } catch (error) {
          if (error instanceof GitHubConfirmedNotFoundError) {
            return false;
          }
          console.warn(
            `Failed to live-check depended issue state for ${dependedIssueUrl}, preserving as live-confirmed-open because the live check failed with a non-404 error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return true;
        }
      }),
    );
    return sameRepoDependedIssueUrls.filter(
      (_dependedIssueUrl, index) => liveConfirmedOpenFlags[index],
    );
  };

  private createCommentWithDedup = async (
    issue: Issue,
    commentBody: string,
  ): Promise<void> => {
    await commentCreateWithDedupRetry(
      commentBody,
      async () => {
        const existing =
          await this.issueRepository.getIssueOrPullRequestComments(issue.url);
        return existing.map((c) => ({
          text: c.body,
          createdAt: c.createdAt,
        }));
      },
      async () => {
        await this.issueRepository.createComment(issue, commentBody);
      },
      () => new Date(),
      this.sleep,
    );
  };

  private isFromAllowedExternalRepo = (
    url: string,
    allowedExternalRepoNameWithOwner: string | null | undefined,
  ): boolean => {
    if (!allowedExternalRepoNameWithOwner) return false;
    return url.startsWith(
      `https://github.com/${allowedExternalRepoNameWithOwner}/`,
    );
  };

  private findCircularDependedIssueUrls = (
    issue: Issue,
    issues: Issue[],
  ): string[] =>
    issue.dependedIssueUrls.filter((dependedIssueUrl) => {
      const reachableIssueUrls = new Set<string>();
      const stack = [dependedIssueUrl];
      while (stack.length > 0) {
        const url = stack.pop();
        if (!url) {
          throw new Error('url is undefined');
        }
        if (reachableIssueUrls.has(url)) {
          continue;
        }
        reachableIssueUrls.add(url);
        const dependedIssue = issues.find((candidate) => candidate.url === url);
        if (!dependedIssue) {
          continue;
        }
        stack.push(...dependedIssue.dependedIssueUrls);
      }
      return reachableIssueUrls.has(issue.url);
    });
}
