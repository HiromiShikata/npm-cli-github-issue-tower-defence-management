export const CONSOLE_RATE_LIMIT_WRITE_METHODS: readonly string[] = [
  'createNewIssue',
  'updateIssueTitle',
  'updateIssueBody',
  'updateStatus',
  'createComment',
  'updateLabels',
  'removeLabel',
  'createPullRequestReviewComment',
  'closeIssueByUrl',
  'reopenIssueByUrl',
  'createCommentByUrl',
  'updateAssigneeList',
  'updateComment',
  'updateIssueCommentBody',
  'addIssueToProject',
  'removeIssueFromProject',
  'approvePullRequest',
  'mergePullRequest',
  'requestChangesWithInlineComment',
  'closePullRequest',
  'updateBranch',
  'deleteAllCommentsByUrl',
  'updateStoryOptionColor',
  'updateIssue',
] as const;

export const CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS: readonly string[] = [
  'updateStory',
  'updateNextActionDate',
  'updateNextActionHour',
  'setIssueAgentField',
  'setDependedIssueUrl',
  'replaceDependedIssueUrlField',
  'clearProjectField',
  'updateStoryList',
  'updateMaxPreparingIssuesCount',
] as const;

export const CONSOLE_NEVER_QUEUED_WRITE_METHODS: readonly string[] =
  [] as const;
