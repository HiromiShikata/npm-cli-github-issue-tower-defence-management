import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConsoleCommentComposer,
  type ConsoleCommentSubmitResult,
} from '../components/detail/ConsoleCommentComposer';
import type { ConsoleAddInlineComment } from '../components/detail/ConsoleFileDiff';
import { ConsoleItemDetail } from '../components/detail/ConsoleItemDetail';
import type { IssueCreateParams } from '../components/layout/IssueCreateModalDialog';
import { ConsoleOperationMenu } from '../components/operations/ConsoleOperationMenu';
import { ConsoleReactivationTriggerModalDialog } from '../components/operations/ConsoleReactivationTriggerModalDialog';
import { ConsoleSavedNoticeToast } from '../components/operations/ConsoleSavedNoticeToast';
import {
  actionDiagnosticFields,
  diagnoseSubmitHeldOffline,
  hasPendingPersistedConsoleActionsAhead,
  markPersistedSubmitFailed,
  markPersistedSubmitRateLimited,
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
} from '../hooks/consoleActionDelivery';
import { useAttachmentKinds } from '../hooks/useAttachmentKinds';
import {
  ConsoleActionPartiallySentError,
  type ConsoleOfflinePayload,
  type ConsoleOfflineQueuedAction,
  type ConsoleUncommittedOutcome,
  consoleActionStepsRun,
  isHeldOfflineCommitFailure,
} from '../hooks/useConsoleActionQueue';
import type { ConsoleCaches } from '../hooks/useConsoleCaches';
import { showConsoleDisplayTimingAfterPaint } from '../hooks/useConsoleDisplayTiming';
import { useConsoleItemDetailData } from '../hooks/useConsoleItemDetailData';
import { useConsoleOpenedItemMediaRecord } from '../hooks/useConsoleOpenedItemMediaRecord';
import {
  AWAITING_WORKSPACE_COMMENT_BODY,
  buildIntmuxRequest,
  buildTriageRequest,
  type ConsoleOperationsApi,
  commentRequestBuild,
  deleteAllCommentsRequestBuild,
  generateActionId,
  INTMUX_OPERATION_PATH,
  REVIEW_OPERATION_PATH,
  reviewRequest,
  TRIAGE_OPERATION_PATH,
} from '../hooks/useConsoleOperations';
import { useMermaidFrameDocument } from '../hooks/useMermaidFrameDocument';
import { collectBareAttachmentUrls } from '../lib/attachmentMedia';
import {
  COMMENT_OPERATION_PATH,
  ConsoleAttachmentTransientFailureError,
  DELETE_ALL_COMMENTS_OPERATION_PATH,
  ISSUE_RENAME_OPERATION_PATH,
  isNetworkError,
  SET_DEPENDED_ISSUE_URL_OPERATION_PATH,
  setConsoleActionPressedAt,
  subscribeConsoleActionAccepted,
} from '../lib/consoleApi';
import { warmStoredConsoleItemVideos } from '../lib/consoleItemDetailPrefetch';
import { removeConsoleOpenedItemMediaPreview } from '../lib/consoleOpenedItemMediaPreview';
import { runWhenConsoleForegroundIdle } from '../lib/consoleRequestPriorityGate';
import { buildImageProxyUrl } from '../lib/imageProxy';
import {
  isMarkdownCheckboxCheckedAtIndex,
  toggleMarkdownCheckboxAtIndex,
} from '../lib/markdownCheckboxToggle';
import { loadMermaidFrameDocument } from '../lib/mermaidFrameDocumentLoader';
import {
  type ClaimedPendingUploads,
  claimPendingUploads,
  registerPendingUploadBatch,
} from '../lib/pendingUploads';
import { withActionPressedAt } from '../logic/actionPressedAt';
import { type ConsoleActionKind, itemToastLabel } from '../logic/actionToast';
import {
  loadCommentDrafts,
  mergeRestoredCommentDraft,
} from '../logic/commentDraftStorage';
import type { CommentFoldSettings } from '../logic/commentFoldSettings';
import type { ConsoleActionRecord } from '../logic/consoleActionRecord';
import {
  type ConsoleActionTiming,
  computeOpenedToActionMs,
  readConsoleItemOpenedAt,
  recordConsoleItemOpened,
  withConsoleActionTiming,
} from '../logic/consoleItemOpenTimes';
import {
  formatReactivationTriggerSavedMessage,
  type ReactivationTriggerValue,
  reactivationTriggerSaveSteps,
} from '../logic/consoleReactivationTrigger';
import type { ConsoleCreateTaskBridge } from '../logic/createTaskProject';
import { failedSubmitAutoRetryDelayMs } from '../logic/failedSubmitAutoRetry';
import { resolveStoryColorEnum } from '../logic/grouping';
import {
  AWAITING_WORKSPACE_NAME,
  type ConsoleCloseAction,
  type ConsoleNextActionDateAction,
  type ConsoleOperationHandlers,
  type ConsolePendingReviewComment,
  type ConsoleReviewAction,
} from '../logic/operations';
import { mergePostedComments } from '../logic/postedComments';
import type {
  ConsoleColor,
  ConsoleComment,
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleOverlayPatch,
  ConsoleOverlayStatus,
  ConsoleStoryColorSource,
  ConsoleStoryEntry,
  ConsoleTabName,
} from '../logic/types';
import {
  recordUnsentCommentSend,
  restoreUnsentCommentSend,
  settleUnsentCommentSend,
  updateUnsentCommentSendBody,
} from '../logic/unsentCommentSendStorage';
import { ConsoleReferenceLinkContainer } from './ConsoleReferenceLinkContainer';

export type ConsoleCommentErrorHandler = (
  message: string,
  reason: string,
) => void;

export type ConsoleQueueActionInput = {
  kind: ConsoleActionKind;
  item: ConsoleListItem;
  composerDraft?: { projectItemId: string; body: string };
  onPersisted?: () => void;
  onPersistenceFailed?: (cause: unknown) => void;
  commit: (sentStepCount: number) => Promise<void>;
  onUncommitted?: (outcome: ConsoleUncommittedOutcome) => void;
  commitWithActionId?: (
    sentStepCount: number,
    actionId: string,
  ) => Promise<void>;
  allowConcurrentCommit?: boolean;
  offline?: ConsoleOfflinePayload[];
  skipAdvance?: boolean;
  onAdvance?: () => void;
  revertAdvance?: () => void;
  overlayPatch?: ConsoleOverlayPatch;
};

const itemOfflineBase = (item: ConsoleListItem) => ({
  itemUrl: item.url,
  projectItemId: item.projectItemId,
  itemNumber: item.number,
  itemTitle: item.title,
  repo: item.repo,
  nameWithOwner: item.nameWithOwner,
  isPr: item.isPr,
});

const buildReviewOfflinePayload = (
  pjcode: string,
  item: ConsoleListItem,
  prUrl: string,
  action: ConsoleReviewAction,
  pendingComments: ConsolePendingReviewComment[],
  actionId?: string,
  headSha?: string,
): ConsoleOfflinePayload => ({
  ...itemOfflineBase(item),
  apiPath: REVIEW_OPERATION_PATH,
  requestBody: reviewRequest(
    pjcode,
    item,
    prUrl,
    action,
    pendingComments,
    actionId,
    undefined,
    undefined,
    headSha,
  ) as unknown as Record<string, unknown>,
});

export const buildTriageOfflinePayload = (
  pjcode: string,
  item: ConsoleListItem,
  action:
    | ConsoleNextActionDateAction
    | ConsoleCloseAction
    | 'set_story'
    | 'set_agent'
    | 'set_status'
    | 'set_next_action_date'
    | 'set_next_action_hour',
  extra?: {
    statusName?: string;
    storyOptionId?: string;
    agentOptionId?: string;
    commentBody?: string;
    actionId?: string;
    nextActionDate?: string;
    nextActionHour?: number | null;
  },
): ConsoleOfflinePayload => ({
  ...itemOfflineBase(item),
  apiPath: TRIAGE_OPERATION_PATH,
  requestBody: buildTriageRequest(
    pjcode,
    item,
    action,
    extra,
    action !== 'set_story' && action !== 'set_agent',
  ) as unknown as Record<string, unknown>,
});

export const buildSetDependedIssueUrlOfflinePayload = (
  pjcode: string,
  item: ConsoleListItem,
  dependedIssueUrl: string,
  actionId?: string,
): ConsoleOfflinePayload => ({
  ...itemOfflineBase(item),
  apiPath: SET_DEPENDED_ISSUE_URL_OPERATION_PATH,
  requestBody: {
    pjcode,
    issueUrl: item.url,
    dependedIssueUrl,
    projectItemId: item.projectItemId,
    replaceExisting: true,
    ...(actionId === undefined ? {} : { actionId }),
  },
});

export const buildIntmuxOfflinePayload = (
  pjcode: string,
  item: ConsoleListItem,
  actionId?: string,
): ConsoleOfflinePayload => ({
  ...itemOfflineBase(item),
  apiPath: INTMUX_OPERATION_PATH,
  requestBody: buildIntmuxRequest(pjcode, item, actionId),
});

const withOfflinePayloadPressedAt = (
  payload: ConsoleOfflinePayload,
  pressedAtMs: number,
): ConsoleOfflinePayload => ({
  ...payload,
  requestBody: withActionPressedAt(payload.requestBody, pressedAtMs),
});

const commentOfflinePayloadBuild = (
  pjcode: string,
  item: ConsoleListItem,
  body: string,
  actionId?: string,
): ConsoleOfflinePayload => ({
  ...itemOfflineBase(item),
  apiPath: COMMENT_OPERATION_PATH,
  requestBody: commentRequestBuild(pjcode, item, body, actionId),
});

const deleteAllCommentsOfflinePayloadBuild = (
  item: ConsoleListItem,
  actionId?: string,
): ConsoleOfflinePayload => ({
  ...itemOfflineBase(item),
  apiPath: DELETE_ALL_COMMENTS_OPERATION_PATH,
  requestBody: deleteAllCommentsRequestBuild(item, actionId),
});

export const okAndAwaitingWorkspaceOfflinePayloadsBuild = (
  pjcode: string,
  item: ConsoleListItem,
  option: ConsoleFieldOption,
): ConsoleOfflinePayload[] => [
  buildTriageOfflinePayload(pjcode, item, 'set_status', {
    statusName: option.name,
    commentBody: AWAITING_WORKSPACE_COMMENT_BODY,
  }),
];

const COMMENT_HELD_OFFLINE_TOAST_COLOR = 'blue';

const consoleItemDetailOpenRecordUrls = new Set<string>();

const commentHeldOfflineToastMessage = (item: ConsoleListItem): string =>
  `Commented — ${itemToastLabel(item)}`;

const generateCommentActionId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

const CONFIRMED_AND_CLOSE_COMMENT_BODY = 'confirmed';

const consoleItemActionTiming = (
  item: ConsoleListItem,
  actionRecord: ConsoleActionRecord,
): ConsoleActionTiming => {
  const openedToActionMs = computeOpenedToActionMs(
    readConsoleItemOpenedAt(item.url),
    Date.now(),
  );
  return {
    actionRecord,
    ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
  };
};

const SNOOZE_DAY_COUNT: Partial<Record<ConsoleNextActionDateAction, number>> = {
  snooze_1day: 1,
  snooze_2days: 2,
  snooze_3days: 3,
  snooze_5days: 5,
  snooze_1week: 7,
};

const SNOOZE_HOUR_COUNT: Partial<Record<ConsoleNextActionDateAction, number>> =
  {
    snooze_1hour: 1,
    snooze_3hours: 3,
    snooze_6hours: 6,
  };

const isoDateOf = (date: Date): string => date.toISOString().slice(0, 10);

const nextActionRecord = (
  action: ConsoleNextActionDateAction,
  now: number,
): ConsoleActionRecord => {
  const days = SNOOZE_DAY_COUNT[action];
  if (days !== undefined) {
    const target = isoDateOf(new Date(now + days * 24 * 60 * 60 * 1000));
    return { action, value: target };
  }
  if (action === 'snooze_1month') {
    const current = new Date(now);
    const year = current.getUTCFullYear();
    const month = current.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const day = Math.min(current.getUTCDate(), lastDay);
    const target = isoDateOf(new Date(Date.UTC(year, month, day)));
    return { action, value: target };
  }
  const hours = SNOOZE_HOUR_COUNT[action];
  if (hours !== undefined) {
    const targetHour = (new Date(now).getUTCHours() + hours) % 24;
    return { action, value: String(targetHour) };
  }
  return { action };
};

const notifyCommentError = (
  onCommentError: ConsoleCommentErrorHandler | undefined,
  message: string,
  cause: unknown,
): void => {
  if (onCommentError !== undefined) {
    onCommentError(message, String(cause));
  } else {
    console.error(message, cause);
  }
};

export type ConsoleItemDetailContainerProps = {
  onSubmitNetworkFailure?: () => void;
  tab: ConsoleTabName;
  item: ConsoleListItem;
  caches: ConsoleCaches;
  operations: ConsoleOperationsApi;
  pjcode: string;
  statusOptions: ConsoleFieldOption[];
  storyOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  storyColors: ConsoleStoryColorSource;
  storyName: string | null;
  storyOptionId?: string | null;
  overlayStatus: ConsoleOverlayStatus | null;
  now?: number;
  initialCommentDraft?: string;
  onCommentDraftChange?: (draft: string) => void;
  onUploadFile?: (
    files: File | File[],
    options?: {
      isRetry?: boolean;
    },
  ) => Promise<string>;
  onRetryHeldUpload?: (heldId: string) => Promise<string>;
  onCommentDraftRestored?: (projectItemId: string) => void;
  commentDraftRevision?: number;
  onQueueAction: (input: ConsoleQueueActionInput) => void;
  onPendingUploadActionStarted?: (
    kind: ConsoleActionKind,
    overlayPatch: ConsoleOverlayPatch,
  ) => void;
  onPendingUploadActionReverted?: () => void;
  onCommentError?: ConsoleCommentErrorHandler;
  onRestoreCommentDraft?: (itemKey: string, body: string) => void;
  onDeleteStory?: (() => Promise<void>) | null;
  storyNameForDeletion?: string | null;
  storyEntries?: ConsoleStoryEntry[];
  consoleOnline?: boolean;
  commentFoldSettings?: CommentFoldSettings;
  onCreateIssueFromComment?: {
    onSubmitProject: (params: IssueCreateParams) => Promise<void>;
    onSubmitWorkflow: (params: IssueCreateParams) => Promise<void>;
  };
  createTaskBridge?: ConsoleCreateTaskBridge;
};

const reconcileCheckboxToConfirmedState = (
  source: string,
  checkboxIndex: number,
  confirmedChecked: boolean,
): string =>
  isMarkdownCheckboxCheckedAtIndex(source, checkboxIndex) === confirmedChecked
    ? source
    : toggleMarkdownCheckboxAtIndex(source, checkboxIndex);

export const shouldShowNewCommentNotice = (
  previousCommentCount: number,
  currentCommentCount: number,
  draft: string,
): boolean =>
  currentCommentCount > previousCommentCount && draft.trim().length > 0;

export const ConsoleItemDetailContainer = ({
  onSubmitNetworkFailure,
  tab,
  item,
  caches,
  operations,
  pjcode,
  statusOptions,
  storyOptions,
  agentOptions,
  storyColors,
  storyName,
  storyOptionId,
  overlayStatus,
  now,
  initialCommentDraft,
  onCommentDraftChange,
  onUploadFile,
  onRetryHeldUpload,
  onCommentDraftRestored,
  commentDraftRevision,
  onQueueAction,
  onPendingUploadActionStarted,
  onPendingUploadActionReverted,
  onCommentError,
  onDeleteStory,
  storyNameForDeletion,
  storyEntries,
  consoleOnline = true,
  onCreateIssueFromComment,
  createTaskBridge,
  commentFoldSettings,
}: ConsoleItemDetailContainerProps) => {
  const openedItemUrlRef = useRef<string | null>(null);
  if (
    openedItemUrlRef.current !== item.url &&
    !consoleItemDetailOpenRecordUrls.has(item.url)
  ) {
    openedItemUrlRef.current = item.url;
    consoleItemDetailOpenRecordUrls.add(item.url);
    recordConsoleItemOpened(item.url, Date.now());
    queueMicrotask(() => consoleItemDetailOpenRecordUrls.delete(item.url));
  }
  useEffect(() => {
    void warmStoredConsoleItemVideos(item.url).catch((cause: unknown) => {
      console.warn(`Failed to warm stored videos for ${item.url}:`, cause);
    });
  }, [item.url]);
  const detail = useConsoleItemDetailData(caches, item, tab, pjcode);
  useEffect(() => {
    if (!detail.bodyIsLoading && !detail.commentsAreLoading) {
      removeConsoleOpenedItemMediaPreview();
    }
  }, [detail.bodyIsLoading, detail.commentsAreLoading]);
  useEffect(() => {
    if (!detail.bodyIsLoading && detail.bodyError === null)
      showConsoleDisplayTimingAfterPaint('detail_body');
  }, [detail.bodyError, detail.bodyIsLoading]);
  useEffect(() => {
    if (!detail.commentsAreLoading && detail.commentsError === null) {
      showConsoleDisplayTimingAfterPaint('detail_comments');
    }
  }, [detail.commentsAreLoading, detail.commentsError]);
  const resolveImageProxyUrl = useCallback(
    (src: string): string => buildImageProxyUrl(src, item.url),
    [item.url],
  );
  const hasPullRequest =
    item.isPr ||
    item.relatedOpenPullRequestUrls.length > 0 ||
    detail.relatedPullRequests.length > 0;
  const [pendingReviewComments, setPendingReviewComments] = useState<
    ConsolePendingReviewComment[]
  >([]);
  const addInlineComment = useCallback<ConsoleAddInlineComment>(
    async (path, line, side, body) => {
      setPendingReviewComments((previous) => [
        ...previous,
        { path, line, side, body },
      ]);
    },
    [],
  );
  const [postedComments, setPostedComments] = useState<ConsoleComment[]>([]);
  const [bodyOverride, setBodyOverride] = useState<string | null>(null);
  const [isReactivationTriggerOpen, setIsReactivationTriggerOpen] =
    useState(false);
  const [savedReactivationTriggerMessage, setSavedReactivationTriggerMessage] =
    useState<string | null>(null);
  const [
    savedReactivationTriggerMessageId,
    setSavedReactivationTriggerMessageId,
  ] = useState(0);
  const [savedReactivationTriggerOverlay, setSavedReactivationTriggerOverlay] =
    useState<{
      itemUrl: string;
      value: ReactivationTriggerValue;
      base: ReactivationTriggerValue;
    } | null>(null);
  const [commentBodyOverrides, setCommentBodyOverrides] = useState<
    Record<number, string>
  >({});
  const bodyCheckboxConfirmedRef = useRef<Record<number, boolean>>({});
  const commentCheckboxConfirmedRef = useRef<Record<string, boolean>>({});
  const recordPendingUploadComment = useCallback(
    (body: string): string | null => {
      if (!body.includes('![uploading ')) return null;
      try {
        return recordUnsentCommentSend(item.projectItemId, body);
      } catch (cause) {
        notifyCommentError(
          onCommentError,
          'Comment not posted; the typed text was kept in the draft',
          cause,
        );
        throw cause;
      }
    },
    [item.projectItemId, onCommentError],
  );
  const addComment = useCallback(
    async (
      rawBody: string,
      timingOverride?: {
        openedToActionMs?: number;
        actionRecord: ConsoleActionRecord;
      },
    ): Promise<ConsoleCommentSubmitResult> => {
      const pressedAtMs = Date.now();
      const unsentSendId = recordPendingUploadComment(rawBody);
      const restoreUnsentComment = (cause: unknown): void => {
        if (unsentSendId === null) {
          return;
        }
        restoreUnsentCommentSend(unsentSendId);
        notifyCommentError(
          onCommentError,
          'Comment not posted; the typed text was restored to the draft',
          cause,
        );
      };
      let claimedUploads: ClaimedPendingUploads;
      try {
        claimedUploads = claimPendingUploads(item.projectItemId, rawBody);
      } catch (cause) {
        restoreUnsentComment(cause);
        throw cause;
      }
      const hasUnresolvedUpload = unsentSendId !== null;
      if (hasUnresolvedUpload) {
        onCommentDraftChange?.('');
      }
      const body = hasUnresolvedUpload
        ? await claimedUploads.resolve().catch((cause: unknown) => {
            restoreUnsentComment(cause);
            onPendingUploadActionReverted?.();
            throw cause;
          })
        : rawBody;
      if (unsentSendId !== null) {
        updateUnsentCommentSendBody(unsentSendId, body);
      }
      const actionId = generateCommentActionId();
      setConsoleActionPressedAt(actionId, new Date(pressedAtMs).toISOString());
      const timing =
        timingOverride ?? consoleItemActionTiming(item, { action: 'comment' });
      const commentHoldOffline = (
        held: ConsoleOfflineQueuedAction,
      ): ConsoleCommentSubmitResult => {
        diagnoseSubmitHeldOffline(actionDiagnosticFields(held));
        onSubmitNetworkFailure?.();
        return 'held_offline';
      };
      const descriptor: ConsoleOfflineQueuedAction = {
        id: actionId,
        actionId,
        message: commentHeldOfflineToastMessage(item),
        saveFailedMessage: `Comment not saved — ${itemToastLabel(item)}`,
        color: COMMENT_HELD_OFFLINE_TOAST_COLOR,
        enqueuedAt: Date.now(),
        ...withConsoleActionTiming(
          withOfflinePayloadPressedAt(
            commentOfflinePayloadBuild(pjcode, item, body, actionId),
            pressedAtMs,
          ),
          timing,
        ),
        composerDraftBody: body,
      };
      try {
        await persistConsoleActionAndWait(descriptor, 'direct_comment');
      } catch (cause) {
        restoreUnsentComment(cause);
        throw cause;
      }
      if (unsentSendId !== null) settleUnsentCommentSend(unsentSendId);
      if (hasPendingPersistedConsoleActionsAhead([actionId])) {
        return commentHoldOffline(descriptor);
      }
      try {
        const comment = await operations.addComment(
          item,
          body,
          actionId,
          timing.openedToActionMs,
          timing.actionRecord,
        );
        removePersistedConsoleAction(actionId, 'delivered');
        setPostedComments((previous) => [...previous, comment]);
        return comment;
      } catch (cause) {
        if (
          isNetworkError(cause) ||
          (cause instanceof ConsoleAttachmentTransientFailureError &&
            cause.rateLimited &&
            body.includes('held-attachment:'))
        ) {
          return commentHoldOffline(descriptor);
        }
        restoreUnsentComment(cause);
        markPersistedSubmitFailed(
          actionId,
          cause instanceof Error ? cause.message : String(cause),
        );
        if (
          cause instanceof ConsoleAttachmentTransientFailureError &&
          cause.rateLimited
        ) {
          markPersistedSubmitRateLimited(
            actionId,
            cause.retryNotBeforeEpochMs ??
              Date.now() + failedSubmitAutoRetryDelayMs(0),
          );
        }
        throw cause;
      }
    },
    [
      item,
      onCommentError,
      onSubmitNetworkFailure,
      operations,
      pjcode,
      recordPendingUploadComment,
      onCommentDraftChange,
      onPendingUploadActionReverted,
    ],
  );
  const handlers: ConsoleOperationHandlers = {
    onReview: (action) => {
      const actionId = generateCommentActionId();
      const prUrl = item.isPr
        ? item.url
        : (detail.relatedPullRequests[0]?.pullRequest.url ??
          item.relatedOpenPullRequestUrls[0] ??
          item.url);
      const reviewComments =
        action === 'request_changes' ? pendingReviewComments : [];
      const renderedHeadSha = detail.commits.at(-1)?.sha;
      const timing = consoleItemActionTiming(item, { action });
      onQueueAction({
        kind: { type: 'review', action },
        item,
        commit: () =>
          operations.reviewPullRequest(
            item,
            prUrl,
            action,
            reviewComments,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
            ...(renderedHeadSha === undefined ? [] : [renderedHeadSha]),
          ),
        offline: [
          withConsoleActionTiming(
            buildReviewOfflinePayload(
              pjcode,
              item,
              prUrl,
              action,
              reviewComments,
              actionId,
              renderedHeadSha,
            ),
            timing,
          ),
        ],
        overlayPatch: { done: true },
      });
    },
    onSetNextActionDate: (action) => {
      const actionId = generateCommentActionId();
      const timing = consoleItemActionTiming(
        item,
        nextActionRecord(action, Date.now()),
      );
      onQueueAction({
        kind: { type: 'next_action_date', action },
        item,
        commit: () =>
          operations.setNextActionDate(
            item,
            action,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        offline: [
          withConsoleActionTiming(
            buildTriageOfflinePayload(pjcode, item, action, { actionId }),
            timing,
          ),
        ],
        overlayPatch: { done: true },
      });
    },
    onSetStory: (option: ConsoleFieldOption) => {
      const actionId = generateCommentActionId();
      const timing = consoleItemActionTiming(item, {
        action: 'set_story',
        value: option.name,
      });
      onQueueAction({
        kind: { type: 'set_story', optionName: option.name },
        item,
        commit: async () => {
          await operations.setStory(
            item,
            option,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
          );
        },
        offline: [
          withConsoleActionTiming(
            buildTriageOfflinePayload(pjcode, item, 'set_story', {
              storyOptionId: option.id,
              actionId,
            }),
            timing,
          ),
        ],
        overlayPatch: {
          done: true,
          story: { id: option.id, name: option.name, color: option.color },
        },
      });
    },
    onSetAgent: (option: ConsoleFieldOption) => {
      const actionId = generateCommentActionId();
      const timing = consoleItemActionTiming(item, {
        action: 'set_agent',
        value: option.name,
      });
      onQueueAction({
        kind: { type: 'set_agent', optionName: option.name },
        item,
        commit: () =>
          operations.setAgent(
            item,
            option,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        offline: [
          withConsoleActionTiming(
            buildTriageOfflinePayload(pjcode, item, 'set_agent', {
              agentOptionId: option.id,
              actionId,
            }),
            timing,
          ),
        ],
        overlayPatch: { done: true },
      });
    },
    onSetStatus: (option: ConsoleFieldOption) => {
      const timing = consoleItemActionTiming(item, {
        action: 'set_status',
        value: option.name,
      });
      onQueueAction({
        kind: { type: 'set_status', optionName: option.name },
        item,
        commit: () =>
          operations.setStatus(
            item,
            option,
            undefined,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        commitWithActionId: (_sentStepCount, actionId) =>
          operations.setStatus(
            item,
            option,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        offline: [
          withConsoleActionTiming(
            buildTriageOfflinePayload(pjcode, item, 'set_status', {
              statusName: option.name,
            }),
            timing,
          ),
        ],
        overlayPatch: {
          done: true,
          status: { name: option.name, color: option.color },
        },
      });
    },
    onSetInTmuxByHuman: (option: ConsoleFieldOption) => {
      const actionId = generateCommentActionId();
      const timing = consoleItemActionTiming(item, {
        action: 'set_status',
        value: option.name,
      });
      onQueueAction({
        kind: { type: 'set_in_tmux_by_human', optionName: option.name },
        item,
        commit: () =>
          operations.setInTmuxByHuman(
            item,
            option,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        offline: [
          withConsoleActionTiming(
            buildIntmuxOfflinePayload(pjcode, item, actionId),
            timing,
          ),
        ],
        overlayPatch: {
          done: true,
          status: { name: option.name, color: option.color },
        },
      });
    },
    onClose: (action) => {
      const actionId = generateCommentActionId();
      const timing = consoleItemActionTiming(item, { action });
      onQueueAction({
        kind: { type: 'close', action },
        item,
        commit: () =>
          operations.closeIssue(
            item,
            action,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        offline: [
          withConsoleActionTiming(
            buildTriageOfflinePayload(pjcode, item, action, { actionId }),
            timing,
          ),
        ],
        overlayPatch: { done: true, closed: true },
      });
    },
    onOkAndAwaitingWorkspace: (option: ConsoleFieldOption) => {
      const timing = consoleItemActionTiming(item, {
        action: 'ok_and_awaiting_workspace',
        value: option.name,
      });
      onQueueAction({
        kind: { type: 'ok_and_awaiting_workspace' },
        item,
        commit: () =>
          operations.okAndMoveToAwaitingWorkspace(
            item,
            option,
            0,
            undefined,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        commitWithActionId: (sentStepCount, actionId) =>
          operations.okAndMoveToAwaitingWorkspace(
            item,
            option,
            sentStepCount,
            actionId,
            timing.openedToActionMs,
            timing.actionRecord,
          ),
        offline: okAndAwaitingWorkspaceOfflinePayloadsBuild(
          pjcode,
          item,
          option,
        ).map((payload) => withConsoleActionTiming(payload, timing)),
        overlayPatch: {
          done: true,
          status: { name: option.name, color: option.color },
        },
      });
    },
    onDeleteAllComments: () => {
      const actionId = generateCommentActionId();
      onQueueAction({
        kind: { type: 'delete_all_comments' },
        item,
        commit: () => operations.deleteAllComments(item, actionId),
        offline: [deleteAllCommentsOfflinePayloadBuild(item, actionId)],
      });
    },
    onDeleteStory: onDeleteStory ?? null,
    onSetDependedIssueUrl: null,
  };

  const issueRename = useCallback(
    (newTitle: string): Promise<void> => {
      const actionId = generateActionId();
      onQueueAction({
        kind: { type: 'issue_rename' },
        item,
        commit: async () => operations.issueRename(item, newTitle, actionId),
        offline: [
          {
            ...itemOfflineBase(item),
            apiPath: ISSUE_RENAME_OPERATION_PATH,
            requestBody: { issueUrl: item.url, newTitle, actionId },
          },
        ],
      });
      return Promise.resolve();
    },
    [item, onQueueAction, operations],
  );

  const toggleBodyCheckbox = useCallback(
    (checkboxIndex: number) => {
      const currentBody = bodyOverride ?? detail.body;
      const newBody = toggleMarkdownCheckboxAtIndex(currentBody, checkboxIndex);
      const newChecked = isMarkdownCheckboxCheckedAtIndex(
        newBody,
        checkboxIndex,
      );
      setBodyOverride(newBody);
      const reconcileToConfirmed = () => {
        const confirmedChecked =
          bodyCheckboxConfirmedRef.current[checkboxIndex] ??
          isMarkdownCheckboxCheckedAtIndex(detail.body, checkboxIndex);
        setBodyOverride((latest) =>
          reconcileCheckboxToConfirmedState(
            latest ?? detail.body,
            checkboxIndex,
            confirmedChecked,
          ),
        );
      };
      operations.issueBodyUpdate?.(item, newBody).then(
        () => {
          bodyCheckboxConfirmedRef.current[checkboxIndex] = newChecked;
          reconcileToConfirmed();
        },
        (cause: unknown) => {
          reconcileToConfirmed();
          console.error('Failed to persist description checkbox toggle', cause);
        },
      );
    },
    [bodyOverride, detail.body, item, operations],
  );

  const toggleCommentCheckbox = useCallback(
    (comment: ConsoleComment, checkboxIndex: number) => {
      const currentBody = commentBodyOverrides[comment.id] ?? comment.body;
      const newBody = toggleMarkdownCheckboxAtIndex(currentBody, checkboxIndex);
      const newChecked = isMarkdownCheckboxCheckedAtIndex(
        newBody,
        checkboxIndex,
      );
      setCommentBodyOverrides((previous) => ({
        ...previous,
        [comment.id]: newBody,
      }));
      const generationKey = `${comment.id}:${checkboxIndex}`;
      const reconcileToConfirmed = () => {
        const confirmedChecked =
          commentCheckboxConfirmedRef.current[generationKey] ??
          isMarkdownCheckboxCheckedAtIndex(comment.body, checkboxIndex);
        setCommentBodyOverrides((previous) => ({
          ...previous,
          [comment.id]: reconcileCheckboxToConfirmedState(
            previous[comment.id] ?? comment.body,
            checkboxIndex,
            confirmedChecked,
          ),
        }));
      };
      operations.issueCommentBodyUpdate?.(item, comment.id, newBody).then(
        () => {
          commentCheckboxConfirmedRef.current[generationKey] = newChecked;
          reconcileToConfirmed();
        },
        (cause: unknown) => {
          reconcileToConfirmed();
          console.error('Failed to persist comment checkbox toggle', cause);
        },
      );
    },
    [commentBodyOverrides, item, operations],
  );

  const awaitingWorkspaceOption =
    statusOptions.find((o) => o.name === AWAITING_WORKSPACE_NAME) ?? null;

  const addCommentAndMoveToAwaitingWorkspace =
    awaitingWorkspaceOption !== null
      ? async (body: string): Promise<ConsoleCommentSubmitResult> => {
          const pressedAtMs = Date.now();
          const unsentSendId = recordPendingUploadComment(body);
          let claimedUploads: ClaimedPendingUploads;
          try {
            claimedUploads = claimPendingUploads(item.projectItemId, body);
          } catch (cause) {
            if (unsentSendId !== null) restoreUnsentCommentSend(unsentSendId);
            notifyCommentError(
              onCommentError,
              'Comment not posted; the typed text was restored to the draft',
              cause,
            );
            throw cause;
          }
          onCommentDraftChange?.('');
          if (unsentSendId !== null) {
            onPendingUploadActionStarted?.(
              { type: 'set_status', optionName: awaitingWorkspaceOption.name },
              {
                done: true,
                status: {
                  name: awaitingWorkspaceOption.name,
                  color: awaitingWorkspaceOption.color,
                },
              },
            );
          }
          const resolvedBody =
            unsentSendId === null
              ? body
              : await claimedUploads.resolve().catch((cause: unknown) => {
                  restoreUnsentCommentSend(unsentSendId);
                  onPendingUploadActionReverted?.();
                  notifyCommentError(
                    onCommentError,
                    `Comment not posted: ${String(cause)}`,
                    cause,
                  );
                  throw cause;
                });
          if (unsentSendId !== null) {
            updateUnsentCommentSendBody(unsentSendId, resolvedBody);
          }
          onCommentDraftChange?.('');
          return await new Promise<ConsoleCommentSubmitResult>(
            (resolve, reject) => {
              let commentPostAssumedAlreadySucceededSoRetryOnlyUpdatesStatus = false;
              const timing = consoleItemActionTiming(item, {
                action: 'comment_and_awaiting_workspace',
                value: awaitingWorkspaceOption.name,
              });
              const rejectWithMessage = (message: string, cause: unknown) => {
                notifyCommentError(onCommentError, message, cause);
                reject(cause);
                throw cause;
              };
              onQueueAction({
                kind: {
                  type: 'set_status',
                  optionName: awaitingWorkspaceOption.name,
                },
                item,
                onPersisted: () => {
                  if (unsentSendId !== null)
                    settleUnsentCommentSend(unsentSendId);
                },
                onPersistenceFailed:
                  unsentSendId === null
                    ? undefined
                    : (cause) => {
                        if (unsentSendId !== null) {
                          restoreUnsentCommentSend(unsentSendId);
                          onPendingUploadActionReverted?.();
                        }
                        notifyCommentError(
                          onCommentError,
                          `Comment not posted: ${String(cause)}`,
                          cause,
                        );
                      },
                commit: async (sentStepCount) => {
                  if (
                    sentStepCount > 0 ||
                    commentPostAssumedAlreadySucceededSoRetryOnlyUpdatesStatus
                  ) {
                    try {
                      await operations.setStatus(
                        item,
                        awaitingWorkspaceOption,
                        undefined,
                      );
                    } catch (cause) {
                      if (isNetworkError(cause)) {
                        throw new ConsoleActionPartiallySentError(1, cause);
                      }
                      rejectWithMessage(
                        `Comment already posted, but retrying the move to Awaiting Workspace status failed: ${String(cause)}`,
                        cause,
                      );
                    }
                    try {
                      await operations.onAfterMoveToAwaitingWorkspace?.();
                    } catch (cause) {
                      const message = `Comment posted and status set to Awaiting Workspace, but a post-success refresh action failed: ${String(cause)}`;
                      notifyCommentError(onCommentError, message, cause);
                    }
                    return;
                  }
                  try {
                    const comment =
                      await operations.addCommentAndMoveToAwaitingWorkspace(
                        item,
                        resolvedBody,
                        awaitingWorkspaceOption,
                        undefined,
                        timing.openedToActionMs,
                        timing.actionRecord,
                      );
                    if (unsentSendId !== null)
                      settleUnsentCommentSend(unsentSendId);
                    setPostedComments((previous) => [...previous, comment]);
                    resolve(comment);
                  } catch (cause) {
                    const isCommentPosted =
                      cause instanceof ConsoleActionPartiallySentError;
                    const unsentRequestFailure = isCommentPosted
                      ? cause.cause
                      : cause;
                    if (
                      isNetworkError(unsentRequestFailure) ||
                      (unsentRequestFailure instanceof
                        ConsoleAttachmentTransientFailureError &&
                        unsentRequestFailure.rateLimited)
                    ) {
                      resolve('held_offline');
                      throw cause;
                    }
                    commentPostAssumedAlreadySucceededSoRetryOnlyUpdatesStatus = true;
                    if (isCommentPosted) {
                      if (unsentSendId !== null)
                        settleUnsentCommentSend(unsentSendId);
                      reject(cause);
                      throw cause;
                    }
                    if (unsentSendId !== null)
                      restoreUnsentCommentSend(unsentSendId);
                    rejectWithMessage(
                      `Comment may already be posted; moving to Awaiting Workspace status failed: ${String(cause)}`,
                      cause,
                    );
                  }
                },
                commitWithActionId: async (sentStepCount, actionId) => {
                  if (sentStepCount > 0) {
                    await operations.setStatus(
                      item,
                      awaitingWorkspaceOption,
                      actionId,
                    );
                    return;
                  }
                  await operations.addCommentAndMoveToAwaitingWorkspace(
                    item,
                    resolvedBody,
                    awaitingWorkspaceOption,
                    actionId,
                    timing.openedToActionMs,
                    timing.actionRecord,
                  );
                  if (unsentSendId !== null)
                    settleUnsentCommentSend(unsentSendId);
                },
                offline: [
                  withConsoleActionTiming(
                    {
                      ...buildTriageOfflinePayload(pjcode, item, 'set_status', {
                        statusName: awaitingWorkspaceOption.name,
                        commentBody: resolvedBody,
                      }),
                      requestBody: withActionPressedAt(
                        {
                          ...buildTriageOfflinePayload(
                            pjcode,
                            item,
                            'set_status',
                            {
                              statusName: awaitingWorkspaceOption.name,
                              commentBody: resolvedBody,
                            },
                          ).requestBody,
                          ...(unsentSendId === null
                            ? {}
                            : { body: resolvedBody }),
                        },
                        pressedAtMs,
                      ),
                      composerDraftBody: resolvedBody,
                    },
                    timing,
                  ),
                ],
                revertAdvance: () => {
                  onCommentDraftChange?.(
                    mergeRestoredCommentDraft(
                      loadCommentDrafts().get(item.projectItemId) ?? '',
                      body,
                    ),
                  );
                  onCommentDraftRestored?.(item.projectItemId);
                },
                overlayPatch: {
                  done: true,
                  status: {
                    name: awaitingWorkspaceOption.name,
                    color: awaitingWorkspaceOption.color,
                  },
                },
                composerDraft: {
                  projectItemId: item.projectItemId,
                  body: resolvedBody,
                },
              });
            },
          );
        }
      : undefined;

  const commentDraftRef = useRef<string>(initialCommentDraft ?? '');
  const firstLoadedCommentCountRef = useRef<{
    itemKey: string;
    count: number | null;
  }>({ itemKey: item.projectItemId, count: null });
  const [showNewCommentNotice, setShowNewCommentNotice] = useState(false);
  const composerKeyRef = useRef<number>(commentDraftRevision ?? 0);
  const previousCommentDraftRevisionRef = useRef(commentDraftRevision);
  const previousInitialCommentDraftRef = useRef(initialCommentDraft ?? '');
  if (commentDraftRevision !== previousCommentDraftRevisionRef.current) {
    const nextInitialCommentDraft = initialCommentDraft ?? '';
    if (
      nextInitialCommentDraft !== previousInitialCommentDraftRef.current &&
      (commentDraftRef.current.trim().length === 0 ||
        (commentDraftRef.current.includes('![uploading ') &&
          !nextInitialCommentDraft.includes('![uploading ')))
    ) {
      commentDraftRef.current = nextInitialCommentDraft;
      composerKeyRef.current = commentDraftRevision ?? 0;
    }
    previousCommentDraftRevisionRef.current = commentDraftRevision;
  }
  previousInitialCommentDraftRef.current = initialCommentDraft ?? '';
  const [isDraftEmpty, setIsDraftEmpty] = useState<boolean>(
    (initialCommentDraft ?? '').trim().length === 0,
  );
  const [isCommentComposerOpen, setIsCommentComposerOpen] =
    useState<boolean>(true);
  const [clearDraftRevision, setClearDraftRevision] = useState(0);

  const handleDraftChange = useCallback(
    (draft: string) => {
      commentDraftRef.current = draft;
      setIsDraftEmpty(draft.trim().length === 0);
      if (draft.trim().length === 0) {
        setShowNewCommentNotice(false);
      }
      onCommentDraftChange?.(draft);
    },
    [onCommentDraftChange],
  );

  useEffect(() => {
    if (firstLoadedCommentCountRef.current.itemKey !== item.projectItemId) {
      firstLoadedCommentCountRef.current = {
        itemKey: item.projectItemId,
        count: null,
      };
      setShowNewCommentNotice(false);
      return;
    }
    if (detail.commentsAreLoading || detail.commentsAreReadingStoredCopy) {
      return;
    }
    const currentCommentCount = detail.comments.length;
    const firstLoadedCommentCount = firstLoadedCommentCountRef.current.count;
    if (firstLoadedCommentCount === null) {
      firstLoadedCommentCountRef.current.count = currentCommentCount;
      return;
    }
    if (
      shouldShowNewCommentNotice(
        firstLoadedCommentCount,
        currentCommentCount,
        commentDraftRef.current,
      )
    ) {
      setShowNewCommentNotice(true);
    }
  }, [
    detail.comments.length,
    detail.commentsAreLoading,
    detail.commentsAreReadingStoredCopy,
    item.projectItemId,
  ]);

  const commentAndClose = async (body: string): Promise<void> => {
    const timing = consoleItemActionTiming(item, {
      action: 'comment_and_close',
    });
    const commentPressedAtMs = Date.now();
    const unsentSendId = recordPendingUploadComment(body);
    let claimedUploads: ClaimedPendingUploads;
    try {
      claimedUploads = claimPendingUploads(item.projectItemId, body);
    } catch (cause) {
      if (unsentSendId !== null) restoreUnsentCommentSend(unsentSendId);
      notifyCommentError(
        onCommentError,
        'Comment not posted; the typed text was restored to the draft',
        cause,
      );
      throw cause;
    }
    onCommentDraftChange?.('');
    setClearDraftRevision((revision) => revision + 1);

    if (unsentSendId !== null) {
      onPendingUploadActionStarted?.(
        { type: 'close', action: 'close' },
        { done: true, closed: true },
      );
    }
    const resolvedBody =
      unsentSendId === null
        ? body
        : await claimedUploads.resolve().catch((cause: unknown) => {
            restoreUnsentCommentSend(unsentSendId);
            onPendingUploadActionReverted?.();
            notifyCommentError(
              onCommentError,
              `Comment not posted: ${String(cause)}`,
              cause,
            );
            throw cause;
          });
    onCommentDraftChange?.('');
    const commentActionId = generateCommentActionId();
    const closeActionId = generateCommentActionId();
    setConsoleActionPressedAt(
      commentActionId,
      new Date(commentPressedAtMs).toISOString(),
    );
    onQueueAction({
      kind: { type: 'close', action: 'close' },
      item,
      onPersisted: () => {
        if (unsentSendId !== null) settleUnsentCommentSend(unsentSendId);
      },
      onPersistenceFailed:
        unsentSendId === null
          ? undefined
          : (cause) => {
              if (unsentSendId !== null) {
                restoreUnsentCommentSend(unsentSendId);
                onPendingUploadActionReverted?.();
              }
              notifyCommentError(
                onCommentError,
                `Comment not posted: ${String(cause)}`,
                cause,
              );
            },
      commit: (sentStepCount) =>
        consoleActionStepsRun(
          [
            async () => {
              let acceptedSendId: string | null = null;
              const unsubscribe = subscribeConsoleActionAccepted((actionId) => {
                if (actionId === commentActionId && acceptedSendId === null) {
                  acceptedSendId = recordUnsentCommentSend(
                    item.projectItemId,
                    resolvedBody,
                  );
                }
              });
              try {
                const comment = await operations.addComment(
                  item,
                  resolvedBody,
                  commentActionId,
                  timing.openedToActionMs,
                  timing.actionRecord,
                );
                if (unsentSendId !== null)
                  settleUnsentCommentSend(unsentSendId);
                if (acceptedSendId !== null)
                  settleUnsentCommentSend(acceptedSendId);
                setPostedComments((previous) => [...previous, comment]);
              } catch (cause) {
                if (unsentSendId !== null)
                  restoreUnsentCommentSend(unsentSendId);
                if (acceptedSendId !== null)
                  restoreUnsentCommentSend(acceptedSendId);
                throw cause;
              } finally {
                unsubscribe();
              }
            },
            () =>
              operations.closeIssue(
                item,
                'close',
                closeActionId,
                undefined,
                undefined,
              ),
          ],
          sentStepCount,
          [commentActionId, closeActionId],
        ),
      offline: [
        withConsoleActionTiming(
          {
            ...withOfflinePayloadPressedAt(
              commentOfflinePayloadBuild(
                pjcode,
                item,
                resolvedBody,
                commentActionId,
              ),
              commentPressedAtMs,
            ),
            composerDraftBody: resolvedBody,
          },
          timing,
        ),
        buildTriageOfflinePayload(pjcode, item, 'close', {
          actionId: closeActionId,
        }),
      ],
      overlayPatch: { done: true, closed: true },
      composerDraft: { projectItemId: item.projectItemId, body: resolvedBody },
    });
  };

  const commentAndCloseWithDraft = async (): Promise<void> => {
    const body = commentDraftRef.current.trim();
    if (body.length === 0) return;
    await commentAndClose(body);
  };

  const confirmedAndClose = async (): Promise<void> => {
    const timing = consoleItemActionTiming(item, {
      action: 'confirmed_and_close',
    });
    const commentActionId = generateCommentActionId();
    const closeActionId = generateCommentActionId();
    const pressedAtMs = Date.now();
    setConsoleActionPressedAt(
      commentActionId,
      new Date(pressedAtMs).toISOString(),
    );
    onQueueAction({
      kind: { type: 'confirmed_and_close' },
      item,
      commit: (sentStepCount) =>
        consoleActionStepsRun(
          [
            async () => {
              await operations.addComment(
                item,
                CONFIRMED_AND_CLOSE_COMMENT_BODY,
                commentActionId,
                timing.openedToActionMs,
                timing.actionRecord,
              );
            },
            () =>
              operations.closeIssue(
                item,
                'close',
                closeActionId,
                undefined,
                undefined,
              ),
          ],
          sentStepCount,
          [commentActionId, closeActionId],
        ),
      offline: [
        withConsoleActionTiming(
          withOfflinePayloadPressedAt(
            commentOfflinePayloadBuild(
              pjcode,
              item,
              CONFIRMED_AND_CLOSE_COMMENT_BODY,
              commentActionId,
            ),
            pressedAtMs,
          ),
          timing,
        ),
        buildTriageOfflinePayload(pjcode, item, 'close', {
          actionId: closeActionId,
        }),
      ],
      overlayPatch: { done: true, closed: true },
    });
  };

  const resolvedStoryName =
    storyName ?? (item.story.trim() !== '' ? item.story : null);
  const storyColorEnum: ConsoleColor | null =
    storyOptionId != null
      ? resolveStoryColorEnum(storyColors, storyOptionId)
      : null;
  const resolvedStoryOptionId = storyOptionId ?? item.storyOptionId ?? null;

  const displayedBody = bodyOverride ?? detail.body;
  const displayedComments = mergePostedComments(
    detail.comments,
    postedComments,
  ).map((comment) =>
    commentBodyOverrides[comment.id] !== undefined
      ? { ...comment, body: commentBodyOverrides[comment.id] }
      : comment,
  );
  const attachmentUrls = [
    ...collectBareAttachmentUrls(displayedBody),
    ...displayedComments.flatMap((comment) =>
      collectBareAttachmentUrls(comment.body),
    ),
  ];
  const mermaidFrameDocument = useMermaidFrameDocument();
  useEffect(
    () =>
      runWhenConsoleForegroundIdle(() => {
        void loadMermaidFrameDocument();
      }),
    [],
  );
  const attachmentKinds = useAttachmentKinds(
    [...new Set(attachmentUrls)],
    item.url,
  );
  useConsoleOpenedItemMediaRecord(item.url);
  const currentNextActionDate =
    item.nextActionDate === null ? null : item.nextActionDate.slice(0, 10);
  const appliedReactivationTriggerOverlay =
    savedReactivationTriggerOverlay !== null &&
    savedReactivationTriggerOverlay.itemUrl === item.url &&
    savedReactivationTriggerOverlay.base.nextActionDate ===
      currentNextActionDate &&
    savedReactivationTriggerOverlay.base.nextActionHour ===
      item.nextActionHour &&
    savedReactivationTriggerOverlay.base.dependedIssueUrls.length ===
      item.dependedIssueUrls.length &&
    savedReactivationTriggerOverlay.base.dependedIssueUrls.every(
      (url, index) => url === item.dependedIssueUrls[index],
    )
      ? savedReactivationTriggerOverlay
      : null;
  useEffect(() => {
    if (
      savedReactivationTriggerOverlay !== null &&
      appliedReactivationTriggerOverlay === null
    ) {
      setSavedReactivationTriggerOverlay(null);
    }
  }, [appliedReactivationTriggerOverlay, savedReactivationTriggerOverlay]);
  const currentReactivationTrigger =
    appliedReactivationTriggerOverlay !== null
      ? appliedReactivationTriggerOverlay.value
      : {
          dependedIssueUrls: item.dependedIssueUrls,
          nextActionDate: currentNextActionDate,
          nextActionHour: item.nextActionHour,
        };

  const saveReactivationTrigger = (draft: ReactivationTriggerValue): void => {
    const planned = reactivationTriggerSaveSteps(
      currentReactivationTrigger,
      draft,
    ).map((step) => {
      if (step.type === 'depended_issue_urls') {
        const actionId = generateActionId();
        const dependedIssueUrl = step.dependedIssueUrls.join(',');
        return {
          offline: buildSetDependedIssueUrlOfflinePayload(
            pjcode,
            item,
            dependedIssueUrl,
            actionId,
          ),
          run: () =>
            operations.replaceDependedIssueUrl(
              item,
              dependedIssueUrl,
              undefined,
              undefined,
              actionId,
            ),
        };
      }
      const actionId = generateActionId();
      if (step.type === 'next_action_date') {
        const nextActionDate = step.nextActionDate ?? '';
        return {
          offline: buildTriageOfflinePayload(
            pjcode,
            item,
            'set_next_action_date',
            { nextActionDate, actionId },
          ),
          run: () =>
            operations.setNextActionDateValue(item, nextActionDate, actionId),
        };
      }
      return {
        offline: buildTriageOfflinePayload(
          pjcode,
          item,
          'set_next_action_hour',
          { nextActionHour: step.nextActionHour, actionId },
        ),
        run: () =>
          operations.setNextActionHourValue(
            item,
            step.nextActionHour,
            actionId,
          ),
      };
    });
    setIsReactivationTriggerOpen(false);
    if (planned.length === 0) {
      return;
    }
    setSavedReactivationTriggerOverlay({
      itemUrl: item.url,
      value: draft,
      base: {
        dependedIssueUrls: item.dependedIssueUrls,
        nextActionDate: currentNextActionDate,
        nextActionHour: item.nextActionHour,
      },
    });
    setSavedReactivationTriggerMessage(
      formatReactivationTriggerSavedMessage(draft),
    );
    setSavedReactivationTriggerMessageId((current) => current + 1);
    onQueueAction({
      kind: { type: 'reactivation_trigger' },
      item,
      commit: async (sentStepCount) => {
        try {
          await consoleActionStepsRun(
            planned.map((step) => step.run),
            sentStepCount,
            planned.map((step) => String(step.offline.requestBody.actionId)),
          );
        } catch (caught: unknown) {
          if (
            !isHeldOfflineCommitFailure(caught, sentStepCount, planned.length)
          ) {
            setSavedReactivationTriggerOverlay(null);
          }
          throw caught;
        }
      },
      offline: planned.map((step) => step.offline),
      skipAdvance: true,
      onUncommitted: (outcome) => {
        if (outcome.status !== 'held_offline') {
          setSavedReactivationTriggerOverlay(null);
        }
      },
    });
  };

  const displayItem =
    appliedReactivationTriggerOverlay !== null
      ? {
          ...item,
          dependedIssueUrls: [
            ...appliedReactivationTriggerOverlay.value.dependedIssueUrls,
          ],
          nextActionDate:
            appliedReactivationTriggerOverlay.value.nextActionDate === null
              ? null
              : `${appliedReactivationTriggerOverlay.value.nextActionDate}T00:00:00.000Z`,
          nextActionHour:
            appliedReactivationTriggerOverlay.value.nextActionHour,
        }
      : item;
  const renderReferenceLink = useCallback(
    (href: string, fallbackText: string) => (
      <ConsoleReferenceLinkContainer
        cache={caches.state}
        href={href}
        fallbackText={
          appliedReactivationTriggerOverlay?.value.dependedIssueUrls.includes(
            href,
          )
            ? href
            : fallbackText
        }
      />
    ),
    [appliedReactivationTriggerOverlay, caches.state],
  );

  return (
    <>
      <ConsoleItemDetail
        item={displayItem}
        storyName={resolvedStoryName}
        storyColorEnum={storyColorEnum}
        overlayStatus={overlayStatus}
        statusOptions={statusOptions}
        state={detail.state}
        stateError={detail.stateError}
        body={displayedBody}
        bodyIsLoading={detail.bodyIsLoading}
        bodyIsReadingStoredCopy={detail.bodyIsReadingStoredCopy}
        bodyError={detail.bodyError}
        comments={displayedComments}
        commentsAreLoading={detail.commentsAreLoading}
        commentsAreReadingStoredCopy={detail.commentsAreReadingStoredCopy}
        commentsError={detail.commentsError}
        crossReferences={detail.crossReferences}
        crossReferencesError={detail.crossReferencesError}
        files={detail.files}
        filesAreLoading={detail.filesAreLoading}
        filesError={detail.filesError}
        commits={detail.commits}
        commitsAreLoading={detail.commitsAreLoading}
        commitsError={detail.commitsError}
        pullRequestStatus={detail.pullRequestStatus}
        pullRequestStatusError={detail.pullRequestStatusError}
        relatedPullRequests={detail.relatedPullRequests}
        relatedPullRequestsError={detail.relatedPullRequestsError}
        unconfirmedSections={detail.unconfirmedSections}
        consoleOnline={consoleOnline}
        now={now}
        buildImageProxyUrl={resolveImageProxyUrl}
        itemUrl={item.url}
        renderReferenceLink={renderReferenceLink}
        onAddInlineComment={addInlineComment}
        onTitleRename={issueRename}
        onBodyCheckboxToggle={toggleBodyCheckbox}
        onCommentCheckboxToggle={toggleCommentCheckbox}
        commentFoldSettings={commentFoldSettings}
        storyEntries={storyEntries}
        agentOptions={agentOptions}
        onCreateIssueFromComment={onCreateIssueFromComment}
        createTaskBridge={createTaskBridge}
        attachmentKinds={attachmentKinds}
        mermaidFrameDocument={mermaidFrameDocument}
        commentComposer={
          <ConsoleCommentComposer
            key={composerKeyRef.current}
            initiallyOpen
            statusResetRevision={commentDraftRevision}
            initialDraft={commentDraftRef.current}
            onSubmit={addComment}
            onDraftChange={handleDraftChange}
            onOkAndAwaitingWorkspace={
              awaitingWorkspaceOption !== null
                ? () =>
                    handlers.onOkAndAwaitingWorkspace(awaitingWorkspaceOption)
                : undefined
            }
            onSubmitAndMoveToAwaitingWorkspace={
              addCommentAndMoveToAwaitingWorkspace
            }
            onUploadFile={
              onUploadFile ??
              ((files) => {
                const upload = operations.uploadAttachment(item, files);
                const releasePendingUploads = registerPendingUploadBatch(
                  item.projectItemId,
                  (Array.isArray(files) ? files : [files]).map(
                    (file) => file.name,
                  ),
                  upload,
                );
                void upload.then(releasePendingUploads, releasePendingUploads);
                return upload;
              })
            }
            onRetryHeldUpload={onRetryHeldUpload}
            onOpenChange={setIsCommentComposerOpen}
            clearDraftRevision={clearDraftRevision}
            newCommentNotice={showNewCommentNotice && !isDraftEmpty}
          />
        }
        operationBar={
          <ConsoleOperationMenu
            tab={tab}
            item={displayItem}
            hasPullRequest={hasPullRequest}
            rejectEnabled={pendingReviewComments.length > 0}
            statusOptions={statusOptions}
            storyOptions={storyOptions}
            currentStoryName={resolvedStoryName}
            currentStoryOptionId={resolvedStoryOptionId}
            agentOptions={agentOptions}
            currentAgentName={item.agent}
            currentAgentOptionId={item.agentOptionId ?? null}
            handlers={handlers}
            storyNameForDeletion={storyNameForDeletion}
            onCommentAndClose={commentAndCloseWithDraft}
            onOkAndClose={confirmedAndClose}
            isDraftEmpty={isDraftEmpty}
            isVisible={isCommentComposerOpen}
            onOpenReactivationTrigger={() => {
              setIsReactivationTriggerOpen(true);
            }}
          />
        }
      />
      <ConsoleReactivationTriggerModalDialog
        isOpen={isReactivationTriggerOpen}
        current={currentReactivationTrigger}
        onSave={saveReactivationTrigger}
        onCancel={() => {
          setIsReactivationTriggerOpen(false);
        }}
      />
      {savedReactivationTriggerMessage !== null && (
        <ConsoleSavedNoticeToast
          key={savedReactivationTriggerMessageId}
          message={savedReactivationTriggerMessage}
          onDismiss={() => setSavedReactivationTriggerMessage(null)}
        />
      )}
    </>
  );
};
