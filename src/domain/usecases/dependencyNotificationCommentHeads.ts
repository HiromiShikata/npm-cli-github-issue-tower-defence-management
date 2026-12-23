export const DEPENDED_ISSUE_URLS_COMMENT_HEAD =
  'Issue has dependent issue URLs:';
export const REACTIVATION_TRIGGER_COMMENT_HEAD =
  'Reactivation trigger fields have been set:';
export const ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD =
  'All depended issues are already closed, dependency field cleared:';
export const SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD =
  'Some depended issues are already closed, removed from dependency field:';
export const ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD =
  'All depended issues are in Icebox, dependency field cleared:';
export const SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD =
  'Some depended issues are in Icebox, removed from dependency field:';
export const DEPENDENCY_REMOVED_COMMENT_HEAD = 'Dependency removed:';
export const CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD =
  'Circular dependency removed:';
export const DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD =
  'Depended issue URL restored to dependency field:';
export const OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE =
  'Moved to Awaiting Owner because an owner decision is pending.';
export const INVALID_DEPENDED_ISSUE_URL_TRIGGER_COMMENT_LINE_HEAD =
  'Moved to Awaiting Owner because Depended Issue URL is not a GitHub issue URL:';
export const OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE =
  'Kept in Awaiting Workspace although an owner decision is pending, because a reactivation trigger is set.';
export const INVALID_DEPENDED_ISSUE_URL_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE_HEAD =
  'Kept in Awaiting Workspace although Depended Issue URL is not a GitHub issue URL:';

export const DEPENDENCY_NOTIFICATION_COMMENT_HEADS = [
  DEPENDED_ISSUE_URLS_COMMENT_HEAD,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
  ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD,
  SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD,
  ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD,
  SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD,
  DEPENDENCY_REMOVED_COMMENT_HEAD,
  CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD,
  DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD,
];

export const BULK_OWNER_OK_APPROVAL_COMMENT_HEAD =
  'オーナーの一括 ok による承認を記録しました:';

export const AGENT_COMMENT_WAKE_COMMENT_HEAD =
  'Woken to re-evaluate the Status because an agent commented after the last owner action:';
