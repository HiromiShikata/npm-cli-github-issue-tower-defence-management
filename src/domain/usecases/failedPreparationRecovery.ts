import type { Comment } from '../entities/Comment';
import { SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE } from './autoStatusCheckComments';

export const FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX =
  'Auto Status Check: RETURNED_FROM_FAILED_PREPARATION_AFTER_RECOVERY';

export const MAX_FAILED_PREPARATION_RECOVERY_RETURNS = 3;

export type FailedPreparationTransitionKind =
  | 'orphanedPreparation'
  | 'sessionInterrupted'
  | 'apiErrorStreak';

const ORPHANED_PREPARATION_TRANSITION_PREFIX =
  'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n\nFailed to pass the check automatically for ';

const SESSION_INTERRUPTED_TRANSITION_PATTERN =
  /Session ended before completing its turn for \d+ consecutive dispatches\. Moved to Failed Preparation\./;

const API_ERROR_STREAK_TRANSITION_PATTERN =
  /Preparation moved to Failed Preparation after reaching the consecutive failure threshold\.\nSession stop reason: Task failed \d+ consecutive times with terminal_reason=api_error; moving to Failed Preparation status\./;

const FAILED_PREPARATION_TEXT = 'Failed Preparation';

export const classifyFailedPreparationTransition = (
  content: string,
): FailedPreparationTransitionKind | null => {
  if (content.startsWith(ORPHANED_PREPARATION_TRANSITION_PREFIX)) {
    return 'orphanedPreparation';
  }
  if (
    content.startsWith(SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE) &&
    SESSION_INTERRUPTED_TRANSITION_PATTERN.test(content)
  ) {
    return 'sessionInterrupted';
  }
  if (API_ERROR_STREAK_TRANSITION_PATTERN.test(content)) {
    return 'apiErrorStreak';
  }
  return null;
};

export const isFailedPreparationRecoveryComment = (content: string): boolean =>
  content.startsWith(FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX);

export type FailedPreparationTransition = {
  kind: FailedPreparationTransitionKind;
  transitionAt: Date;
};

export const findFailedPreparationTransition = (
  comments: Comment[],
  isTrustedAuthor: (author: string) => boolean,
  failedPreparationEnteredAt: Date | null,
): FailedPreparationTransition | null => {
  const transitionIndex = comments.reduce(
    (found, comment, index) =>
      !isFailedPreparationRecoveryComment(comment.content) &&
      (comment.content.includes(FAILED_PREPARATION_TEXT) ||
        classifyFailedPreparationTransition(comment.content) !== null)
        ? index
        : found,
    -1,
  );
  if (transitionIndex === -1) {
    return null;
  }
  const transitionComment = comments[transitionIndex];
  const kind = classifyFailedPreparationTransition(transitionComment.content);
  if (kind === null || !isTrustedAuthor(transitionComment.author)) {
    return null;
  }
  const commentsAfterTransitionAreRecoveryOnly = comments
    .slice(transitionIndex + 1)
    .every(
      (comment) =>
        isFailedPreparationRecoveryComment(comment.content) &&
        isTrustedAuthor(comment.author),
    );
  if (!commentsAfterTransitionAreRecoveryOnly) {
    return null;
  }
  if (
    failedPreparationEnteredAt === null ||
    failedPreparationEnteredAt.getTime() > transitionComment.createdAt.getTime()
  ) {
    return null;
  }
  return { kind, transitionAt: transitionComment.createdAt };
};

export const countFailedPreparationRecoveryReturns = (
  comments: Comment[],
  isTrustedAuthor: (author: string) => boolean,
  isAgentReport: (content: string) => boolean,
): number =>
  comments.reduce((count, comment) => {
    const isTrusted = isTrustedAuthor(comment.author);
    if (isTrusted && isFailedPreparationRecoveryComment(comment.content)) {
      return count + 1;
    }
    if (!isTrusted || isAgentReport(comment.content)) {
      return 0;
    }
    return count;
  }, 0);
