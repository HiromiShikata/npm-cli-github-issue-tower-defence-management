export const consoleOperationKinds: readonly [
  'Status',
  'Story',
  'DeleteStory',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
  'Close',
  'Review',
  'Triage',
  'Comment',
  'DeleteAllComments',
  'IssueRename',
  'IssueBodyUpdate',
  'IssueCommentBodyUpdate',
  'ReviewComment',
  'AttachmentUpload',
  'StoryAdd',
  'StoryRename',
  'StoryColor',
  'StoryDescription',
  'StoryReorder',
  'StorySortByColor',
  'CreateIssue',
  'CreateWorkflowIssue',
  'CreateTaskStatus',
  'Timer',
  'TimerSettings',
  'ProjectMaximumPreparingIssues',
  'ClientDiagnosticsBatch',
] = [
  'Status',
  'Story',
  'DeleteStory',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
  'Close',
  'Review',
  'Triage',
  'Comment',
  'DeleteAllComments',
  'IssueRename',
  'IssueBodyUpdate',
  'IssueCommentBodyUpdate',
  'ReviewComment',
  'AttachmentUpload',
  'StoryAdd',
  'StoryRename',
  'StoryColor',
  'StoryDescription',
  'StoryReorder',
  'StorySortByColor',
  'CreateIssue',
  'CreateWorkflowIssue',
  'CreateTaskStatus',
  'Timer',
  'TimerSettings',
  'ProjectMaximumPreparingIssues',
  'ClientDiagnosticsBatch',
];

export type ConsoleOperationKind = (typeof consoleOperationKinds)[number];
export type ConsoleOperationKindName = (typeof consoleOperationKinds)[number];

export type DisplayedHeadSha = string & {
  readonly __displayedHeadSha: 'DisplayedHeadSha';
};

export const consoleOperationKindTargetsProject = (
  kind: ConsoleOperationKindName,
): boolean => {
  switch (kind) {
    case 'DeleteStory':
    case 'StoryAdd':
    case 'StoryRename':
    case 'StoryColor':
    case 'StoryDescription':
    case 'StoryReorder':
    case 'StorySortByColor':
    case 'CreateIssue':
    case 'CreateWorkflowIssue':
    case 'CreateTaskStatus':
    case 'Timer':
    case 'TimerSettings':
    case 'ProjectMaximumPreparingIssues':
      return true;
    default:
      return false;
  }
};

type CanonicalConsoleOperationValue =
  | { kind: 'Status'; statusName: string; commentBody: string | null }
  | { kind: 'Story'; storyOptionId: string | null }
  | { kind: 'DeleteStory'; storyOptionId: string }
  | { kind: 'Agent'; agentOptionId: string }
  | { kind: 'NextActionDate'; nextActionDate: string | null }
  | { kind: 'NextActionHour'; nextActionHour: number | null }
  | {
      kind: 'DependedIssue';
      dependedIssueUrls: string[];
      replaceExisting?: boolean;
    }
  | { kind: 'InTmuxByHuman' }
  | {
      kind: 'Close';
      isClosed: true;
      closeReason?: 'completed' | 'notPlanned';
    }
  | { kind: 'Close'; isClosed: false; closeReason?: never }
  | {
      kind: 'Review';
      reviewAction: 'approveAndMerge' | 'requestChanges' | 'totallyWrong';
      commentBody: string | null;
      displayedHeadSha?: DisplayedHeadSha;
    }
  | {
      kind: 'Triage';
      triageAction:
        | 'unnecessary'
        | 'snooze1Hour'
        | 'snooze3Hours'
        | 'snooze6Hours'
        | 'snooze1Day'
        | 'snooze2Days'
        | 'snooze3Days'
        | 'snooze5Days'
        | 'snooze1Week'
        | 'snooze1Month';
      commentBody: string | null;
      issueCommentBody?: string | null;
    }
  | {
      kind: 'ClientDiagnosticsBatch';
      events: ConsoleClientDiagnosticsEvent[];
    }
  | { kind: 'Comment'; commentBody: string }
  | { kind: 'DeleteAllComments' }
  | { kind: 'IssueRename'; newTitle: string }
  | { kind: 'IssueBodyUpdate'; body: string }
  | { kind: 'IssueCommentBodyUpdate'; commentId: string; body: string }
  | {
      kind: 'ReviewComment';
      path: string;
      line: number;
      side: 'LEFT' | 'RIGHT';
      body: string;
    }
  | { kind: 'AttachmentUpload'; fileName: string; contentBase64: string }
  | { kind: 'StoryAdd'; storyName: string; color: string }
  | { kind: 'StoryRename'; storyOptionId: string; newName: string }
  | { kind: 'StoryColor'; storyOptionId: string; newColor: string }
  | { kind: 'StoryDescription'; storyOptionId: string; description: string }
  | {
      kind: 'StoryReorder';
      storyOptionId: string;
      direction: 'up' | 'down';
      targetStoryOptionId: string | null;
    }
  | { kind: 'StorySortByColor' }
  | {
      kind: 'CreateIssue';
      nameWithOwner: string;
      title: string;
      body: string;
      storyName: string | null;
      agentOptionId: string | null;
      referenceUrl: string | null;
    }
  | {
      kind: 'CreateWorkflowIssue';
      nameWithOwner: string;
      title: string;
      body: string;
    }
  | {
      kind: 'CreateTaskStatus';
      nameWithOwner: string;
      title: string;
      commentBody?: string;
      itemUrl?: string;
      itemTitle?: string;
    }
  | { kind: 'Timer'; durationSeconds: number | null }
  | {
      kind: 'TimerSettings';
      timerMode: boolean;
      projectMinutes: Record<string, number>;
    }
  | {
      kind: 'ProjectMaximumPreparingIssues';
      maximumPreparingIssuesCount: number;
    };

export type ConsoleOperationValue = CanonicalConsoleOperationValue;

export type ConsoleClientDiagnosticsEvent = {
  type:
    | 'submit_persisted'
    | 'persist_threw'
    | 'submit_held_offline'
    | 'submit_removed'
    | 'submit_marked_failed'
    | 'submit_auto_retried'
    | 'submit_resend_failed'
    | 'mount_snapshot'
    | 'queue_load_failed'
    | 'connectivity_changed'
    | 'media_shown';
  at: string;
  pageLoadId: string;
  bundleVersion: string;
};

const isConsoleClientDiagnosticsEventType = (
  value: unknown,
): value is ConsoleClientDiagnosticsEvent['type'] => {
  switch (value) {
    case 'submit_persisted':
    case 'persist_threw':
    case 'submit_held_offline':
    case 'submit_removed':
    case 'submit_marked_failed':
    case 'submit_auto_retried':
    case 'submit_resend_failed':
    case 'mount_snapshot':
    case 'queue_load_failed':
    case 'connectivity_changed':
    case 'media_shown':
      return true;
    default:
      return false;
  }
};

export const consoleOperationValueFieldNames: Record<
  ConsoleOperationKind,
  readonly string[]
> &
  Record<'ClientDiagnosticsBatch', readonly string[]> = {
  Status: ['statusName', 'commentBody'],
  Story: ['storyOptionId'],
  DeleteStory: ['storyOptionId'],
  Agent: ['agentOptionId'],
  NextActionDate: ['nextActionDate'],
  NextActionHour: ['nextActionHour'],
  DependedIssue: ['dependedIssueUrls', 'replaceExisting'],
  InTmuxByHuman: [],
  Close: ['isClosed', 'closeReason'],
  Review: ['reviewAction', 'commentBody', 'displayedHeadSha'],
  Triage: ['triageAction', 'commentBody', 'issueCommentBody'],
  Comment: ['commentBody'],
  DeleteAllComments: [],
  IssueRename: ['newTitle'],
  IssueBodyUpdate: ['body'],
  IssueCommentBodyUpdate: ['commentId', 'body'],
  ReviewComment: ['path', 'line', 'side', 'body'],
  AttachmentUpload: ['fileName', 'contentBase64'],
  StoryAdd: ['storyName', 'color'],
  StoryRename: ['storyOptionId', 'newName'],
  StoryColor: ['storyOptionId', 'newColor'],
  StoryDescription: ['storyOptionId', 'description'],
  StoryReorder: ['storyOptionId', 'direction', 'targetStoryOptionId'],
  StorySortByColor: [],
  CreateIssue: [
    'nameWithOwner',
    'title',
    'body',
    'storyName',
    'agentOptionId',
    'referenceUrl',
  ],
  CreateWorkflowIssue: ['nameWithOwner', 'title', 'body'],
  CreateTaskStatus: [
    'nameWithOwner',
    'title',
    'commentBody',
    'itemUrl',
    'itemTitle',
  ],
  Timer: ['durationSeconds'],
  TimerSettings: ['timerMode', 'projectMinutes'],
  ProjectMaximumPreparingIssues: ['maximumPreparingIssuesCount'],
  ClientDiagnosticsBatch: ['events'],
};

export type ConsoleOperation = {
  operationId: string;
  kind: ConsoleOperationKindName;
  projectItemId: string | null;
  value?: ConsoleOperationValue;
};

export const consoleOperationRejectionReasons: readonly [
  'projectItemClosedElsewhere',
  'projectItemNotFound',
  'projectFieldNotFound',
  'projectFieldOptionNotFound',
  'pullRequestNotMergeable',
  'operationNotApplicable',
] = [
  'projectItemClosedElsewhere',
  'projectItemNotFound',
  'projectFieldNotFound',
  'projectFieldOptionNotFound',
  'pullRequestNotMergeable',
  'operationNotApplicable',
];

export type ConsoleOperationRejectionReason =
  (typeof consoleOperationRejectionReasons)[number];

export type ConsoleOperationOutcome =
  | { kind: 'applied'; createdIssueUrl?: string }
  | { kind: 'rejected'; reason: ConsoleOperationRejectionReason }
  | { kind: 'retryable'; reason: 'githubRequestFailed' }
  | { kind: 'unsupportedKind'; operationKind: ConsoleOperationKindName };

export type ConsoleOperationLedgerOutcome =
  ConsoleOperationOutcome | { kind: 'applying' };

export type ConsoleOperationUploadedAttachment = { markdown: string };

export type ConsoleProjectItemAvailability =
  'available' | 'closedElsewhere' | 'notFound';

export type ConsoleOperationCreation =
  | { kind: 'created'; operation: ConsoleOperation }
  | { kind: 'emptyOperationId' }
  | { kind: 'emptyProjectItemId' }
  | { kind: 'emptyValueField'; field: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isString = (value: unknown): value is string => typeof value === 'string';

const isNullableString = (value: unknown): value is string | null =>
  value === null || isString(value);

const isDisplayedHeadSha = (value: unknown): value is DisplayedHeadSha =>
  isString(value) && /^[0-9a-f]{40}$/i.test(value);

const isNumber = (value: unknown): value is number => typeof value === 'number';

const isBoolean = (value: unknown): value is boolean =>
  typeof value === 'boolean';

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);

const isProjectMinutes = (value: unknown): value is Record<string, number> =>
  isRecord(value) &&
  !Array.isArray(value) &&
  Object.values(value).every(isNumber);

type ConsoleOperationTriageAction = Extract<
  ConsoleOperationValue,
  { kind: 'Triage' }
>['triageAction'];

const isTriageAction = (
  value: unknown,
): value is ConsoleOperationTriageAction => {
  switch (value) {
    case 'unnecessary':
    case 'snooze1Hour':
    case 'snooze3Hours':
    case 'snooze6Hours':
    case 'snooze1Day':
    case 'snooze2Days':
    case 'snooze3Days':
    case 'snooze5Days':
    case 'snooze1Week':
    case 'snooze1Month':
      return true;
    default:
      return false;
  }
};

export const consoleOperationValueParse = (
  raw: unknown,
): { kind: 'parsed'; value: ConsoleOperationValue } | { kind: 'invalid' } => {
  if (!isRecord(raw) || !isString(raw.kind)) {
    return { kind: 'invalid' };
  }
  switch (raw.kind) {
    case 'Status':
      return isString(raw.statusName) && isNullableString(raw.commentBody)
        ? {
            kind: 'parsed',
            value: {
              kind: 'Status',
              statusName: raw.statusName,
              commentBody: raw.commentBody,
            },
          }
        : { kind: 'invalid' };
    case 'Story':
      return isNullableString(raw.storyOptionId)
        ? {
            kind: 'parsed',
            value: { kind: 'Story', storyOptionId: raw.storyOptionId },
          }
        : { kind: 'invalid' };
    case 'DeleteStory':
      return isString(raw.storyOptionId)
        ? {
            kind: 'parsed',
            value: { kind: 'DeleteStory', storyOptionId: raw.storyOptionId },
          }
        : { kind: 'invalid' };
    case 'Agent':
      return isString(raw.agentOptionId)
        ? {
            kind: 'parsed',
            value: { kind: 'Agent', agentOptionId: raw.agentOptionId },
          }
        : { kind: 'invalid' };
    case 'NextActionDate':
      return isNullableString(raw.nextActionDate)
        ? {
            kind: 'parsed',
            value: {
              kind: 'NextActionDate',
              nextActionDate: raw.nextActionDate,
            },
          }
        : { kind: 'invalid' };
    case 'NextActionHour':
      return raw.nextActionHour === null || isNumber(raw.nextActionHour)
        ? {
            kind: 'parsed',
            value: {
              kind: 'NextActionHour',
              nextActionHour: raw.nextActionHour,
            },
          }
        : { kind: 'invalid' };
    case 'DependedIssue':
      if (!isStringArray(raw.dependedIssueUrls)) {
        return { kind: 'invalid' };
      }
      if (raw.replaceExisting === undefined) {
        return {
          kind: 'parsed',
          value: {
            kind: 'DependedIssue',
            dependedIssueUrls: raw.dependedIssueUrls,
          },
        };
      }
      return isBoolean(raw.replaceExisting)
        ? {
            kind: 'parsed',
            value: {
              kind: 'DependedIssue',
              dependedIssueUrls: raw.dependedIssueUrls,
              replaceExisting: raw.replaceExisting,
            },
          }
        : { kind: 'invalid' };
    case 'InTmuxByHuman':
      return { kind: 'parsed', value: { kind: 'InTmuxByHuman' } };
    case 'Close':
      if (raw.isClosed === false && raw.closeReason === undefined) {
        return { kind: 'parsed', value: { kind: 'Close', isClosed: false } };
      }
      if (raw.isClosed !== true) {
        return { kind: 'invalid' };
      }
      if (raw.closeReason === undefined) {
        return { kind: 'parsed', value: { kind: 'Close', isClosed: true } };
      }
      return raw.closeReason === 'completed' || raw.closeReason === 'notPlanned'
        ? {
            kind: 'parsed',
            value: {
              kind: 'Close',
              isClosed: true,
              closeReason: raw.closeReason,
            },
          }
        : { kind: 'invalid' };
    case 'Review':
      return (raw.reviewAction === 'approveAndMerge' ||
        raw.reviewAction === 'requestChanges' ||
        raw.reviewAction === 'totallyWrong') &&
        isNullableString(raw.commentBody)
        ? {
            kind: 'parsed',
            value: {
              kind: 'Review',
              reviewAction: raw.reviewAction,
              commentBody: raw.commentBody,
              ...(!isDisplayedHeadSha(raw.displayedHeadSha)
                ? {}
                : { displayedHeadSha: raw.displayedHeadSha }),
            },
          }
        : { kind: 'invalid' };
    case 'Triage':
      return isTriageAction(raw.triageAction) &&
        isNullableString(raw.commentBody) &&
        (raw.issueCommentBody === undefined ||
          isNullableString(raw.issueCommentBody))
        ? {
            kind: 'parsed',
            value: {
              kind: 'Triage',
              triageAction: raw.triageAction,
              commentBody: raw.commentBody,
              ...(raw.issueCommentBody === undefined
                ? {}
                : { issueCommentBody: raw.issueCommentBody }),
            },
          }
        : { kind: 'invalid' };
    case 'ClientDiagnosticsBatch': {
      if (
        !Array.isArray(raw.events) ||
        raw.events.length < 1 ||
        raw.events.length > 50
      )
        return { kind: 'invalid' };
      const events: ConsoleClientDiagnosticsEvent[] = [];
      for (const event of raw.events) {
        if (
          !isRecord(event) ||
          Object.keys(event).some(
            (key) =>
              !['type', 'at', 'pageLoadId', 'bundleVersion'].includes(key),
          ) ||
          !isString(event.type) ||
          !isConsoleClientDiagnosticsEventType(event.type) ||
          !isString(event.at) ||
          !isString(event.pageLoadId) ||
          !isString(event.bundleVersion)
        )
          return { kind: 'invalid' };
        events.push({
          type: event.type,
          at: event.at,
          pageLoadId: event.pageLoadId,
          bundleVersion: event.bundleVersion,
        });
      }
      return {
        kind: 'parsed',
        value: { kind: 'ClientDiagnosticsBatch', events },
      };
    }
    case 'Comment':
      return isString(raw.commentBody)
        ? {
            kind: 'parsed',
            value: { kind: 'Comment', commentBody: raw.commentBody },
          }
        : { kind: 'invalid' };
    case 'DeleteAllComments':
      return { kind: 'parsed', value: { kind: 'DeleteAllComments' } };
    case 'IssueRename':
      return isString(raw.newTitle)
        ? {
            kind: 'parsed',
            value: { kind: 'IssueRename', newTitle: raw.newTitle },
          }
        : { kind: 'invalid' };
    case 'IssueBodyUpdate':
      return isString(raw.body)
        ? { kind: 'parsed', value: { kind: 'IssueBodyUpdate', body: raw.body } }
        : { kind: 'invalid' };
    case 'IssueCommentBodyUpdate':
      return isString(raw.commentId) && isString(raw.body)
        ? {
            kind: 'parsed',
            value: {
              kind: 'IssueCommentBodyUpdate',
              commentId: raw.commentId,
              body: raw.body,
            },
          }
        : { kind: 'invalid' };
    case 'ReviewComment':
      return isString(raw.path) &&
        isNumber(raw.line) &&
        (raw.side === 'LEFT' || raw.side === 'RIGHT') &&
        isString(raw.body)
        ? {
            kind: 'parsed',
            value: {
              kind: 'ReviewComment',
              path: raw.path,
              line: raw.line,
              side: raw.side,
              body: raw.body,
            },
          }
        : { kind: 'invalid' };
    case 'AttachmentUpload':
      return isString(raw.fileName) && isString(raw.contentBase64)
        ? {
            kind: 'parsed',
            value: {
              kind: 'AttachmentUpload',
              fileName: raw.fileName,
              contentBase64: raw.contentBase64,
            },
          }
        : { kind: 'invalid' };
    case 'StoryAdd':
      return isString(raw.storyName) && isString(raw.color)
        ? {
            kind: 'parsed',
            value: {
              kind: 'StoryAdd',
              storyName: raw.storyName,
              color: raw.color,
            },
          }
        : { kind: 'invalid' };
    case 'StoryRename':
      return isString(raw.storyOptionId) && isString(raw.newName)
        ? {
            kind: 'parsed',
            value: {
              kind: 'StoryRename',
              storyOptionId: raw.storyOptionId,
              newName: raw.newName,
            },
          }
        : { kind: 'invalid' };
    case 'StoryColor':
      return isString(raw.storyOptionId) && isString(raw.newColor)
        ? {
            kind: 'parsed',
            value: {
              kind: 'StoryColor',
              storyOptionId: raw.storyOptionId,
              newColor: raw.newColor,
            },
          }
        : { kind: 'invalid' };
    case 'StoryDescription':
      return isString(raw.storyOptionId) && isString(raw.description)
        ? {
            kind: 'parsed',
            value: {
              kind: 'StoryDescription',
              storyOptionId: raw.storyOptionId,
              description: raw.description,
            },
          }
        : { kind: 'invalid' };
    case 'StoryReorder':
      return isString(raw.storyOptionId) &&
        (raw.direction === 'up' || raw.direction === 'down') &&
        isNullableString(raw.targetStoryOptionId)
        ? {
            kind: 'parsed',
            value: {
              kind: 'StoryReorder',
              storyOptionId: raw.storyOptionId,
              direction: raw.direction,
              targetStoryOptionId: raw.targetStoryOptionId,
            },
          }
        : { kind: 'invalid' };
    case 'StorySortByColor':
      return { kind: 'parsed', value: { kind: 'StorySortByColor' } };
    case 'CreateIssue':
      return isString(raw.nameWithOwner) &&
        isString(raw.title) &&
        isString(raw.body) &&
        isNullableString(raw.storyName) &&
        isNullableString(raw.agentOptionId) &&
        isNullableString(raw.referenceUrl)
        ? {
            kind: 'parsed',
            value: {
              kind: 'CreateIssue',
              nameWithOwner: raw.nameWithOwner,
              title: raw.title,
              body: raw.body,
              storyName: raw.storyName,
              agentOptionId: raw.agentOptionId,
              referenceUrl: raw.referenceUrl,
            },
          }
        : { kind: 'invalid' };
    case 'CreateWorkflowIssue':
      return isString(raw.nameWithOwner) &&
        isString(raw.title) &&
        isString(raw.body)
        ? {
            kind: 'parsed',
            value: {
              kind: 'CreateWorkflowIssue',
              nameWithOwner: raw.nameWithOwner,
              title: raw.title,
              body: raw.body,
            },
          }
        : { kind: 'invalid' };
    case 'CreateTaskStatus':
      return isString(raw.nameWithOwner) &&
        isString(raw.title) &&
        (raw.commentBody === undefined || isString(raw.commentBody)) &&
        (raw.itemUrl === undefined || isString(raw.itemUrl)) &&
        (raw.itemTitle === undefined || isString(raw.itemTitle))
        ? {
            kind: 'parsed',
            value: {
              kind: 'CreateTaskStatus',
              nameWithOwner: raw.nameWithOwner,
              title: raw.title,
              ...(raw.commentBody === undefined
                ? {}
                : { commentBody: raw.commentBody }),
              ...(raw.itemUrl === undefined ? {} : { itemUrl: raw.itemUrl }),
              ...(raw.itemTitle === undefined
                ? {}
                : { itemTitle: raw.itemTitle }),
            },
          }
        : { kind: 'invalid' };
    case 'Timer':
      return raw.durationSeconds === null || isNumber(raw.durationSeconds)
        ? {
            kind: 'parsed',
            value: { kind: 'Timer', durationSeconds: raw.durationSeconds },
          }
        : { kind: 'invalid' };
    case 'TimerSettings':
      return isBoolean(raw.timerMode) && isProjectMinutes(raw.projectMinutes)
        ? {
            kind: 'parsed',
            value: {
              kind: 'TimerSettings',
              timerMode: raw.timerMode,
              projectMinutes: raw.projectMinutes,
            },
          }
        : { kind: 'invalid' };
    case 'ProjectMaximumPreparingIssues':
      return isNumber(raw.maximumPreparingIssuesCount)
        ? {
            kind: 'parsed',
            value: {
              kind: 'ProjectMaximumPreparingIssues',
              maximumPreparingIssuesCount: raw.maximumPreparingIssuesCount,
            },
          }
        : { kind: 'invalid' };
    default:
      return { kind: 'invalid' };
  }
};

export const consoleOperationCreate = (input: {
  operationId: string;
  projectItemId: string | null;
  value: unknown;
}): ConsoleOperationCreation => {
  if (input.operationId.trim() === '') {
    return { kind: 'emptyOperationId' };
  }
  const parsedValue = consoleOperationValueParse(input.value);
  if (parsedValue.kind === 'invalid') {
    return { kind: 'emptyValueField', field: 'value' };
  }
  const canonicalValue = parsedValue.value;
  if (
    !consoleOperationKindTargetsProject(canonicalValue.kind) &&
    (input.projectItemId === null || input.projectItemId.trim() === '')
  ) {
    return { kind: 'emptyProjectItemId' };
  }
  const requiredValueField = (() => {
    switch (canonicalValue.kind) {
      case 'Status':
        return { field: 'statusName', value: canonicalValue.statusName };
      case 'Story':
      case 'DeleteStory':
        return { field: 'storyOptionId', value: canonicalValue.storyOptionId };
      case 'Agent':
        return { field: 'agentOptionId', value: canonicalValue.agentOptionId };
      case 'DependedIssue':
        if (
          canonicalValue.dependedIssueUrls.some(
            (dependedIssueUrl) => dependedIssueUrl.trim() === '',
          ) ||
          (canonicalValue.replaceExisting === false &&
            canonicalValue.dependedIssueUrls.length === 0)
        ) {
          return { field: 'dependedIssueUrls', value: '' };
        }
        return null;
      case 'Close':
        if (
          !canonicalValue.isClosed &&
          canonicalValue.closeReason !== undefined
        ) {
          return { field: 'closeReason', value: '' };
        }
        return null;
      case 'Comment':
        return { field: 'commentBody', value: canonicalValue.commentBody };
      case 'IssueRename':
        return { field: 'newTitle', value: canonicalValue.newTitle };
      case 'IssueCommentBodyUpdate':
        return { field: 'commentId', value: canonicalValue.commentId };
      case 'ReviewComment':
        return { field: 'path', value: canonicalValue.path };
      case 'AttachmentUpload':
        return { field: 'fileName', value: canonicalValue.fileName };
      case 'StoryAdd':
        return { field: 'storyName', value: canonicalValue.storyName };
      case 'StoryRename':
        return { field: 'newName', value: canonicalValue.newName };
      case 'StoryColor':
      case 'StoryDescription':
      case 'StoryReorder':
        return { field: 'storyOptionId', value: canonicalValue.storyOptionId };
      case 'CreateIssue':
        if (canonicalValue.nameWithOwner.trim() === '') {
          return {
            field: 'nameWithOwner',
            value: canonicalValue.nameWithOwner,
          };
        }
        return { field: 'title', value: canonicalValue.title };
      case 'CreateWorkflowIssue':
        if (canonicalValue.nameWithOwner.trim() === '') {
          return {
            field: 'nameWithOwner',
            value: canonicalValue.nameWithOwner,
          };
        }
        return { field: 'title', value: canonicalValue.title };
      case 'CreateTaskStatus':
        if (canonicalValue.nameWithOwner.trim() === '') {
          return {
            field: 'nameWithOwner',
            value: canonicalValue.nameWithOwner,
          };
        }
        return { field: 'title', value: canonicalValue.title };
      default:
        return null;
    }
  })();
  if (
    requiredValueField !== null &&
    requiredValueField.value !== null &&
    requiredValueField.value.trim() === ''
  ) {
    return { kind: 'emptyValueField', field: requiredValueField.field };
  }
  return {
    kind: 'created',
    operation: {
      operationId: input.operationId,
      kind: canonicalValue.kind,
      projectItemId: consoleOperationKindTargetsProject(canonicalValue.kind)
        ? null
        : input.projectItemId,
      value: canonicalValue,
    },
  };
};

export type ConsoleOperationKindParseResult =
  | { kind: 'parsed'; operationKind: ConsoleOperationKindName }
  | { kind: 'unknownOperationKind' };

export const consoleOperationKindParse = (
  value: string,
): ConsoleOperationKindParseResult => {
  switch (value) {
    case 'Status':
    case 'Story':
    case 'DeleteStory':
    case 'Agent':
    case 'NextActionDate':
    case 'NextActionHour':
    case 'DependedIssue':
    case 'InTmuxByHuman':
    case 'Close':
    case 'Review':
    case 'Triage':
    case 'Comment':
    case 'DeleteAllComments':
    case 'IssueRename':
    case 'IssueBodyUpdate':
    case 'IssueCommentBodyUpdate':
    case 'ReviewComment':
    case 'AttachmentUpload':
    case 'StoryAdd':
    case 'StoryRename':
    case 'StoryColor':
    case 'StoryDescription':
    case 'StoryReorder':
    case 'StorySortByColor':
    case 'CreateIssue':
    case 'CreateWorkflowIssue':
    case 'CreateTaskStatus':
    case 'Timer':
    case 'TimerSettings':
    case 'ProjectMaximumPreparingIssues':
      return { kind: 'parsed', operationKind: value };
    case 'ClientDiagnosticsBatch':
      return { kind: 'parsed', operationKind: value };
    default:
      return { kind: 'unknownOperationKind' };
  }
};

export const consoleOperationOutcomeDecide = (
  availability: ConsoleProjectItemAvailability,
): ConsoleOperationOutcome => {
  switch (availability) {
    case 'available':
      return { kind: 'applied' };
    case 'closedElsewhere':
      return { kind: 'rejected', reason: 'projectItemClosedElsewhere' };
    case 'notFound':
      return { kind: 'rejected', reason: 'projectItemNotFound' };
  }
};

export type ConsoleOperationLedgerEntry = {
  operation: ConsoleOperation;
  outcome: ConsoleOperationLedgerOutcome;
  uploadedAttachment?: ConsoleOperationUploadedAttachment;
};

export type ConsoleOperationLedger = {
  entries: ConsoleOperationLedgerEntry[];
};

export type ConsoleOperationLedgerRecordResult =
  | {
      kind: 'recorded';
      ledger: ConsoleOperationLedger;
      outcome: ConsoleOperationLedgerOutcome;
    }
  | {
      kind: 'alreadyRecorded';
      ledger: ConsoleOperationLedger;
      outcome: ConsoleOperationLedgerOutcome;
    }
  | { kind: 'operationIdConflict'; ledger: ConsoleOperationLedger };

export const consoleOperationLedgerRecord = (
  ledger: ConsoleOperationLedger,
  operation: ConsoleOperation,
  outcome: ConsoleOperationLedgerOutcome,
): ConsoleOperationLedgerRecordResult => {
  const existingEntry = ledger.entries.find(
    (entry) => entry.operation.operationId === operation.operationId,
  );
  if (existingEntry === undefined) {
    return {
      kind: 'recorded',
      ledger: { entries: [...ledger.entries, { operation, outcome }] },
      outcome,
    };
  }
  if (
    existingEntry.operation.kind === operation.kind &&
    existingEntry.operation.projectItemId === operation.projectItemId
  ) {
    if (
      existingEntry.outcome.kind === 'applying' &&
      outcome.kind !== 'applying'
    ) {
      const entries = ledger.entries.map((entry) =>
        entry === existingEntry ? { operation, outcome } : entry,
      );
      return { kind: 'recorded', ledger: { entries }, outcome };
    }
    return {
      kind: 'alreadyRecorded',
      ledger,
      outcome: existingEntry.outcome,
    };
  }
  return { kind: 'operationIdConflict', ledger };
};

export type ConsoleOperationUploadedAttachmentRecordResult =
  | { kind: 'recorded'; ledger: ConsoleOperationLedger }
  | { kind: 'noApplyingEntry' };

export const consoleOperationLedgerRecordUploadedAttachment = (
  ledger: ConsoleOperationLedger,
  operation: ConsoleOperation,
  uploadedAttachment: ConsoleOperationUploadedAttachment,
): ConsoleOperationUploadedAttachmentRecordResult => {
  const applyingEntry = ledger.entries.find(
    (entry) =>
      entry.operation.operationId === operation.operationId &&
      entry.operation.kind === operation.kind &&
      entry.operation.projectItemId === operation.projectItemId &&
      entry.outcome.kind === 'applying',
  );
  if (applyingEntry === undefined) {
    return { kind: 'noApplyingEntry' };
  }
  return {
    kind: 'recorded',
    ledger: {
      entries: ledger.entries.map((entry) =>
        entry === applyingEntry ? { ...entry, uploadedAttachment } : entry,
      ),
    },
  };
};

export const consoleOperationLedgerUploadedAttachment = (
  ledger: ConsoleOperationLedger,
  operation: ConsoleOperation,
): ConsoleOperationUploadedAttachment | null => {
  const entry = ledger.entries.find(
    (entry) =>
      entry.operation.operationId === operation.operationId &&
      entry.operation.kind === operation.kind &&
      entry.operation.projectItemId === operation.projectItemId,
  );
  return entry?.uploadedAttachment ?? null;
};
