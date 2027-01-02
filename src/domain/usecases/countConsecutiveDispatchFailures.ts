import {
  consoleSetStatusValueOf,
  stripConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';
import { isAgentReportBody } from './isAgentReportBody';
import { isOwnerAnswerComment } from './isOwnerAnswerComment';
import { SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE } from './autoStatusCheckComments';
import { NO_REPORT_REDISPATCH_COUNT_PREFIX } from './resolveDispatchRepetition';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';

export const API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD =
  'API_ERROR_TOKEN_FINGERPRINT: ';
const API_ERROR_TOKEN_FINGERPRINT_PATTERN =
  /^API_ERROR_TOKEN_FINGERPRINT: ([0-9a-f]{16})$/m;

const REJECTED_COMMENT_HEAD = 'Auto Status Check: REJECTED';
const AUTO_STATUS_CHECK_HEAD = 'Auto Status Check:';
const RATE_LIMIT_SESSION_END_HEAD =
  'Session ended due to API rate limit; returning to Awaiting Workspace';

const FAILED_PREPARATION_TRANSITION_PHRASES = [
  'Failed to pass the check automatically for',
  'Moved to Failed Preparation.',
  'Preparation moved to Failed Preparation after reaching the consecutive failure threshold.',
  'Auto Status Check: SILENT_REDISPATCH_ESCALATED',
  'Auto Status Check: REPORTING_LOOP_ESCALATED',
  'Auto Status Check: DISPATCH_LOOP_ESCALATED',
];
const WORKFLOW_ERROR_HEAD = 'Workflow error:';

export type DispatchFailureKind = 'noReport' | 'interrupted' | 'rejected';

type FailureCommentLike = {
  author: string;
  content: string;
  createdAt: Date;
};

export type ConsecutiveDispatchFailureParams = {
  comments: FailureCommentLike[];
  isTrustedAuthor: (author: string) => boolean;
  latestReopenedAt: Date | null;
};

const bodyOf = (content: string): string =>
  stripConsoleElapsedTimeLine(content);

export const failureMarkerKindOf = (
  content: string,
): DispatchFailureKind | null => {
  const body = bodyOf(content);
  if (body.startsWith(SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE)) {
    return 'interrupted';
  }
  if (body.startsWith(NO_REPORT_REDISPATCH_COUNT_PREFIX)) {
    return 'noReport';
  }
  if (body.startsWith(REJECTED_COMMENT_HEAD)) {
    return 'rejected';
  }
  return null;
};

export const isFailedPreparationTransitionComment = (
  content: string,
): boolean => {
  const body = bodyOf(content);
  return (
    body.startsWith(WORKFLOW_ERROR_HEAD) ||
    FAILED_PREPARATION_TRANSITION_PHRASES.some((phrase) =>
      body.includes(phrase),
    )
  );
};

export const apiErrorTokenLineOf = (fingerprint: string | null): string =>
  fingerprint === null
    ? ''
    : `\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`;

export const apiErrorTokenFingerprintOf = (content: string): string | null =>
  API_ERROR_TOKEN_FINGERPRINT_PATTERN.exec(bodyOf(content))?.[1] ?? null;

const isTrustedReport = (
  comment: FailureCommentLike,
  isTrustedAuthor: (author: string) => boolean,
): boolean =>
  isTrustedAuthor(comment.author) && isAgentReportBody(comment.content);

const reopenedBoundaryIndex = (
  comments: FailureCommentLike[],
  latestReopenedAt: Date | null,
): number =>
  latestReopenedAt === null
    ? -1
    : comments.reduce(
        (found, comment, index) =>
          comment.createdAt <= latestReopenedAt ? index : found,
        -1,
      );

const rejectionReasonsOf = (content: string): string[] =>
  bodyOf(content)
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice('- '.length).split(':')[0].trim());

const LATER_DISPATCH_REJECTION_REASONS = [
  'ORPHANED_PREPARATION',
  'NO_REPORT_FROM_AGENT_BOT',
];

const isReportContentRejectionComment = (content: string): boolean => {
  const reasons = rejectionReasonsOf(content);
  return (
    reasons.length === 0 ||
    reasons.some((reason) => !LATER_DISPATCH_REJECTION_REASONS.includes(reason))
  );
};

const acceptedReportBoundaryIndex = (
  comments: FailureCommentLike[],
  isTrustedAuthor: (author: string) => boolean,
): number => {
  const reportIndexes = comments
    .map((comment, index) =>
      isTrustedReport(comment, isTrustedAuthor) ? index : -1,
    )
    .filter((index) => index >= 0);
  let accepted = -1;
  reportIndexes.forEach((reportIndex, position) => {
    const nextReportIndex =
      position + 1 < reportIndexes.length
        ? reportIndexes[position + 1]
        : comments.length;
    const rejectedAfterReport = comments
      .slice(reportIndex + 1, nextReportIndex)
      .some(
        (comment) =>
          isTrustedAuthor(comment.author) &&
          failureMarkerKindOf(comment.content) === 'rejected' &&
          isReportContentRejectionComment(comment.content),
      );
    if (!rejectedAfterReport) {
      accepted = reportIndex;
    }
  });
  return accepted;
};

const cycleBoundaryIndex = (params: ConsecutiveDispatchFailureParams): number =>
  Math.max(
    reopenedBoundaryIndex(params.comments, params.latestReopenedAt),
    acceptedReportBoundaryIndex(params.comments, params.isTrustedAuthor),
    params.comments.reduce(
      (found, comment, index) =>
        isOwnerAnswerComment(comment, params.isTrustedAuthor) ? index : found,
      -1,
    ),
    params.comments.reduce(
      (found, comment, index) =>
        params.isTrustedAuthor(comment.author) &&
        isFailedPreparationTransitionComment(comment.content)
          ? index
          : found,
      -1,
    ),
    params.comments.reduce(
      (found, comment, index) =>
        params.isTrustedAuthor(comment.author) &&
        consoleSetStatusValueOf(comment.content) ===
          AWAITING_WORKSPACE_STATUS_NAME
          ? index
          : found,
      -1,
    ),
  );

export const failureCycleBoundaryAt = (
  params: Omit<ConsecutiveDispatchFailureParams, 'latestReopenedAt'> & {
    latestReopenedAt?: Date | null;
  },
): Date | null => {
  const boundaryIndex = cycleBoundaryIndex({
    ...params,
    latestReopenedAt: params.latestReopenedAt ?? null,
  });
  return boundaryIndex === -1 ? null : params.comments[boundaryIndex].createdAt;
};

type CountedFailure = {
  kind: DispatchFailureKind;
  mergedIntoPrevious: boolean;
};

const countedFailuresAfterBoundary = (
  params: ConsecutiveDispatchFailureParams,
): CountedFailure[] => {
  const failures: CountedFailure[] = [];
  let previousKind: DispatchFailureKind | null = null;
  let reportSincePrevious = false;
  for (const comment of params.comments.slice(cycleBoundaryIndex(params) + 1)) {
    if (!params.isTrustedAuthor(comment.author)) {
      continue;
    }
    if (isAgentReportBody(comment.content)) {
      reportSincePrevious = true;
      continue;
    }
    const kind = failureMarkerKindOf(comment.content);
    if (kind === null) {
      continue;
    }
    const mergedIntoPrevious =
      kind === 'rejected' &&
      !reportSincePrevious &&
      (previousKind === 'noReport' || previousKind === 'interrupted');
    failures.push({ kind, mergedIntoPrevious });
    previousKind = kind;
    reportSincePrevious = false;
  }
  return failures;
};

export const countConsecutiveDispatchFailures = (
  params: ConsecutiveDispatchFailureParams,
): number =>
  countedFailuresAfterBoundary(params).filter(
    (failure) => !failure.mergedIntoPrevious,
  ).length;

export const nextDispatchFailureOf = (
  params: ConsecutiveDispatchFailureParams,
  kind: DispatchFailureKind,
): { count: number; mergedIntoPrevious: boolean } => {
  const failures = countedFailuresAfterBoundary(params);
  const priorCount = failures.filter(
    (failure) => !failure.mergedIntoPrevious,
  ).length;
  const lastFailure = failures.at(-1) ?? null;
  const mergesIntoPrevious =
    kind === 'rejected' &&
    lastFailure !== null &&
    (lastFailure.kind === 'noReport' || lastFailure.kind === 'interrupted') &&
    !hasTrustedReportAfterLastFailureMarker(params);
  return mergesIntoPrevious
    ? { count: priorCount, mergedIntoPrevious: true }
    : { count: priorCount + 1, mergedIntoPrevious: false };
};

const hasTrustedReportAfterLastFailureMarker = (
  params: ConsecutiveDispatchFailureParams,
): boolean => {
  const afterBoundary = params.comments.slice(cycleBoundaryIndex(params) + 1);
  let lastMarkerPosition = -1;
  afterBoundary.forEach((comment, position) => {
    if (
      params.isTrustedAuthor(comment.author) &&
      failureMarkerKindOf(comment.content) !== null
    ) {
      lastMarkerPosition = position;
    }
  });
  return afterBoundary
    .slice(lastMarkerPosition + 1)
    .some((comment) => isTrustedReport(comment, params.isTrustedAuthor));
};

const isDispatchEndComment = (content: string): boolean => {
  const body = bodyOf(content);
  return (
    isAgentReportBody(content) ||
    body.startsWith(AUTO_STATUS_CHECK_HEAD) ||
    body.startsWith(RATE_LIMIT_SESSION_END_HEAD)
  );
};

export const lastDispatchEndApiErrorOf = (
  comments: FailureCommentLike[],
): { fingerprint: string; endedAtEpochSeconds: number } | null => {
  const lastDispatchEnd = [...comments]
    .reverse()
    .find(
      (comment) =>
        isDispatchEndComment(comment.content) ||
        apiErrorTokenFingerprintOf(comment.content) !== null,
    );
  if (lastDispatchEnd === undefined) return null;
  const fingerprint = apiErrorTokenFingerprintOf(lastDispatchEnd.content);
  return fingerprint === null
    ? null
    : {
        fingerprint,
        endedAtEpochSeconds: Math.floor(
          lastDispatchEnd.createdAt.getTime() / 1000,
        ),
      };
};

export const lastDispatchEndTokenFingerprintOf = (
  comments: FailureCommentLike[],
): string | null => lastDispatchEndApiErrorOf(comments)?.fingerprint ?? null;
