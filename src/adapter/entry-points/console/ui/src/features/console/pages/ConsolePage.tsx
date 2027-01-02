import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { consoleTimerLandedTabAdvanceDecide } from '../../../../../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';
import {
  insertUploadPlaceholder,
  removePlaceholder,
  replacePlaceholderWithMarkdown,
} from '../components/detail/ConsoleCommentComposer';
import { ConsoleProjectSettingsModalScreen } from '../components/layout/ConsoleProjectSettingsModalScreen';
import { ConsoleProjectTimerBar } from '../components/layout/ConsoleProjectTimerBar';
import { ConsoleTabList } from '../components/layout/ConsoleTabList';
import { ConsoleTimerSettingsModalDialog } from '../components/layout/ConsoleTimerSettingsModalDialog';
import {
  type IssueCreateDraft,
  IssueCreateModalDialog,
  type IssueCreateParams,
} from '../components/layout/IssueCreateModalDialog';
import { ConsoleItemList } from '../components/list/ConsoleItemList';
import { ConsolePrsAgentFilter } from '../components/list/ConsolePrsAgentFilter';
import { ConsoleQueuedList } from '../components/list/ConsoleQueuedList';
import { ConsoleStoryReorderableList } from '../components/list/ConsoleStoryReorderableList';
import { ConsoleActionToastStack } from '../components/operations/ConsoleActionToastStack';
import { ConsoleCreatedTaskUrlToastStack } from '../components/operations/ConsoleCreatedTaskUrlToastStack';
import {
  ConsoleOfflineSubmitBar,
  type ConsoleOfflineSubmitBarItem,
  formatConsoleOfflineSubmitLabel,
  resolveConsoleOfflineSubmitBarState,
} from '../components/operations/ConsoleOfflineSubmitBar';
import { ConsoleUnwrittenOperationsBar } from '../components/operations/ConsoleUnwrittenOperationsBar';
import {
  CREATE_TASK_WITH_ATTACHMENTS_PATH,
  discardHeldAttachmentsUnlessReferenced,
  loadUnsettledConsoleActions,
  setAttachmentTaskDeliverer,
  subscribeConsoleActionDelivered,
  subscribeConsoleActionQueueChanged,
  subscribeConsolePersistedSubmitFailure,
  updatePersistedRequestBody,
  whenConsoleActionQueueHydrated,
} from '../hooks/consoleActionDelivery';
import {
  heldRetryFailureJson,
  heldRetryTimeFor,
  uploadOrHoldAttachments,
} from '../hooks/heldAttachments';
import {
  type ConsoleOfflinePayload,
  type ConsoleOfflineQueuedAction,
  isHeldOfflineCommitFailure,
  useConsoleActionQueue,
} from '../hooks/useConsoleActionQueue';
import { useConsoleAutomaticProjectNavigation } from '../hooks/useConsoleAutomaticProjectNavigation';
import { useConsoleAwaitingOwnerListVisibilitySettings } from '../hooks/useConsoleAwaitingOwnerListVisibilitySettings';
import { useConsoleBackgroundTabRefresh } from '../hooks/useConsoleBackgroundTabRefresh';
import { useConsoleCaches } from '../hooks/useConsoleCaches';
import { useConsoleCommentFoldSettings } from '../hooks/useConsoleCommentFoldSettings';
import { useConsoleCreatedTaskUrls } from '../hooks/useConsoleCreatedTaskUrls';
import { useConsoleDetailPrefetch } from '../hooks/useConsoleDetailPrefetch';
import { useConsoleExplicitProjectSelection } from '../hooks/useConsoleExplicitProjectSelection';
import { useConsoleImageProtection } from '../hooks/useConsoleImageProtection';
import {
  parseTabFromPath,
  useConsoleNavigation,
} from '../hooks/useConsoleNavigation';
import {
  generateActionId,
  useConsoleOperations,
} from '../hooks/useConsoleOperations';
import { useConsoleOverlay } from '../hooks/useConsoleOverlay';
import { useConsolePjcode } from '../hooks/useConsolePjcode';
import { useConsoleProjectList } from '../hooks/useConsoleProjectList';
import { useConsoleProjectSelectHandler } from '../hooks/useConsoleProjectSelectHandler';
import { useConsoleProjectSettings } from '../hooks/useConsoleProjectSettings';
import { useConsoleProjectTimer } from '../hooks/useConsoleProjectTimer';
import { useConsoleSwipeNavigation } from '../hooks/useConsoleSwipeNavigation';
import {
  type ConsoleTabSnapshot,
  fetchConsoleProjectCreateOptions,
  isConsoleActiveTabLoading,
  useConsoleTabData,
} from '../hooks/useConsoleTabData';
import { useConsoleTabSelectHandler } from '../hooks/useConsoleTabSelectHandler';
import { useConsoleTimerFirstItemAutoOpen } from '../hooks/useConsoleTimerFirstItemAutoOpen';
import { useConsoleTimerSettings } from '../hooks/useConsoleTimerSettings';
import { useConsoleUnwrittenOperations } from '../hooks/useConsoleUnwrittenOperations';
import {
  AttachmentFilesMissingError,
  attachmentBlobStore,
} from '../lib/attachmentBlobStore';
import {
  ADD_STORY_OPERATION_PATH,
  attachmentMarkdownFromResult,
  ConsoleAttachmentPermanentFailureError,
  ConsoleAttachmentTransientFailureError,
  ConsoleNetworkError,
  ConsoleOperationRejectedError,
  CREATE_ISSUE_OPERATION_PATH,
  DELETE_STORY_OPERATION_PATH,
  encodeAttachmentContent,
  postConsoleAttachment,
  postConsoleComment,
  postConsoleCreateIssue,
  postConsoleOperation,
  REORDER_STORY_OPERATION_PATH,
  SORT_STORIES_BY_COLOR_OPERATION_PATH,
  STORY_COLOR_OPERATION_PATH,
  STORY_RENAME_OPERATION_PATH,
  subscribeConsoleActionAccepted,
  UPDATE_STORY_DESCRIPTION_PATH,
} from '../lib/consoleApi';
import {
  buildBoardImageGroups,
  buildBoardItemUrls,
} from '../lib/consoleImagePrefetch';
import { warmStoredPendingConsoleItemVideos } from '../lib/consoleItemDetailPrefetch';
import { removeConsoleOpenedItemMediaPreview } from '../lib/consoleOpenedItemMediaPreview';
import { consoleReloadGate } from '../lib/consoleReloadGate';
import { CONSOLE_TAB_REFRESH_INTERVAL_MS } from '../lib/consoleTimings';
import {
  isServerVersionSkewed,
  isVersionReloadBlocked,
  type PendingCreateTaskInput,
  removePendingCreateTask,
  resumePendingCreateTask,
  savePendingCreateTask,
} from '../lib/consoleVersionSkew';
import { createIssueWithRetry } from '../lib/createIssueWithRetry';
import {
  clearHeldAttachmentRetryTime,
  loadHeldAttachmentRetryTime,
  saveHeldAttachmentRetryTime,
} from '../lib/heldAttachmentRetryStorage';
import { navigatePush, navigateReplaceState } from '../lib/navigation';
import {
  registerPendingUploadBatch,
  uploadingPlaceholderFor,
} from '../lib/pendingUploads';
import {
  actionAdvances,
  actionToastColor,
  type ConsoleActionKind,
  formatActionToast,
} from '../logic/actionToast';
import {
  loadCommentDrafts,
  restoreCommentDraftInStorage,
  saveCommentDrafts,
} from '../logic/commentDraftStorage';
import { publishConsoleCreatedTaskUrl } from '../logic/consoleCreatedTaskUrl';
import {
  publishConsoleCreateTaskDelivered,
  subscribeConsoleCreateTaskDelivered,
} from '../logic/consoleCreateTaskDelivered';
import { isDependedIssueSubmissionAction } from '../logic/consoleDependedIssueSubmission';
import { prefetchConsoleProjectSettings } from '../logic/consoleProjectSettings';
import { consoleStoryEntriesWithClosedOverlay } from '../logic/consoleStoryClosedOverlay';
import {
  CONSOLE_STORY_HIDE_ARCHIVED_STORAGE_KEY,
  readConsoleStoryHideArchivedPreference,
} from '../logic/consoleStoryHideArchivedPreference';
import { buildConsoleStoryRenderEntries } from '../logic/consoleStoryHideFilters';
import {
  type ConsoleStoryPendingMove,
  consoleStoryEntriesWithPendingMoves,
  consoleStorySetAtMsRead,
  moveTaskToStory,
} from '../logic/consoleStoryPendingMoves';
import {
  type ConsoleStoryRowField,
  formatShownConsoleStoryRowFieldsIntoSearch,
  hiddenConsoleStoryRowFields,
  parseShownConsoleStoryRowFieldsFromSearch,
  toggleConsoleStoryRowField,
} from '../logic/consoleStoryRowFields';
import {
  readConsoleStorySearchQueryFromSearch,
  writeConsoleStorySearchQueryIntoSearch,
} from '../logic/consoleStorySearch';
import {
  displayedConsoleStoryStatusSelection,
  formatConsoleStoryStatusSelectionIntoSearch,
  hasLegacyConsoleStoryStatusSelection,
  isConsoleStoryDoneShown,
  migrateLegacyConsoleStoryStatusSelection,
  normalizeConsoleStoryStatusSelection,
  parseConsoleStoryStatusSelectionFromSearch,
  readConsoleStoryStatusSelection,
  removeConsoleStoryStatusSelectionFromSearch,
  resolveEffectiveConsoleStoryStatusSelection,
  writeConsoleStoryStatusSelection,
} from '../logic/consoleStoryStatusSelection';
import {
  parseDependedIssueUrlsInput,
  patchTaskInStories,
} from '../logic/consoleStoryTaskPatch';
import {
  applyConsoleStoryWrite,
  type ConsoleStoryWrite,
} from '../logic/consoleStoryWrite';
import { consoleStoryEntriesFromWriteResult } from '../logic/consoleStoryWriteResult';
import type {
  ConsoleCommentCreateTaskRestore,
  ConsoleCreateTaskBridge,
  ConsoleCreateTaskDialogSnapshot,
  ConsoleCreateTaskDraft,
} from '../logic/createTaskProject';
import { resolveCreateTaskDialogOptions } from '../logic/createTaskProject';
import {
  buildConsoleListRows,
  resolveItemStory,
  resolveItemStoryOptionId,
} from '../logic/grouping';
import {
  nextPendingKeyAfter,
  nextPendingKeyBrowse,
  previousPendingKeyBefore,
} from '../logic/navigation';
import {
  type ActiveTabListState,
  openTaskKeyResolve,
} from '../logic/openTaskKeyResolve';
import {
  computeEffectiveOverlay,
  countPendingItems,
  filterPendingItems,
  overlayKeyForItem,
  overlayStatusSinceSnapshot,
} from '../logic/overlay';
import type { ConsoleSwipeDirection } from '../logic/swipe';
import { findNextNonEmptyTabToRight } from '../logic/tabAdvance';
import { findNextPjcodeWithMinutes } from '../logic/timerSettings';
import type {
  ConsoleColor,
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleOverlayStatus,
  ConsoleStoryEntry,
  ConsoleTabName,
} from '../logic/types';
import { CONSOLE_TABS } from '../logic/types';
import { recoverUnsentCommentSends } from '../logic/unsentCommentSendStorage';
import {
  buildSetDependedIssueUrlOfflinePayload,
  buildTriageOfflinePayload,
  ConsoleItemDetailContainer,
  type ConsoleQueueActionInput,
  okAndAwaitingWorkspaceOfflinePayloadsBuild,
} from './ConsoleItemDetailContainer';

const emptyCounts = (): Record<ConsoleTabName, number> => {
  const result = {} as Record<ConsoleTabName, number>;
  for (const tab of CONSOLE_TABS) {
    result[tab.name] = 0;
  }
  return result;
};

const OVERLAY_NAMESPACE_FALLBACK = 'console';

type ConsoleNavigationPosition = {
  pjcode: string | null;
  tab: ConsoleTabName;
  itemKey: string | null;
};

type ConsoleDependedIssueSubmission = {
  actedKey: string;
  tabAtSubmission: ConsoleTabName;
  positionAfterSwitch: ConsoleNavigationPosition;
};

const isSameNavigationPosition = (
  left: ConsoleNavigationPosition,
  right: ConsoleNavigationPosition,
): boolean =>
  left.pjcode === right.pjcode &&
  left.tab === right.tab &&
  left.itemKey === right.itemKey;

type AttachmentProgressSnapshot = {
  issueUrl: string | null;
  uploaded: Record<string, string>;
  commented: string[];
  postCreationStepsIncomplete?: boolean;
  permanentFailures: Record<string, string>;
};

const progressSnapshotOf = (
  progress: AttachmentSubmissionProgress,
): AttachmentProgressSnapshot => ({
  issueUrl: progress.issueUrl,
  uploaded: Object.fromEntries(progress.uploadedMarkdownByFileName),
  commented: Array.from(progress.commentedFileNames),
  postCreationStepsIncomplete: progress.postCreationStepsIncomplete === true,
  permanentFailures: Object.fromEntries(progress.permanentFailureByFileName),
});

export const persistAttachmentProgress = (
  actionId: string,
  progress: AttachmentSubmissionProgress,
): void => {
  progress.onProgress = (current) => {
    updatePersistedRequestBody(actionId, {
      progress: progressSnapshotOf(current),
    });
  };
};

const progressFromSnapshot = (
  actionId: string,
  value: unknown,
): AttachmentSubmissionProgress => {
  const snapshot = (value ?? {}) as Partial<AttachmentProgressSnapshot>;
  return {
    actionId,
    issueUrl: typeof snapshot.issueUrl === 'string' ? snapshot.issueUrl : null,
    uploadedMarkdownByFileName: new Map(
      Object.entries(snapshot.uploaded ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
    ...(snapshot.postCreationStepsIncomplete === true
      ? { postCreationStepsIncomplete: true }
      : {}),
    permanentFailureByFileName: new Map(
      Object.entries(snapshot.permanentFailures ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
    commentedFileNames: new Set(
      Array.isArray(snapshot.commented)
        ? snapshot.commented.filter((name) => typeof name === 'string')
        : [],
    ),
  };
};

export const replayCreateTaskWithAttachments = async (
  action: ConsoleOfflineQueuedAction,
): Promise<void> => {
  const body = action.requestBody;
  const count =
    typeof body.attachmentCount === 'number' ? body.attachmentCount : 0;
  const files = await attachmentBlobStore.loadAttachments(action.id, count);
  const progress = progressFromSnapshot(action.id, body.progress);
  progress.enqueuedAtMs = action.enqueuedAt;
  persistAttachmentProgress(action.id, progress);
  const notices: string[] = [];
  await createIssueWithAttachments(
    String(body.pjcode),
    String(body.nameWithOwner),
    {
      title: String(body.title),
      storyName: typeof body.storyName === 'string' ? body.storyName : null,
      agentOptionId:
        typeof body.agentOptionId === 'string' ? body.agentOptionId : null,
      body: typeof body.body === 'string' ? body.body : null,
      files,
    },
    progress,
    (notice) => {
      notices.push(notice.message);
    },
  );
  if (notices.length > 0) {
    throw attachmentSubmissionError(notices, progress);
  }
};

setAttachmentTaskDeliverer(replayCreateTaskWithAttachments);

const hasPendingAttachmentWork = (
  notices: string[],
  progress: AttachmentSubmissionProgress,
): boolean =>
  notices.length > 0 || progress.postCreationStepsIncomplete === true;

const attachmentSubmissionError = (
  notices: string[],
  progress: AttachmentSubmissionProgress,
): Error => {
  const message =
    notices.length > 0
      ? notices.join(' ')
      : 'The task was created, but some attachments were not added. Retry to add them.';
  if (progress.permanentFailuresOnly === true) {
    return new ConsoleAttachmentPermanentFailureError(message);
  }
  if (progress.networkFailed === true) {
    return new ConsoleNetworkError(message);
  }
  if (
    progress.postCreationStepsIncomplete === true ||
    progress.commentPostFailed === true
  ) {
    return new Error(message);
  }
  return new ConsoleAttachmentTransientFailureError(message, {
    rateLimited: progress.attachmentRateLimited === true,
    retryNotBeforeEpochMs: progress.attachmentRetryNotBeforeEpochMs ?? null,
    hasPermanentFailure: progress.permanentFailureByFileName.size > 0,
  });
};

export const createTaskOfflinePayloads = (
  pjcode: string,
  nameWithOwner: string,
  params: IssueCreateParams,
  actionId: string,
): ConsoleOfflinePayload[] => [
  {
    itemUrl: `https://github.com/${nameWithOwner}`,
    projectItemId: '',
    itemNumber: 0,
    itemTitle: null,
    repo: nameWithOwner,
    nameWithOwner,
    isPr: false,
    apiPath:
      params.files.length === 0
        ? CREATE_ISSUE_OPERATION_PATH
        : CREATE_TASK_WITH_ATTACHMENTS_PATH,
    requestBody: {
      pjcode,
      title: params.title,
      storyName: params.storyName ?? '',
      nameWithOwner,
      agentOptionId: params.agentOptionId ?? null,
      body: params.body ?? null,
      actionId,
      ...(params.files.length === 0
        ? {}
        : { attachmentCount: params.files.length }),
    },
  },
];

export type AttachmentSubmissionProgress = {
  actionId?: string;
  enqueuedAtMs?: number;
  issueUrl: string | null;
  postCreationStepsIncomplete?: boolean;
  uploadedMarkdownByFileName: Map<string, string>;
  commentedFileNames: Set<string>;
  permanentFailureByFileName: Map<string, string>;
  permanentFailuresOnly?: boolean;
  networkFailed?: boolean;
  attachmentRateLimited?: boolean;
  commentPostFailed?: boolean;
  attachmentRetryNotBeforeEpochMs?: number;
  onProgress?: (progress: AttachmentSubmissionProgress) => void;
};

const resumedProgress = (
  input: PendingCreateTaskInput,
): AttachmentSubmissionProgress => {
  const progress = createEmptyAttachmentSubmissionProgress();
  if (input.actionId !== undefined) progress.actionId = input.actionId;
  return progress;
};

export const createEmptyAttachmentSubmissionProgress =
  (): AttachmentSubmissionProgress => ({
    actionId: generateActionId(),
    issueUrl: null,
    uploadedMarkdownByFileName: new Map(),
    commentedFileNames: new Set(),
    permanentFailureByFileName: new Map(),
  });

export type CreateIssueNotice = {
  issueUrl: string;
  message: string;
  displayMessage: string;
  retriedAutomatically: boolean;
};

export class TaskCreationUnconfirmedError extends Error {}

export const buildCreatedWithAttachmentFailureMessage = (
  issueUrl: string,
  failedAttachments: { fileName: string; reason: string }[],
  commentPostError: string | null,
  permanentFailures: { fileName: string; reason: string }[] = [],
): string => {
  const sentences: string[] = [];
  if (failedAttachments.length > 0) {
    sentences.push(
      `${failedAttachments.length} file(s) failed to upload and will be retried automatically until they are delivered: ${failedAttachments
        .map(({ fileName, reason }) => `${fileName} (${reason})`)
        .join(', ')}.`,
    );
  }
  if (permanentFailures.length > 0) {
    sentences.push(
      `${permanentFailures.length} file(s) could not be attached and will not be retried; attach them again to the task: ${permanentFailures
        .map(({ fileName, reason }) => `${fileName} (${reason})`)
        .join(', ')}.`,
    );
  }
  if (commentPostError !== null) {
    sentences.push(`The summary comment failed to post: ${commentPostError}.`);
  }
  return `Task ${issueUrl} was created. ${sentences.join(' ')}`;
};

export const buildCreatedWithIncompleteStepMessage = (
  issueUrl: string,
  failedStep: string,
  reason: string,
): string =>
  `Task ${issueUrl} was created, but ${failedStep} did not complete: ${reason}`;

export const attachmentSubmissionParamsChanged = (
  previous: IssueCreateParams,
  current: IssueCreateParams,
): boolean =>
  previous.title !== current.title ||
  previous.body !== current.body ||
  previous.storyName !== current.storyName ||
  previous.agentOptionId !== current.agentOptionId;

const isTransportFailure = (cause: unknown): boolean =>
  cause instanceof TypeError || cause instanceof ConsoleNetworkError;

// One create per action id is in flight at a time. The live submit and the
// persisted replay of the same action share it, so the server gets one request.
const inFlightAttachmentCreates = new Map<string, Promise<void>>();

export const createIssueWithAttachments = (
  pjcode: string,
  nameWithOwner: string,
  params: IssueCreateParams,
  progress: AttachmentSubmissionProgress,
  onNotice?: (notice: CreateIssueNotice) => void,
  deps?: Parameters<typeof sendIssueWithAttachments>[5],
): Promise<void> => {
  const actionId = progress.actionId ?? generateActionId();
  progress.actionId = actionId;
  const inFlight = inFlightAttachmentCreates.get(actionId);
  if (inFlight !== undefined) return inFlight;
  const send = sendIssueWithAttachments(
    pjcode,
    nameWithOwner,
    params,
    progress,
    onNotice,
    deps,
  );
  inFlightAttachmentCreates.set(actionId, send);
  const release = (): void => {
    if (inFlightAttachmentCreates.get(actionId) === send) {
      inFlightAttachmentCreates.delete(actionId);
    }
  };
  send.then(release, release);
  return send;
};

const sendIssueWithAttachments = async (
  pjcode: string,
  nameWithOwner: string,
  { title, storyName, agentOptionId, body, files }: IssueCreateParams,
  progress: AttachmentSubmissionProgress,
  onNotice?: (notice: CreateIssueNotice) => void,
  deps: {
    bundleVersion: string;
    reloadPage: (serverVersion: string) => boolean;
    storage: Storage;
  } = {
    bundleVersion: __CONSOLE_BUNDLE_VERSION__,
    reloadPage: (serverVersion) => {
      if (
        isVersionReloadBlocked(
          window.sessionStorage,
          __CONSOLE_BUNDLE_VERSION__,
          serverVersion,
        )
      ) {
        console.error(
          `Console version mismatch persists for ${__CONSOLE_BUNDLE_VERSION__}->${serverVersion}`,
        );
        return false;
      }
      consoleReloadGate.requestReload(serverVersion);
      return true;
    },
    storage: window.localStorage,
  },
): Promise<void> => {
  const releaseBusy = consoleReloadGate.beginBusy();
  try {
    const actionId = progress.actionId ?? generateActionId();
    progress.actionId = actionId;
    let issueUrl = progress.issueUrl;
    if (issueUrl === null || progress.postCreationStepsIncomplete === true) {
      let lastHttpStatus: number | null = null;
      let lastServerVersion: string | null = null;
      const outcome = await createIssueWithRetry(
        async (request) => {
          const response = await postConsoleCreateIssue(
            progress.enqueuedAtMs === undefined
              ? request
              : {
                  ...request,
                  enqueuedAgeMs: Date.now() - progress.enqueuedAtMs,
                },
          );
          if (typeof response === 'string') {
            lastHttpStatus = 200;
            lastServerVersion = null;
            return { httpStatus: 200, body: { ok: true, issueUrl: response } };
          }
          lastHttpStatus = response.httpStatus;
          lastServerVersion = response.serverVersion ?? null;
          return { httpStatus: response.httpStatus, body: response.body };
        },
        {
          pjcode,
          title,
          storyName: storyName ?? '',
          nameWithOwner,
          actionId,
          agentOptionId: agentOptionId ?? null,
          body: body ?? null,
        },
      );
      if (outcome.kind === 'notCreated') {
        if (
          lastHttpStatus !== null &&
          lastHttpStatus >= 400 &&
          lastHttpStatus < 500 &&
          lastServerVersion !== null &&
          isServerVersionSkewed(lastServerVersion, deps.bundleVersion)
        ) {
          if (files.length === 0) {
            savePendingCreateTask(deps.storage, {
              actionId,
              pjcode,
              nameWithOwner,
              title,
              storyName: storyName ?? '',
              agentOptionId: agentOptionId ?? null,
              body: body ?? null,
            });
            const reloaded = deps.reloadPage(lastServerVersion);
            if (!reloaded) {
              removePendingCreateTask(deps.storage);
              throw new Error(
                'The console was updated and this page already reloaded for this version. Reload the page, then create the task again.',
              );
            }
            return;
          }
          throw new Error(
            'The console was updated. Reload the page, re-add attachments, and create the task again.',
          );
        }
        console.error(
          'createIssueWithAttachments: failed to create issue',
          outcome.reason,
        );
        throw new ConsoleOperationRejectedError(
          /rate limit/i.test(outcome.reason)
            ? outcome.reason
            : 'Failed to create the task. Please try again.',
          null,
          lastHttpStatus,
        );
      }
      if (outcome.kind === 'unconfirmed') {
        console.error(
          'createIssueWithAttachments: creation state was unconfirmed',
          outcome.reason,
        );
        if (outcome.transport === true) {
          throw new ConsoleNetworkError(outcome.reason);
        }
        if (outcome.listingUnavailable === true) {
          throw new TaskCreationUnconfirmedError(
            'GitHub could not be reached to confirm whether the task was created. Pressing Create again with the same title and settings will not create a second issue.',
          );
        }
        throw new TaskCreationUnconfirmedError(
          'The task creation could not be confirmed; it may already exist on the board.',
        );
      }
      if (outcome.kind === 'queued') {
        throw new ConsoleOperationRejectedError(
          'GitHub API rate limit exceeded',
          null,
          200,
        );
      }
      issueUrl = outcome.issueUrl;
      if (progress.issueUrl === null) {
        publishConsoleCreatedTaskUrl(outcome.issueUrl);
      }
      if (outcome.kind === 'createdWithIncompleteStep') {
        const message = buildCreatedWithIncompleteStepMessage(
          outcome.issueUrl,
          outcome.failedStep,
          outcome.reason,
        );
        console.error(message);
        const incompleteStepMessage = `${outcome.issueUrl} のタスクを作成しましたが、${outcome.failedStep} が完了しませんでした。`;
        onNotice?.({
          issueUrl: outcome.issueUrl,
          message: incompleteStepMessage,
          displayMessage: incompleteStepMessage,
          retriedAutomatically: true,
        });
        progress.postCreationStepsIncomplete = true;
      } else {
        progress.postCreationStepsIncomplete = false;
      }
      progress.issueUrl = issueUrl;
      progress.onProgress?.(progress);
    }

    const filesStillPending = files.filter(
      (file) =>
        !progress.uploadedMarkdownByFileName.has(file.name) &&
        !progress.permanentFailureByFileName.has(file.name),
    );
    const uploadResults = await Promise.allSettled(
      filesStillPending.map(async (file) => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const contentBase64 = encodeAttachmentContent(bytes);
        const markdown = attachmentMarkdownFromResult(
          await postConsoleAttachment({
            pjcode,
            url: issueUrl as string,
            fileName: file.name,
            contentBase64,
          }),
        );
        return { fileName: file.name, markdown };
      }),
    );
    const failedAttachments: { fileName: string; reason: string }[] = [];
    progress.attachmentRateLimited = false;
    delete progress.attachmentRetryNotBeforeEpochMs;
    uploadResults.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        progress.uploadedMarkdownByFileName.set(
          result.value.fileName,
          result.value.markdown,
        );
      } else {
        const failure = {
          fileName: filesStillPending[index].name,
          reason:
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
        };
        if (result.reason instanceof ConsoleAttachmentPermanentFailureError) {
          progress.permanentFailureByFileName.set(
            failure.fileName,
            failure.reason,
          );
        } else {
          failedAttachments.push(failure);
          if (
            result.reason instanceof ConsoleAttachmentTransientFailureError &&
            result.reason.rateLimited
          ) {
            progress.attachmentRateLimited = true;
            if (result.reason.retryNotBeforeEpochMs !== null) {
              progress.attachmentRetryNotBeforeEpochMs = Math.max(
                progress.attachmentRetryNotBeforeEpochMs ?? 0,
                result.reason.retryNotBeforeEpochMs,
              );
            }
          }
          if (isTransportFailure(result.reason)) {
            progress.networkFailed = true;
          }
        }
      }
    });
    progress.onProgress?.(progress);

    const notYetCommentedFileNames = Array.from(
      progress.uploadedMarkdownByFileName.keys(),
    ).filter((fileName) => !progress.commentedFileNames.has(fileName));

    let commentPostError: string | null = null;
    if (notYetCommentedFileNames.length > 0) {
      try {
        const commentResult = await postConsoleComment({
          pjcode,
          url: issueUrl,
          body: notYetCommentedFileNames
            .map((fileName) =>
              progress.uploadedMarkdownByFileName.get(fileName),
            )
            .join('\n\n'),
        });
        if (commentResult.posted) {
          for (const fileName of notYetCommentedFileNames) {
            progress.commentedFileNames.add(fileName);
          }
          progress.onProgress?.(progress);
        } else {
          commentPostError = commentResult.error;
        }
      } catch (cause: unknown) {
        console.error('createIssueWithAttachments: comment post threw', cause);
        if (isTransportFailure(cause)) {
          progress.networkFailed = true;
        }
        commentPostError = 'posting the summary comment failed unexpectedly';
      }
    }

    progress.commentPostFailed = commentPostError !== null;
    const permanentFailures = Array.from(
      progress.permanentFailureByFileName,
      ([fileName, reason]) => ({ fileName, reason }),
    );
    progress.permanentFailuresOnly =
      permanentFailures.length > 0 &&
      failedAttachments.length === 0 &&
      commentPostError === null &&
      progress.postCreationStepsIncomplete !== true;
    if (
      failedAttachments.length > 0 ||
      permanentFailures.length > 0 ||
      commentPostError !== null
    ) {
      const message = buildCreatedWithAttachmentFailureMessage(
        issueUrl,
        failedAttachments,
        commentPostError,
        permanentFailures,
      );
      console.error(message);
      onNotice?.({
        issueUrl,
        message,
        displayMessage: buildCreatedWithAttachmentFailureMessage(
          issueUrl,
          [],
          commentPostError,
          permanentFailures,
        ),
        retriedAutomatically:
          permanentFailures.length === 0 && commentPostError === null,
      });
    } else if (progress.postCreationStepsIncomplete !== true) {
      publishConsoleCreateTaskDelivered(issueUrl);
    }
  } finally {
    releaseBusy();
  }
};

const resolveStoryStatusSelectionFromLocation = (): string[] | null => {
  const hadLegacySelection = hasLegacyConsoleStoryStatusSelection();
  migrateLegacyConsoleStoryStatusSelection();
  const fromUrl = parseConsoleStoryStatusSelectionFromSearch(
    window.location.search,
  );
  if (hadLegacySelection && fromUrl !== null && fromUrl.length === 0) {
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${removeConsoleStoryStatusSelectionFromSearch(window.location.search)}${window.location.hash}`,
    );
    return null;
  }
  return fromUrl ?? readConsoleStoryStatusSelection();
};

type IssueCreateSourceDialog = 'header' | 'fleet' | 'comment';

export const ConsolePage = () => {
  const unwrittenOperations = useConsoleUnwrittenOperations();
  const pjcode = useConsolePjcode();
  const pjcodeRef = useRef(pjcode);
  useEffect(() => {
    pjcodeRef.current = pjcode;
  }, [pjcode]);
  const {
    snapshots,
    snapshotsByProject,
    settledTabs,
    isAllTabsSettled,
    error,
    lastRefreshedAt,
    refreshSingleTab,
    streamPatchSeq,
  } = useConsoleTabData(pjcode);
  const {
    timerMode,
    projectMinutes,
    isOpen: isSettingsOpen,
    draftTimerMode,
    draftProjectMinutes,
    error: timerSettingsError,
    openSettings,
    closeSettings,
    saveSettings,
    toggleDraftTimerMode,
    changeDraftMinutes,
  } = useConsoleTimerSettings();
  const {
    pjcodes,
    projectUrls,
    fleetTaskCreateUrl,
    nameWithOwnerByPjcode,
    disabledPjcodes,
    workflowStoryEntries,
    workflowAgentOptions,
    actionableCounts,
    isLoading: isLoadingPjcodes,
    error: projectListError,
    refetch: refetchProjectList,
  } = useConsoleProjectList(timerMode, !isAllTabsSettled);
  const refreshedStreamPatchSeqRef = useRef(0);
  useEffect(() => {
    if (streamPatchSeq === refreshedStreamPatchSeqRef.current) return;
    refreshedStreamPatchSeqRef.current = streamPatchSeq;
    if (streamPatchSeq > 0) refetchProjectList();
  }, [streamPatchSeq, refetchProjectList]);
  const handleOpenSettings = useCallback(() => {
    openSettings();
    if (
      !isLoadingPjcodes &&
      (pjcodes.length === 0 || projectListError !== null)
    ) {
      refetchProjectList();
    }
  }, [
    openSettings,
    isLoadingPjcodes,
    pjcodes.length,
    projectListError,
    refetchProjectList,
  ]);
  const projectTodoByHumanCounts = useMemo(
    () => actionableCounts?.todoByHumanCounts ?? {},
    [actionableCounts],
  );
  const projectAwaitingOwnerCounts = useMemo(
    () => actionableCounts?.awaitingOwnerCounts ?? {},
    [actionableCounts],
  );
  const projectErrors = useMemo(
    () => actionableCounts?.errors ?? {},
    [actionableCounts],
  );
  const { isTimerExpired, timerStartedAtMs } = useConsoleProjectTimer(
    pjcode,
    timerMode,
  );
  const overlayState = useConsoleOverlay(pjcode ?? OVERLAY_NAMESPACE_FALLBACK);
  const selectedItemKeyRef = useRef<string | null>(null);
  const commentDraftRestored = useCallback((itemKey: string) => {
    if (itemKey === selectedItemKeyRef.current) {
      setCommentDraftRevision((previous) => previous + 1);
    }
  }, []);
  const restoreCommentDraft = useCallback(
    (itemKey: string, body: string) => {
      commentDrafts.current = restoreCommentDraftInStorage(itemKey, body);
      commentDraftRestored(itemKey);
    },
    [commentDraftRestored],
  );
  const actionQueue = useConsoleActionQueue({
    projectCode: pjcode,
    restoreCommentDraft,
  });
  const [, setUnsettledConsoleActionsRevision] = useState(0);
  useEffect(
    () =>
      subscribeConsoleActionQueueChanged(() => {
        setUnsettledConsoleActionsRevision((revision) => revision + 1);
      }),
    [],
  );

  const projectSettings = useConsoleProjectSettings(pjcodes);
  useEffect(() => {
    void prefetchConsoleProjectSettings(pjcodes);
  }, [pjcodes]);
  const awaitingOwnerListVisibilitySettings =
    useConsoleAwaitingOwnerListVisibilitySettings(projectSettings.isOpen);
  const commentFoldSettings = useConsoleCommentFoldSettings(
    projectSettings.isOpen,
  );

  const unsettledItemKeysSignature = JSON.stringify(
    actionQueue.consoleActionQueueHydrated
      ? [
          ...loadUnsettledConsoleActions(),
          ...actionQueue.consoleFailedSubmits.filter(
            (submit) => submit.definitiveRefusal !== true,
          ),
        ].flatMap((submit) =>
          submit.projectItemId === undefined ? [] : [submit.projectItemId],
        )
      : Object.keys(overlayState.overlay),
  );

  const effectiveOverlay = useMemo(
    () =>
      computeEffectiveOverlay(
        overlayState.overlay,
        snapshots,
        new Set<string>(JSON.parse(unsettledItemKeysSignature)),
      ),
    [unsettledItemKeysSignature, overlayState.overlay, snapshots],
  );

  const counts = useMemo(() => {
    const result = emptyCounts();
    for (const tab of CONSOLE_TABS) {
      const snapshot = snapshots[tab.name];
      if (snapshot === null) {
        continue;
      }
      if (tab.name === 'stories') {
        result[tab.name] = snapshot.stories.filter(
          (s) => s.color !== 'GRAY',
        ).length;
      } else {
        result[tab.name] = countPendingItems(
          snapshot.items,
          effectiveOverlay,
          tab.name,
        );
      }
    }
    return result;
  }, [snapshots, effectiveOverlay]);

  const loadingTabs = useMemo(
    () =>
      CONSOLE_TABS.filter(
        (tab) => snapshots[tab.name] === null && !settledTabs[tab.name],
      ).map((tab) => tab.name),
    [snapshots, settledTabs],
  );

  const loadedTabs = useMemo(() => {
    const result = new Set<ConsoleTabName>();
    for (const tab of CONSOLE_TABS) {
      const snapshot = snapshots[tab.name];
      if (snapshot !== null && !snapshot.fromCache) {
        result.add(tab.name);
      }
    }
    return result;
  }, [snapshots]);

  const snapshotCounts = useMemo(() => {
    const result = emptyCounts();
    for (const tab of CONSOLE_TABS) {
      const snapshot = snapshots[tab.name];
      if (snapshot === null) {
        continue;
      }
      result[tab.name] =
        tab.name === 'stories'
          ? snapshot.stories.filter((s) => s.color !== 'GRAY').length
          : snapshot.items.length;
    }
    return result;
  }, [snapshots]);

  const navigation = useConsoleNavigation(
    pjcode,
    counts,
    loadedTabs,
    snapshotCounts,
    timerMode,
  );
  const { activeTab, selectedItemKey, openItem, closeItem } = navigation;
  const selectTab = useConsoleTabSelectHandler(navigation.selectTab);
  const { explicitlySelectedPjcode, notifyExplicitSelection } =
    useConsoleExplicitProjectSelection(pjcode);
  const navigateToProject = useCallback(
    (code: string) => {
      notifyExplicitSelection(code);
      navigatePush(`/projects/${code}`);
    },
    [notifyExplicitSelection],
  );
  const selectProject = useConsoleProjectSelectHandler(navigateToProject);

  useConsoleBackgroundTabRefresh(
    pjcode,
    activeTab,
    pjcodes,
    !isAllTabsSettled,
    timerMode,
  );

  const caches = useConsoleCaches();
  const refreshQueuedTab = useCallback(async (): Promise<void> => {
    await refreshSingleTab('queued');
  }, [refreshSingleTab]);
  const operations = useConsoleOperations(pjcode, caches, refreshQueuedTab);
  const [{ initialCommentDrafts, recovery }] = useState(() => {
    const recovery = recoverUnsentCommentSends();
    const initialCommentDrafts = loadCommentDrafts({
      discardInterruptedUploads: true,
    });
    saveCommentDrafts(initialCommentDrafts);
    return { initialCommentDrafts, recovery };
  });
  const commentDrafts = useRef(initialCommentDrafts);
  const [commentDraftRevision, setCommentDraftRevision] = useState(0);
  useEffect(() => {
    let mounted = true;
    void Promise.resolve(recovery).then(() => {
      if (!mounted) return;
      commentDrafts.current = loadCommentDrafts();
      setCommentDraftRevision((previous) => previous + 1);
    });
    return () => {
      mounted = false;
    };
  }, [recovery]);
  const persistCommentDrafts = useCallback(() => {
    saveCommentDrafts(commentDrafts.current);
    window.dispatchEvent(new Event('console-comment-drafts-updated'));
  }, []);
  useEffect(() => {
    const handleCommentDraftsUpdated = (): void => {
      commentDrafts.current = loadCommentDrafts();
      setCommentDraftRevision((previous) => previous + 1);
    };
    window.addEventListener(
      'console-comment-drafts-updated',
      handleCommentDraftsUpdated,
    );
    return () => {
      window.removeEventListener(
        'console-comment-drafts-updated',
        handleCommentDraftsUpdated,
      );
    };
  }, []);
  const handleCommentDraftChange = useCallback(
    (draft: string) => {
      if (selectedItemKey === null) return;
      if (draft) {
        commentDrafts.current.set(selectedItemKey, draft);
      } else {
        commentDrafts.current.delete(selectedItemKey);
      }
      saveCommentDrafts(commentDrafts.current);
    },
    [selectedItemKey],
  );
  selectedItemKeyRef.current = selectedItemKey;

  const handleUploadFile = useCallback(
    async (item: ConsoleListItem, files: File | File[]): Promise<string> => {
      const selectedFiles = Array.isArray(files) ? files : [files];
      let draftWithPlaceholders =
        commentDrafts.current.get(item.projectItemId) ?? '';
      for (const file of selectedFiles) {
        const hadDraft = draftWithPlaceholders.length > 0;
        const hadTrailingNewline = draftWithPlaceholders.endsWith('\n');
        draftWithPlaceholders = insertUploadPlaceholder(
          draftWithPlaceholders,
          file.name,
        );
        if (hadDraft && !hadTrailingNewline) {
          draftWithPlaceholders = draftWithPlaceholders.replace(
            `\n\n\n\n![uploading ${file.name}]()`,
            `\n\n\n![uploading ${file.name}]()`,
          );
        }
      }
      commentDrafts.current.set(item.projectItemId, draftWithPlaceholders);
      saveCommentDrafts(commentDrafts.current);
      const uploadResult = uploadOrHoldAttachments({
        files,
        online: actionQueue.consoleOnline,
        uploadFiles: (selected) => operations.uploadAttachment(item, selected),
        store: attachmentBlobStore,
        createId: generateActionId,
      });
      const releasePendingUploads = registerPendingUploadBatch(
        item.projectItemId,
        selectedFiles.map((file) => file.name),
        uploadResult,
      );
      void uploadResult.then(releasePendingUploads, releasePendingUploads);
      let rawResult: string;
      try {
        rawResult = await uploadResult;
      } catch (error) {
        let draft = commentDrafts.current.get(item.projectItemId) ?? '';
        for (const file of selectedFiles) {
          draft = removePlaceholder(draft, file.name);
        }
        if (draft) commentDrafts.current.set(item.projectItemId, draft);
        else commentDrafts.current.delete(item.projectItemId);
        saveCommentDrafts(commentDrafts.current);
        const message =
          error instanceof Error ? error.message : 'failed to upload file';
        actionQueue.showError(
          `Upload failed: ${selectedFiles.map((file) => file.name).join(', ')}`,
          message,
        );
        throw error;
      }
      try {
        const results: unknown = JSON.parse(rawResult);
        if (Array.isArray(results)) {
          let draft = commentDrafts.current.get(item.projectItemId) ?? '';
          selectedFiles.forEach((file, index) => {
            const result = results[index] as
              | { status?: string; markdown?: string; error?: string }
              | undefined;
            if (result?.status !== 'uploaded' && result?.status !== 'held') {
              actionQueue.showError(
                `Upload failed: ${file.name}`,
                result?.error ?? 'failed to upload file',
              );
            }
            if (!draft.includes(uploadingPlaceholderFor(file.name))) {
              return;
            }
            draft =
              (result?.status === 'uploaded' || result?.status === 'held') &&
              typeof result.markdown === 'string'
                ? replacePlaceholderWithMarkdown(
                    draft,
                    file.name,
                    result.markdown,
                  )
                : removePlaceholder(draft, file.name);
          });
          if (draft) commentDrafts.current.set(item.projectItemId, draft);
          else commentDrafts.current.delete(item.projectItemId);
          persistCommentDrafts();
        }
      } catch {
        const currentDraft =
          commentDrafts.current.get(item.projectItemId) ?? '';
        if (
          selectedFiles.length === 1 &&
          currentDraft.includes(uploadingPlaceholderFor(selectedFiles[0].name))
        ) {
          const draft = replacePlaceholderWithMarkdown(
            currentDraft,
            selectedFiles[0].name,
            rawResult,
          );
          commentDrafts.current.set(item.projectItemId, draft);
          persistCommentDrafts();
        }
        return rawResult;
      }
      return rawResult;
    },
    [
      actionQueue.consoleOnline,
      actionQueue.showError,
      operations,
      persistCommentDrafts,
    ],
  );
  const [createIssueNotice, setCreateIssueNotice] = useState<{
    issueUrl: string | null;
    displayMessage: string;
  } | null>(null);
  useEffect(
    () =>
      subscribeConsoleCreateTaskDelivered((deliveredIssueUrl) => {
        setCreateIssueNotice((current) =>
          current !== null && current.issueUrl === deliveredIssueUrl
            ? null
            : current,
        );
      }),
    [],
  );
  const { createdTaskUrls, dismissCreatedTaskUrl } =
    useConsoleCreatedTaskUrls();
  const timerHeaderInput = timerMode
    ? {
        pjcode,
        pjcodes,
        projectMinutes,
        projectTodoByHumanCounts,
        projectAwaitingOwnerCounts,
        projectErrors,
        timerStartedAtMs,
      }
    : null;

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [headerDialogSnapshot, setHeaderDialogSnapshot] =
    useState<ConsoleCreateTaskDialogSnapshot | null>(null);
  const [isFleetTaskCreateDialogOpen, setIsFleetTaskCreateDialogOpen] =
    useState(false);
  const [fleetDialogSnapshot, setFleetDialogSnapshot] =
    useState<ConsoleCreateTaskDialogSnapshot | null>(null);
  const [isCommentCreateDialogOpen, setIsCommentCreateDialogOpen] =
    useState(false);
  const createTaskSnapshotRef = useRef<ConsoleCreateTaskDialogSnapshot | null>(
    null,
  );
  const headerDialogRef = useRef<{ open: boolean; pjcode: string | null }>({
    open: false,
    pjcode: null,
  });
  const [headerDialogOriginPjcode, setHeaderDialogOriginPjcode] = useState<
    string | null
  >(null);
  const [headerProjectOptionsLoad, setHeaderProjectOptionsLoad] = useState<
    { status: 'ready' } | { status: 'loading' } | { status: 'failed' }
  >({ status: 'ready' });
  const headerProjectSelectionRef = useRef(0);
  const openHeaderCreateDialog = useCallback(
    (snapshot: ConsoleCreateTaskDialogSnapshot): void => {
      headerProjectSelectionRef.current += 1;
      headerDialogRef.current = { open: true, pjcode: snapshot.pjcode };
      setHeaderProjectOptionsLoad({ status: 'ready' });
      setHeaderDialogOriginPjcode(snapshot.pjcode);
      setHeaderDialogSnapshot(snapshot);
      setIsDialogOpen(true);
    },
    [],
  );
  const closeHeaderCreateDialog = useCallback((): void => {
    headerProjectSelectionRef.current += 1;
    headerDialogRef.current = {
      open: false,
      pjcode: headerDialogRef.current.pjcode,
    };
    setIsDialogOpen(false);
  }, []);
  const selectHeaderDialogProject = useCallback((target: string): void => {
    headerProjectSelectionRef.current += 1;
    const selection = headerProjectSelectionRef.current;
    headerDialogRef.current = { open: true, pjcode: target };
    const displayed = createTaskSnapshotRef.current;
    if (displayed !== null && displayed.pjcode === target) {
      setHeaderProjectOptionsLoad({ status: 'ready' });
      setHeaderDialogSnapshot(displayed);
      return;
    }
    setHeaderProjectOptionsLoad({ status: 'loading' });
    setHeaderDialogSnapshot({
      pjcode: target,
      nameWithOwner: null,
      storyEntries: [],
      agentOptions: [],
    });
    fetchConsoleProjectCreateOptions(target).then(
      (loaded) => {
        if (headerProjectSelectionRef.current !== selection) return;
        if (loaded.nameWithOwner === null) {
          setHeaderProjectOptionsLoad({ status: 'failed' });
          return;
        }
        setHeaderDialogSnapshot(loaded);
        setHeaderProjectOptionsLoad({ status: 'ready' });
      },
      (cause: unknown) => {
        console.error('Failed to load the create task project options', cause);
        if (headerProjectSelectionRef.current !== selection) return;
        setHeaderProjectOptionsLoad({ status: 'failed' });
      },
    );
  }, []);
  const commentCreateSnapshotRef =
    useRef<ConsoleCreateTaskDialogSnapshot | null>(null);
  const commentCreateKeyRef = useRef<string | null>(null);
  useEffect(() => {
    consoleReloadGate.setUnsentInput(
      isDialogOpen || isFleetTaskCreateDialogOpen || createIssueNotice !== null,
    );
    return () => {
      consoleReloadGate.setUnsentInput(false);
    };
  }, [isDialogOpen, isFleetTaskCreateDialogOpen, createIssueNotice]);
  useEffect(() => {
    void resumePendingCreateTask(
      window.localStorage,
      (input) =>
        createIssueWithAttachments(
          input.pjcode,
          input.nameWithOwner,
          {
            title: input.title,
            storyName: input.storyName,
            agentOptionId: input.agentOptionId,
            body: input.body,
            files: [],
          },
          resumedProgress(input),
          (notice) => {
            if (!notice.retriedAutomatically) {
              setCreateIssueNotice({
                issueUrl: notice.issueUrl,
                displayMessage: notice.displayMessage,
              });
            }
          },
        ),
      (error) => error instanceof TaskCreationUnconfirmedError,
    ).catch((error: unknown) => {
      console.error('Failed to resume pending console create task', error);
      setCreateIssueNotice({
        issueUrl: null,
        displayMessage: error instanceof Error ? error.message : String(error),
      });
    });
  }, []);
  const [fleetDialogDraft, setFleetDialogDraft] = useState<
    IssueCreateDraft | undefined
  >();
  const [dialogDraft, setDialogDraft] = useState<
    IssueCreateDraft | undefined
  >();
  const [commentCreateTaskRestore, setCommentCreateTaskRestore] = useState<
    ConsoleCommentCreateTaskRestore | undefined
  >();
  const [dialogSubmitFailure, setDialogSubmitFailure] = useState<{
    pjcode: string;
    params: IssueCreateParams;
    reason: string | null;
    unresolved: boolean;
    progress: AttachmentSubmissionProgress;
  } | null>(null);
  const visibleDialogSubmitFailure =
    dialogSubmitFailure !== null &&
    dialogSubmitFailure.pjcode === (headerDialogOriginPjcode ?? pjcode)
      ? dialogSubmitFailure
      : null;
  const [fleetDialogSubmitFailure, setFleetDialogSubmitFailure] = useState<{
    params: IssueCreateParams;
    reason: string | null;
    unresolved: boolean;
    progress: AttachmentSubmissionProgress;
  } | null>(null);
  const dialogSubmitFailureRef = useRef(dialogSubmitFailure);
  dialogSubmitFailureRef.current = dialogSubmitFailure;
  const fleetDialogSubmitFailureRef = useRef(fleetDialogSubmitFailure);
  fleetDialogSubmitFailureRef.current = fleetDialogSubmitFailure;
  useEffect(
    () =>
      subscribeConsoleActionDelivered((action) => {
        if (dialogSubmitFailureRef.current?.progress.actionId === action.id) {
          setDialogSubmitFailure(null);
          closeHeaderCreateDialog();
        }
        if (
          fleetDialogSubmitFailureRef.current?.progress.actionId === action.id
        ) {
          setFleetDialogSubmitFailure(null);
          setIsFleetTaskCreateDialogOpen(false);
        }
      }),
    [closeHeaderCreateDialog],
  );
  const [storyListSubmitFailure, setStoryListSubmitFailure] = useState<{
    params: IssueCreateParams;
    progress: AttachmentSubmissionProgress;
  } | null>(null);

  const offlineBarQueued = useMemo(
    (): ConsoleOfflineSubmitBarItem[] =>
      actionQueue.consoleQueuedSubmits.map((submit) => ({
        id: submit.id,
        label: formatConsoleOfflineSubmitLabel({
          itemNumber: submit.itemNumber,
          itemTitle: submit.itemTitle ?? null,
          message: submit.message,
        }),
        reason: null,
      })),
    [actionQueue.consoleQueuedSubmits],
  );
  const offlineBarFailed = useMemo(
    (): ConsoleOfflineSubmitBarItem[] =>
      actionQueue.consoleFailedSubmits.map((submit) => ({
        id: submit.id,
        label: formatConsoleOfflineSubmitLabel({
          itemNumber: submit.itemNumber,
          itemTitle: submit.itemTitle ?? null,
          message: submit.message,
        }),
        reason: submit.failedReason ?? null,
      })),
    [actionQueue.consoleFailedSubmits],
  );

  const activeSnapshot = snapshots[activeTab];
  const isActiveTabLoading = isConsoleActiveTabLoading(
    settledTabs[activeTab],
    activeSnapshot,
  );
  const pendingItems = useMemo(() => {
    if (activeSnapshot === null) {
      return [];
    }
    return filterPendingItems(
      activeSnapshot.items,
      effectiveOverlay,
      activeTab,
    );
  }, [activeSnapshot, effectiveOverlay, activeTab]);
  const allBoardItemUrls = useMemo(
    () => buildBoardItemUrls(snapshotsByProject),
    [snapshotsByProject],
  );
  const allBoardImageGroups = useMemo(
    () => buildBoardImageGroups(snapshotsByProject),
    [snapshotsByProject],
  );

  const [prsAgentFilter, setPrsAgentFilter] = useState<string | null>(null);

  const prsAgentCounts = useMemo((): Record<string, number> => {
    if (activeTab !== 'prs') return {};
    const counts: Record<string, number> = {};
    for (const item of pendingItems) {
      if (item.agent !== null && item.agent !== '') {
        counts[item.agent] = (counts[item.agent] ?? 0) + 1;
      }
    }
    return counts;
  }, [pendingItems, activeTab]);

  useEffect(() => {
    if (
      activeTab === 'prs' &&
      prsAgentFilter !== null &&
      (prsAgentCounts[prsAgentFilter] ?? 0) === 0
    ) {
      setPrsAgentFilter(null);
    }
  }, [prsAgentCounts, prsAgentFilter, activeTab]);

  const agentFilteredPendingItems = useMemo(() => {
    if (activeTab !== 'prs' || prsAgentFilter === null) {
      return pendingItems;
    }
    return pendingItems.filter((item) => item.agent === prsAgentFilter);
  }, [pendingItems, activeTab, prsAgentFilter]);

  const orderedPendingKeys = useMemo(
    () => agentFilteredPendingItems.map((item) => overlayKeyForItem(item)),
    [agentFilteredPendingItems],
  );

  const storyOrder = activeSnapshot?.storyOrder ?? [];

  const rows = useMemo(
    () =>
      buildConsoleListRows(
        agentFilteredPendingItems,
        overlayState.overlay,
        storyOrder,
        activeSnapshot?.generatedAt ?? null,
      ),
    [
      agentFilteredPendingItems,
      overlayState.overlay,
      storyOrder,
      activeSnapshot,
    ],
  );

  const storyColors = activeSnapshot?.storyColors ?? {};
  const statusOptions = activeSnapshot?.statusOptions ?? [];
  const agentOptions = activeSnapshot?.agentOptions ?? [];
  const storyOptions = activeSnapshot?.storyOptions ?? [];
  const generatedAt = activeSnapshot?.generatedAt ?? null;
  const fromCache = activeSnapshot?.fromCache ?? false;

  const [localStoryEntriesOverride, setLocalStoryEntriesOverride] = useState<{
    pjcode: string | null;
    generatedAt: string | undefined;
    stories: ConsoleStoryEntry[];
  } | null>(null);
  const [pendingStoryWrites, setPendingStoryWrites] = useState<
    {
      id: string;
      actionId: string;
      sequence: number;
      write: ConsoleStoryWrite | null;
      optimisticStory?: ConsoleStoryEntry;
    }[]
  >([]);
  const pendingStoryWritesRef = useRef(pendingStoryWrites);
  pendingStoryWritesRef.current = pendingStoryWrites;
  const nextStoryWriteSequenceRef = useRef(0);
  const lastShownStoryWriteSequenceRef = useRef(0);
  const queuedSubmitsRef = useRef(actionQueue.consoleQueuedSubmits);
  queuedSubmitsRef.current = actionQueue.consoleQueuedSubmits;
  useEffect(() => {
    void whenConsoleActionQueueHydrated().then(() => {
      const restoredStoryWrites = queuedSubmitsRef.current.flatMap((submit) =>
        submit.storyWrite === undefined && submit.optimisticStory === undefined
          ? []
          : [
              {
                id: submit.id,
                actionId: submit.id,
                write: submit.storyWrite ?? null,
                optimisticStory: submit.optimisticStory,
                sequence: ++nextStoryWriteSequenceRef.current,
              },
            ],
      );
      if (restoredStoryWrites.length === 0) return;
      const restoredActionIds = new Set(
        restoredStoryWrites.map((pendingWrite) => pendingWrite.actionId),
      );
      const nextPendingStoryWrites = [
        ...pendingStoryWritesRef.current.filter(
          (pendingWrite) => !restoredActionIds.has(pendingWrite.actionId),
        ),
        ...restoredStoryWrites,
      ];
      pendingStoryWritesRef.current = nextPendingStoryWrites;
      setPendingStoryWrites(nextPendingStoryWrites);
    });
  }, []);
  const [pendingStoryMoves, setPendingStoryMoves] = useState<
    ConsoleStoryPendingMove[]
  >([]);

  const selectedItem = useMemo<ConsoleListItem | null>(() => {
    if (selectedItemKey === null || activeSnapshot === null) {
      return null;
    }
    const itemFromFlatList = activeSnapshot.items.find(
      (item) => item.projectItemId === selectedItemKey,
    );
    if (itemFromFlatList !== undefined) {
      return itemFromFlatList;
    }
    for (const story of activeSnapshot.stories) {
      const itemFromStory = story.items.find(
        (item) => item.projectItemId === selectedItemKey,
      );
      if (itemFromStory !== undefined) {
        return itemFromStory;
      }
    }
    return null;
  }, [selectedItemKey, activeSnapshot]);

  useEffect(() => {
    if (
      selectedItemKey !== null &&
      activeSnapshot !== null &&
      selectedItem === null
    ) {
      removeConsoleOpenedItemMediaPreview();
    }
  }, [selectedItemKey, activeSnapshot, selectedItem]);

  const activeTabListState = ((): ActiveTabListState => {
    if (activeSnapshot === null) {
      return 'not-loaded';
    }
    return activeSnapshot.fromCache ? 'loaded-from-cache' : 'loaded-live';
  })();
  const openTaskItemKey = openTaskKeyResolve(
    selectedItemKey,
    activeTabListState,
    selectedItem !== null,
  );

  useConsoleDetailPrefetch(caches, selectedItem, pendingItems);
  const nextOpenedItemUrls = useMemo(
    () =>
      selectedItem === null
        ? [...new Set(pendingItems.map((pendingItem) => pendingItem.url))]
        : [],
    [selectedItem, pendingItems],
  );
  useEffect(() => {
    if (nextOpenedItemUrls.length === 0) return;
    void warmStoredPendingConsoleItemVideos(nextOpenedItemUrls).catch(
      (cause: unknown) => {
        console.warn('Failed to warm stored videos of pending items:', cause);
      },
    );
  }, [nextOpenedItemUrls]);
  useConsoleImageProtection(
    allBoardItemUrls,
    selectedItem,
    allBoardImageGroups,
  );

  useEffect(() => {
    if (pjcode === null && timerMode && pjcodes.length > 0) {
      const firstPjcode = findNextPjcodeWithMinutes(
        pjcodes,
        null,
        projectMinutes,
        projectTodoByHumanCounts,
        projectAwaitingOwnerCounts,
      );
      if (firstPjcode !== null) {
        navigateReplaceState(`/projects/${firstPjcode}/todo-by-human`);
      }
    }
  }, [
    pjcode,
    timerMode,
    pjcodes,
    projectMinutes,
    projectTodoByHumanCounts,
    projectAwaitingOwnerCounts,
  ]);

  useConsoleAutomaticProjectNavigation(
    timerMode,
    isTimerExpired,
    counts.prs,
    counts['todo-by-human'],
    pjcode,
    pjcodes,
    projectMinutes,
    snapshots.prs !== null,
    snapshots['todo-by-human'] !== null,
    snapshots.prs?.fromCache ?? false,
    snapshots['todo-by-human']?.fromCache ?? false,
    explicitlySelectedPjcode,
    actionQueue.enqueueSequence,
    openTaskItemKey,
    isDialogOpen || isFleetTaskCreateDialogOpen || isCommentCreateDialogOpen,
    projectTodoByHumanCounts,
    projectAwaitingOwnerCounts,
    projectErrors,
  );

  const timerLandingPjcodeRef = useRef<string | null>(null);
  const previousLandingCheckPjcodeRef = useRef<string | null>(pjcode);
  useEffect(() => {
    if (previousLandingCheckPjcodeRef.current !== pjcode) {
      previousLandingCheckPjcodeRef.current = pjcode;
      timerLandingPjcodeRef.current =
        timerMode && pjcode !== null && explicitlySelectedPjcode !== pjcode
          ? pjcode
          : null;
    }
    if (
      timerLandingPjcodeRef.current === null ||
      timerLandingPjcodeRef.current !== pjcode ||
      !timerMode
    ) {
      return;
    }
    const landedTabSnapshotIsFresh = loadedTabs.has(activeTab);
    if (!landedTabSnapshotIsFresh) {
      return;
    }
    const navigableTabs = CONSOLE_TABS.filter(
      (tab) => tab.isNavigable !== false,
    );
    const advanceTabName = consoleTimerLandedTabAdvanceDecide({
      landedTabName: activeTab,
      landedTabSnapshotIsFresh,
      navigableTabItemCountsInBoardOrder: navigableTabs.map((tab) => ({
        tabName: tab.name,
        itemCount: counts[tab.name],
      })),
    });
    const advanceTab = CONSOLE_TABS.find((tab) => tab.name === advanceTabName);
    if (advanceTab !== undefined) {
      timerLandingPjcodeRef.current = null;
      selectTab(advanceTab.name);
      closeItem();
      return;
    }
    const everyNavigableTabSnapshotIsFresh = navigableTabs.every((tab) =>
      loadedTabs.has(tab.name),
    );
    if (counts[activeTab] > 0 || everyNavigableTabSnapshotIsFresh) {
      timerLandingPjcodeRef.current = null;
    }
  }, [
    pjcode,
    timerMode,
    explicitlySelectedPjcode,
    activeTab,
    loadedTabs,
    counts,
    selectTab,
    closeItem,
  ]);

  useConsoleTimerFirstItemAutoOpen(
    timerMode,
    pjcode,
    agentFilteredPendingItems,
    selectedItemKey,
    navigation.openItem,
    activeTab,
  );

  const navigationPosition: ConsoleNavigationPosition = {
    pjcode,
    tab: activeTab,
    itemKey: selectedItemKey,
  };
  const committedNavigationPositionRef = useRef(navigationPosition);
  committedNavigationPositionRef.current = navigationPosition;
  const dependedIssueSubmissionsRef = useRef(
    new Set<ConsoleDependedIssueSubmission>(),
  );
  const isUndoPressRunningRef = useRef(false);

  const activeCount = counts[activeTab];
  const previousActiveTabCountRef = useRef<{
    tab: ConsoleTabName;
    count: number;
  }>({ tab: activeTab, count: activeCount });
  useEffect(() => {
    const previous = previousActiveTabCountRef.current;
    previousActiveTabCountRef.current = { tab: activeTab, count: activeCount };
    if (previous.tab !== activeTab) {
      return;
    }
    if (previous.count > 0 && activeCount === 0) {
      const nextTab = findNextNonEmptyTabToRight(activeTab, counts);
      if (nextTab !== null) {
        const positionBeforeSwitch = committedNavigationPositionRef.current;
        for (const submission of dependedIssueSubmissionsRef.current) {
          if (
            isSameNavigationPosition(
              submission.positionAfterSwitch,
              positionBeforeSwitch,
            )
          ) {
            submission.positionAfterSwitch = {
              pjcode: positionBeforeSwitch.pjcode,
              tab: nextTab,
              itemKey: null,
            };
          }
        }
        selectTab(nextTab);
        closeItem();
      }
    }
  }, [activeTab, activeCount, counts, selectTab, closeItem]);

  const overlayStatusForSelected = ((): ConsoleOverlayStatus | null => {
    if (selectedItem === null) {
      return null;
    }
    return overlayStatusSinceSnapshot(
      overlayState.overlay,
      selectedItem,
      snapshots[activeTab]?.generatedAt ?? null,
    );
  })();

  const storyNameForSelected =
    selectedItem !== null
      ? resolveItemStory(
          selectedItem,
          overlayState.overlay,
          snapshots[activeTab]?.generatedAt ?? null,
        )
      : null;

  const storyOptionIdForSelected =
    selectedItem !== null
      ? resolveItemStoryOptionId(
          selectedItem,
          overlayState.overlay,
          snapshots[activeTab]?.generatedAt ?? null,
        )
      : null;

  const advanceToNext = useCallback(
    (actedKey: string): string | null => {
      const nextKey = nextPendingKeyAfter(orderedPendingKeys, actedKey);
      if (nextKey !== null) {
        openItem(nextKey);
      } else {
        closeItem();
      }
      return nextKey;
    },
    [orderedPendingKeys, openItem, closeItem],
  );

  const returnToSubmittedTask = useCallback(
    (submission: ConsoleDependedIssueSubmission): void => {
      dependedIssueSubmissionsRef.current.delete(submission);
      const currentPosition = committedNavigationPositionRef.current;
      const ownerHasNotNavigated = isSameNavigationPosition(
        submission.positionAfterSwitch,
        currentPosition,
      );
      if (!isUndoPressRunningRef.current || !ownerHasNotNavigated) {
        return;
      }
      if (currentPosition.tab !== submission.tabAtSubmission) {
        selectTab(submission.tabAtSubmission);
      }
      openItem(submission.actedKey);
    },
    [selectTab, openItem],
  );

  const handleUndoPress = useCallback(
    (id: string): void => {
      isUndoPressRunningRef.current = true;
      try {
        actionQueue.undo(id);
      } finally {
        isUndoPressRunningRef.current = false;
      }
    },
    [actionQueue],
  );

  const handleQueueAction = useCallback(
    (input: ConsoleQueueActionInput): void => {
      const actedKey = overlayKeyForItem(input.item);
      const overlayPatch = input.overlayPatch;
      const dependedIssueSubmission: ConsoleDependedIssueSubmission | null =
        isDependedIssueSubmissionAction(input.kind, input.offline?.[0]?.apiPath)
          ? {
              actedKey,
              tabAtSubmission: activeTab,
              positionAfterSwitch: committedNavigationPositionRef.current,
            }
          : null;
      if (dependedIssueSubmission !== null) {
        dependedIssueSubmissionsRef.current.add(dependedIssueSubmission);
      }
      const commitWithActionId = input.commitWithActionId;
      const commitAction =
        dependedIssueSubmission === null
          ? input.commit
          : (sentStepCount: number): Promise<void> => {
              dependedIssueSubmissionsRef.current.delete(
                dependedIssueSubmission,
              );
              return input.commit(sentStepCount);
            };
      actionQueue.enqueue({
        message: formatActionToast(input.kind, input.item, activeTab),
        color: actionToastColor(input.kind),
        commit: commitAction,
        onUncommitted: input.onUncommitted,
        commitWithActionId:
          commitWithActionId === undefined
            ? undefined
            : (sentStepCount, actionId) =>
                commitWithActionId(sentStepCount, actionId),
        allowConcurrentCommit: input.allowConcurrentCommit,
        offline: input.offline,
        composerDraft: input.composerDraft,
        onPersistenceFailed: input.onPersistenceFailed,
        revertAdvance:
          dependedIssueSubmission === null
            ? input.revertAdvance
            : () => {
                input.revertAdvance?.();
                returnToSubmittedTask(dependedIssueSubmission);
              },
        optimistic:
          overlayPatch !== undefined
            ? () => overlayState.patchOverlay(actedKey, overlayPatch, activeTab)
            : undefined,
        revertOptimistic:
          overlayPatch !== undefined
            ? () => overlayState.revertOverlayEntry(actedKey)
            : undefined,
        advance: () => {
          input.onAdvance?.();
          if (committedNavigationPositionRef.current.pjcode !== pjcode) {
            return;
          }
          if (!input.skipAdvance && actionAdvances(input.kind, activeTab)) {
            const nextKey = advanceToNext(actedKey);
            if (dependedIssueSubmission !== null) {
              dependedIssueSubmission.positionAfterSwitch = {
                pjcode,
                tab: activeTab,
                itemKey: nextKey,
              };
            }
          }
        },
      });
    },
    [
      actionQueue,
      activeTab,
      advanceToNext,
      overlayState,
      pjcode,
      returnToSubmittedTask,
    ],
  );

  const handleSwipe = useCallback(
    (direction: ConsoleSwipeDirection): void => {
      if (selectedItemKey === null || direction === null) {
        return;
      }
      const targetKey =
        direction === 'next'
          ? nextPendingKeyBrowse(orderedPendingKeys, selectedItemKey)
          : previousPendingKeyBefore(orderedPendingKeys, selectedItemKey);
      if (targetKey !== null) {
        openItem(targetKey);
      }
    },
    [selectedItemKey, orderedPendingKeys, openItem],
  );

  const detailScreenRef = useConsoleSwipeNavigation(handleSwipe);

  const [hideArchived, setHideArchived] = useState(() =>
    readConsoleStoryHideArchivedPreference(localStorage),
  );

  const handleToggleHideArchived = useCallback((): void => {
    setHideArchived((prev) => {
      const next = !prev;
      localStorage.setItem(
        CONSOLE_STORY_HIDE_ARCHIVED_STORAGE_KEY,
        String(next),
      );
      return next;
    });
  }, []);

  const [hideTriggered, setHideTriggered] = useState(
    () => localStorage.getItem('console-story-hide-triggered') === 'true',
  );

  const handleToggleHideTriggered = useCallback((): void => {
    setHideTriggered((prev) => {
      const next = !prev;
      localStorage.setItem('console-story-hide-triggered', String(next));
      return next;
    });
  }, []);

  const [hideEmptyStories, setHideEmptyStories] = useState(
    () => localStorage.getItem('console-story-hide-empty') === 'true',
  );

  const handleToggleHideEmptyStories = useCallback((): void => {
    setHideEmptyStories((prev) => {
      const next = !prev;
      localStorage.setItem('console-story-hide-empty', String(next));
      return next;
    });
  }, []);

  const storiesSnapshot = snapshots.stories;
  const storyStatusOptionNames = useMemo(
    () => (storiesSnapshot?.statusOptions ?? []).map((option) => option.name),
    [storiesSnapshot],
  );
  const [selectedStoryStatuses, setSelectedStoryStatuses] = useState<
    string[] | null
  >(resolveStoryStatusSelectionFromLocation);
  const [storySearchQuery, setStorySearchQuery] = useState(() =>
    readConsoleStorySearchQueryFromSearch(window.location.search),
  );
  const handleStorySearchQueryChange = useCallback((query: string): void => {
    setStorySearchQuery(query);
    const search = writeConsoleStorySearchQueryIntoSearch(
      window.location.search,
      query,
    );
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${search}${window.location.hash}`,
    );
  }, []);
  const storedStoryStatuses = useMemo(
    () =>
      normalizeConsoleStoryStatusSelection(
        selectedStoryStatuses,
        storyStatusOptionNames,
      ),
    [selectedStoryStatuses, storyStatusOptionNames],
  );
  const displayedStoryStatuses = useMemo(
    () =>
      displayedConsoleStoryStatusSelection(
        storedStoryStatuses,
        storyStatusOptionNames,
      ),
    [storedStoryStatuses, storyStatusOptionNames],
  );
  const showDone = isConsoleStoryDoneShown(storedStoryStatuses);
  const statusesFromPopStateRef = useRef<string[] | null>(null);

  const handleToggleStoryStatus = useCallback(
    (status: string): void => {
      statusesFromPopStateRef.current = null;
      setSelectedStoryStatuses((prev) => {
        const current = displayedConsoleStoryStatusSelection(
          normalizeConsoleStoryStatusSelection(prev, storyStatusOptionNames),
          storyStatusOptionNames,
        );
        const next = current.includes(status)
          ? current.filter((name) => name !== status)
          : [...current, status];
        writeConsoleStoryStatusSelection(next);
        return next;
      });
    },
    [storyStatusOptionNames],
  );

  const handleClearStoryStatuses = useCallback((): void => {
    statusesFromPopStateRef.current = null;
    writeConsoleStoryStatusSelection([]);
    setSelectedStoryStatuses([]);
  }, []);

  const effectiveStoryStatuses = useMemo(
    () =>
      resolveEffectiveConsoleStoryStatusSelection(
        selectedStoryStatuses,
        storyStatusOptionNames,
      ),
    [selectedStoryStatuses, storyStatusOptionNames],
  );
  useEffect(() => {
    const statusesFromPopState = statusesFromPopStateRef.current;
    if (
      statusesFromPopState !== null &&
      statusesFromPopState !== selectedStoryStatuses
    ) {
      return;
    }
    if (
      storedStoryStatuses === null ||
      activeTab !== 'stories' ||
      storyStatusOptionNames.length === 0
    ) {
      return;
    }
    const effectiveStatuses = resolveEffectiveConsoleStoryStatusSelection(
      storedStoryStatuses,
      storyStatusOptionNames,
    );
    const search = formatConsoleStoryStatusSelectionIntoSearch(
      window.location.search,
      effectiveStatuses,
    );
    if (search !== window.location.search) {
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${search}${window.location.hash}`,
      );
    }
  }, [
    activeTab,
    selectedStoryStatuses,
    storedStoryStatuses,
    storyStatusOptionNames,
  ]);

  useEffect(() => {
    const handlePopState = (): void => {
      if (parseTabFromPath(window.location.pathname) !== 'stories') {
        return;
      }
      const statusesFromLocation = resolveStoryStatusSelectionFromLocation();
      statusesFromPopStateRef.current = statusesFromLocation;
      setSelectedStoryStatuses(statusesFromLocation);
      setStorySearchQuery(
        readConsoleStorySearchQueryFromSearch(window.location.search),
      );
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const storiesGeneratedAt = storiesSnapshot?.generatedAt ?? null;
  const pendingAppliedStoryEntries = useMemo(
    () =>
      consoleStoryEntriesWithPendingMoves(
        storiesSnapshot?.stories ?? [],
        pendingStoryMoves,
        storiesGeneratedAt,
      ),
    [storiesSnapshot?.stories, pendingStoryMoves, storiesGeneratedAt],
  );
  const storyEntriesBeforeWrites =
    localStoryEntriesOverride !== null &&
    localStoryEntriesOverride.pjcode === pjcode &&
    storiesSnapshot?.generatedAt !== undefined &&
    localStoryEntriesOverride.generatedAt !== undefined &&
    Date.parse(storiesSnapshot.generatedAt) <=
      Date.parse(localStoryEntriesOverride.generatedAt)
      ? localStoryEntriesOverride.stories
      : pendingAppliedStoryEntries;
  const storyEntries = useMemo(
    () =>
      pendingStoryWrites.reduce(
        (entries, pendingWrite) =>
          pendingWrite.write === null
            ? pendingWrite.optimisticStory === undefined ||
              entries.some(
                (entry) =>
                  entry.storyName === pendingWrite.optimisticStory?.storyName,
              )
              ? entries
              : entries.concat(pendingWrite.optimisticStory)
            : applyConsoleStoryWrite(entries, pendingWrite.write),
        storyEntriesBeforeWrites,
      ),
    [pendingStoryWrites, storyEntriesBeforeWrites],
  );
  const latestConfirmedStoryEntriesRef = useRef(storyEntriesBeforeWrites);
  const latestStoriesGeneratedAtRef = useRef(storiesSnapshot?.generatedAt);
  const storyDeliveryRefreshChainRef = useRef(Promise.resolve());
  latestConfirmedStoryEntriesRef.current = storyEntriesBeforeWrites;
  latestStoriesGeneratedAtRef.current = storiesSnapshot?.generatedAt;
  const storyEntriesWithClosedOverlay = useMemo(
    () =>
      consoleStoryEntriesWithClosedOverlay(
        storyEntries,
        overlayState.overlay,
        storiesSnapshot?.generatedAt ?? null,
      ),
    [storyEntries, overlayState.overlay, storiesSnapshot?.generatedAt],
  );
  const storyTabBadgeCounts = useMemo(() => {
    if (storiesSnapshot === null) {
      return counts;
    }
    if (effectiveStoryStatuses.length === 0) {
      return counts;
    }
    return {
      ...counts,
      stories: buildConsoleStoryRenderEntries({
        stories: storyEntriesWithClosedOverlay.filter(
          (s) => !hideArchived || s.color !== 'GRAY',
        ),
        effectiveStatusSelection: effectiveStoryStatuses,
        showDone,
        hideTriggered,
        hideEmptyStories,
      }).length,
    };
  }, [
    counts,
    effectiveStoryStatuses,
    hideArchived,
    hideEmptyStories,
    hideTriggered,
    showDone,
    storiesSnapshot,
    storyEntriesWithClosedOverlay,
  ]);
  const defaultNameWithOwner = storiesSnapshot?.defaultNameWithOwner ?? null;
  createTaskSnapshotRef.current =
    pjcode === null
      ? null
      : {
          pjcode,
          nameWithOwner: defaultNameWithOwner,
          storyEntries,
          agentOptions,
        };
  const createTaskBridge = useMemo<ConsoleCreateTaskBridge>(
    () => ({
      openDialog: (commentKey) => {
        commentCreateSnapshotRef.current = createTaskSnapshotRef.current;
        commentCreateKeyRef.current = commentKey;
        setIsCommentCreateDialogOpen(true);
      },
      closeDialog: () => {
        setIsCommentCreateDialogOpen(false);
      },
      getSnapshot: () => commentCreateSnapshotRef.current,
      isDisplayedProject: (target) =>
        createTaskSnapshotRef.current?.pjcode === target,
      commentCreateTaskRestore,
    }),
    [commentCreateTaskRestore],
  );
  const headerDialogOptions = resolveCreateTaskDialogOptions(
    headerDialogSnapshot,
    { storyEntries, agentOptions },
    (target) => pjcode === target,
  );
  const fleetDialogOptions = resolveCreateTaskDialogOptions(
    fleetDialogSnapshot,
    { storyEntries, agentOptions },
    (target) => pjcode === target,
  );
  const headerDialogNewIssueUrl =
    headerDialogSnapshot?.nameWithOwner != null
      ? `https://github.com/${headerDialogSnapshot.nameWithOwner}/issues/new`
      : null;

  const selectedItemStoryEntry = useMemo<ConsoleStoryEntry | null>(() => {
    if (selectedItem === null) return null;
    if (!selectedItem.labels.includes('story')) return null;
    return storyEntries.find((e) => e.storyName === selectedItem.story) ?? null;
  }, [selectedItem, storyEntries]);

  const handleCreateIssue = useCallback(
    async (storyName: string, title: string): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      if (defaultNameWithOwner === null) {
        throw new Error('No repository configured for this project.');
      }
      const capturedParams = {
        title,
        storyName,
        agentOptionId: null,
        body: null,
        files: [],
      };
      const progress =
        storyListSubmitFailure !== null &&
        !attachmentSubmissionParamsChanged(
          storyListSubmitFailure.params,
          capturedParams,
        )
          ? storyListSubmitFailure.progress
          : createEmptyAttachmentSubmissionProgress();
      setCreateIssueNotice(null);
      try {
        await createIssueWithAttachments(
          pjcode,
          defaultNameWithOwner,
          capturedParams,
          progress,
          (notice) => {
            if (!notice.retriedAutomatically) {
              setCreateIssueNotice({
                issueUrl: notice.issueUrl,
                displayMessage: notice.displayMessage,
              });
            }
          },
        );
        setStoryListSubmitFailure(
          progress.postCreationStepsIncomplete === true
            ? { params: capturedParams, progress }
            : null,
        );
      } catch (cause: unknown) {
        setStoryListSubmitFailure({ params: capturedParams, progress });
        throw cause;
      }
    },
    [pjcode, defaultNameWithOwner, storyListSubmitFailure],
  );

  const enqueueDurableCreateTask = useCallback(
    (
      pjcodeForTask: string,
      nameWithOwnerForTask: string,
      params: IssueCreateParams,
      actionId: string,
      message: string,
      enqueue: (offline: ConsoleOfflinePayload[]) => void,
    ): void => {
      const offline = createTaskOfflinePayloads(
        pjcodeForTask,
        nameWithOwnerForTask,
        params,
        actionId,
      );
      if (params.files.length === 0) {
        enqueue(offline);
        return;
      }
      attachmentBlobStore.putAttachments(actionId, params.files).then(
        () => enqueue(offline),
        (cause: unknown) => {
          const [request] = offline;
          actionQueue.persistFailedSubmit({
            ...request,
            id: actionId,
            actionId,
            message,
            color: 'blue',
            enqueuedAt: Date.now(),
            failedReason: `The attachments could not be saved in this browser: ${cause instanceof Error ? cause.message : String(cause)}`,
          });
        },
      );
    },
    [actionQueue],
  );

  const restoreCreateTaskDraftOnUndo = useCallback(
    (
      sourceDialog: IssueCreateSourceDialog,
      snapshot: ConsoleCreateTaskDialogSnapshot | null,
      params: IssueCreateParams,
      commentKey: string | null,
    ): void => {
      const draft: ConsoleCreateTaskDraft = {
        title: params.title,
        body: params.body,
        storyName: params.storyName,
        agentOptionId: params.agentOptionId,
        files: params.files,
      };
      if (sourceDialog === 'header') {
        setDialogDraft(draft);
        if (snapshot !== null) {
          openHeaderCreateDialog(snapshot);
        }
        return;
      }
      if (sourceDialog === 'fleet') {
        setFleetDialogDraft(draft);
        if (snapshot !== null) {
          setFleetDialogSnapshot(snapshot);
        }
        setIsFleetTaskCreateDialogOpen(true);
        return;
      }
      if (commentKey !== null) {
        setCommentCreateTaskRestore({ commentKey, draft });
        setIsCommentCreateDialogOpen(true);
      }
    },
    [openHeaderCreateDialog],
  );

  const handleCreateIssueFromDialog = useCallback(
    (
      { storyName, agentOptionId, title, body, files }: IssueCreateParams,
      sourceDialog: IssueCreateSourceDialog,
      snapshot: ConsoleCreateTaskDialogSnapshot,
    ): Promise<void> => {
      if (snapshot.nameWithOwner === null) {
        return Promise.resolve();
      }
      const capturedPjcode = snapshot.pjcode;
      const capturedNameWithOwner = snapshot.nameWithOwner;
      const createdOutsideDisplayedProject =
        sourceDialog === 'header' && capturedPjcode !== pjcodeRef.current;
      const capturedParams = { title, storyName, agentOptionId, body, files };
      const failureOfCapturedProject =
        dialogSubmitFailure !== null &&
        dialogSubmitFailure.pjcode === capturedPjcode
          ? dialogSubmitFailure
          : null;
      const progress =
        failureOfCapturedProject !== null &&
        !attachmentSubmissionParamsChanged(
          failureOfCapturedProject.params,
          capturedParams,
        )
          ? failureOfCapturedProject.progress
          : createEmptyAttachmentSubmissionProgress();
      const actionId = progress.actionId ?? generateActionId();
      progress.actionId = actionId;
      setCreateIssueNotice(null);
      const commentKeyAtSubmit =
        sourceDialog === 'comment' ? commentCreateKeyRef.current : null;
      if (sourceDialog === 'comment') {
        setCommentCreateTaskRestore(undefined);
      }
      enqueueDurableCreateTask(
        capturedPjcode,
        capturedNameWithOwner,
        capturedParams,
        actionId,
        `Creating task — "${title}"`,
        (offline) =>
          actionQueue.enqueue({
            message: `Creating task — "${title}"`,
            color: 'blue',
            staysOnCurrentProject: true,
            offline,
            onCancel: () =>
              restoreCreateTaskDraftOnUndo(
                sourceDialog,
                snapshot,
                capturedParams,
                commentKeyAtSubmit,
              ),
            commit: () => {
              persistAttachmentProgress(actionId, progress);
              const notices: string[] = [];
              let ownerActionNoticeRaised = false;
              let automaticRetryError: Error | null = null;
              return createIssueWithAttachments(
                capturedPjcode,
                capturedNameWithOwner,
                capturedParams,
                progress,
                (notice) => {
                  notices.push(notice.message);
                  if (!notice.retriedAutomatically) {
                    ownerActionNoticeRaised = true;
                    setCreateIssueNotice({
                      issueUrl: notice.issueUrl,
                      displayMessage: notice.displayMessage,
                    });
                  }
                },
              )
                .then(() => {
                  if (hasPendingAttachmentWork(notices, progress)) {
                    const pendingWorkError = attachmentSubmissionError(
                      notices,
                      progress,
                    );
                    if (!ownerActionNoticeRaised) {
                      automaticRetryError = pendingWorkError;
                    }
                    throw pendingWorkError;
                  }
                  if (
                    pjcodeRef.current !== capturedPjcode &&
                    !createdOutsideDisplayedProject
                  ) {
                    return;
                  }
                  if (progress.postCreationStepsIncomplete === true) {
                    setDialogSubmitFailure({
                      pjcode: capturedPjcode,
                      params: capturedParams,
                      reason: null,
                      unresolved: false,
                      progress,
                    });
                    return;
                  }
                  setDialogSubmitFailure((current) =>
                    current?.progress === progress ? null : current,
                  );
                })
                .catch((cause: unknown) => {
                  progress.onProgress?.(progress);
                  if (
                    pjcodeRef.current === capturedPjcode ||
                    createdOutsideDisplayedProject
                  ) {
                    const retriedAutomaticallyOnly =
                      cause === automaticRetryError;
                    setDialogSubmitFailure({
                      pjcode: capturedPjcode,
                      params: capturedParams,
                      reason: retriedAutomaticallyOnly
                        ? null
                        : cause instanceof Error
                          ? cause.message
                          : String(cause),
                      unresolved:
                        !retriedAutomaticallyOnly &&
                        cause instanceof TaskCreationUnconfirmedError,
                      progress,
                    });
                    const headerDialog = headerDialogRef.current;
                    if (
                      !retriedAutomaticallyOnly &&
                      (!headerDialog.open ||
                        headerDialog.pjcode === snapshot.pjcode)
                    ) {
                      openHeaderCreateDialog(snapshot);
                    }
                  }
                  throw cause;
                });
            },
            advance: () => {},
          }),
      );
      if (sourceDialog === 'header') {
        setDialogDraft(undefined);
      }
      if (sourceDialog === 'fleet') {
        setFleetDialogDraft(undefined);
      }
      return Promise.resolve();
    },
    [
      actionQueue,
      dialogSubmitFailure,
      enqueueDurableCreateTask,
      openHeaderCreateDialog,
      restoreCreateTaskDraftOnUndo,
    ],
  );

  const handleCreateFleetTaskFromDialog = useCallback(
    (
      { title, body, storyName, agentOptionId, files }: IssueCreateParams,
      sourceDialog: IssueCreateSourceDialog,
    ): Promise<void> => {
      if (fleetTaskCreateUrl === null || pjcode === null) {
        return Promise.resolve();
      }
      const match = fleetTaskCreateUrl.match(/github\.com\/([^/]+\/[^/]+)/);
      if (match === null) {
        return Promise.resolve();
      }
      const nameWithOwner = match[1];
      const capturedPjcode = pjcode;
      const capturedParams = { title, storyName, agentOptionId, body, files };
      const progress =
        fleetDialogSubmitFailure !== null &&
        !attachmentSubmissionParamsChanged(
          fleetDialogSubmitFailure.params,
          capturedParams,
        )
          ? fleetDialogSubmitFailure.progress
          : createEmptyAttachmentSubmissionProgress();
      const actionId = progress.actionId ?? generateActionId();
      progress.actionId = actionId;
      setCreateIssueNotice(null);
      const commentKeyAtSubmit =
        sourceDialog === 'comment' ? commentCreateKeyRef.current : null;
      if (sourceDialog === 'comment') {
        setCommentCreateTaskRestore(undefined);
      }
      const snapshotForUndo =
        sourceDialog === 'header'
          ? headerDialogSnapshot
          : sourceDialog === 'fleet'
            ? fleetDialogSnapshot
            : null;
      enqueueDurableCreateTask(
        capturedPjcode,
        nameWithOwner,
        capturedParams,
        actionId,
        `Creating task — "${title}"`,
        (offline) =>
          actionQueue.enqueue({
            message: `Creating task — "${title}"`,
            color: 'blue',
            staysOnCurrentProject: true,
            offline,
            onCancel: () =>
              restoreCreateTaskDraftOnUndo(
                sourceDialog,
                snapshotForUndo,
                capturedParams,
                commentKeyAtSubmit,
              ),
            commit: () => {
              persistAttachmentProgress(actionId, progress);
              const notices: string[] = [];
              let ownerActionNoticeRaised = false;
              let automaticRetryError: Error | null = null;
              return createIssueWithAttachments(
                capturedPjcode,
                nameWithOwner,
                capturedParams,
                progress,
                (notice) => {
                  notices.push(notice.message);
                  if (!notice.retriedAutomatically) {
                    ownerActionNoticeRaised = true;
                    setCreateIssueNotice({
                      issueUrl: notice.issueUrl,
                      displayMessage: notice.displayMessage,
                    });
                  }
                },
              )
                .then(() => {
                  if (hasPendingAttachmentWork(notices, progress)) {
                    const pendingWorkError = attachmentSubmissionError(
                      notices,
                      progress,
                    );
                    if (!ownerActionNoticeRaised) {
                      automaticRetryError = pendingWorkError;
                    }
                    throw pendingWorkError;
                  }
                  if (pjcodeRef.current !== capturedPjcode) return;
                  if (progress.postCreationStepsIncomplete === true) {
                    setFleetDialogSubmitFailure({
                      params: capturedParams,
                      reason: null,
                      unresolved: false,
                      progress,
                    });
                    return;
                  }
                  setFleetDialogSubmitFailure((current) =>
                    current?.progress === progress ? null : current,
                  );
                })
                .catch((cause: unknown) => {
                  progress.onProgress?.(progress);
                  if (pjcodeRef.current === capturedPjcode) {
                    const retriedAutomaticallyOnly =
                      cause === automaticRetryError;
                    setFleetDialogSubmitFailure({
                      params: capturedParams,
                      reason: retriedAutomaticallyOnly
                        ? null
                        : cause instanceof Error
                          ? cause.message
                          : String(cause),
                      unresolved:
                        !retriedAutomaticallyOnly &&
                        cause instanceof TaskCreationUnconfirmedError,
                      progress,
                    });
                    if (!retriedAutomaticallyOnly) {
                      if (sourceDialog === 'comment') {
                        setFleetDialogSnapshot(
                          commentCreateSnapshotRef.current,
                        );
                      }
                      setIsFleetTaskCreateDialogOpen(true);
                    }
                  }
                  throw cause;
                });
            },
            advance: () => {},
          }),
      );
      if (sourceDialog === 'header') {
        setDialogDraft(undefined);
      }
      if (sourceDialog === 'fleet') {
        setFleetDialogDraft(undefined);
      }
      return Promise.resolve();
    },
    [
      fleetTaskCreateUrl,
      pjcode,
      actionQueue,
      fleetDialogSubmitFailure,
      enqueueDurableCreateTask,
      restoreCreateTaskDraftOnUndo,
      headerDialogSnapshot,
      fleetDialogSnapshot,
    ],
  );

  const applyStoryListFromServer =
    useCallback(async (): Promise<ConsoleTabSnapshot | null> => {
      const fresh = await refreshSingleTab('stories');
      if (fresh === null) return null;
      setLocalStoryEntriesOverride((previous) => {
        if (
          previous === null ||
          previous.pjcode !== pjcode ||
          previous.generatedAt === undefined
        ) {
          return previous;
        }
        return Date.parse(fresh.generatedAt) >= Date.parse(previous.generatedAt)
          ? null
          : previous;
      });
      return fresh;
    }, [pjcode, refreshSingleTab]);

  const showStoryEntriesAtOnce = useCallback(
    (stories: ConsoleStoryEntry[], generatedAt?: string): void => {
      setLocalStoryEntriesOverride({
        pjcode,
        generatedAt: generatedAt ?? latestStoriesGeneratedAtRef.current,
        stories,
      });
    },
    [pjcode],
  );

  useEffect(
    () =>
      subscribeConsoleActionDelivered((action) => {
        storyDeliveryRefreshChainRef.current =
          storyDeliveryRefreshChainRef.current
            .then(async () => {
              const deliveredPendingWrite = [
                ...pendingStoryWritesRef.current,
              ].find((pendingWrite) => pendingWrite.actionId === action.id);
              if (deliveredPendingWrite === undefined) return;
              try {
                await applyStoryListFromServer();
              } catch (error: unknown) {
                console.error(
                  'Failed to refresh stories after delivered write:',
                  error,
                );
              } finally {
                const remainingPendingWrites =
                  pendingStoryWritesRef.current.filter(
                    (pendingWrite) =>
                      pendingWrite.id !== deliveredPendingWrite.id,
                  );
                flushSync(() => {
                  pendingStoryWritesRef.current = remainingPendingWrites;
                  setPendingStoryWrites(remainingPendingWrites);
                });
              }
            })
            .catch((error: unknown) => {
              console.error('Failed to process delivered story write:', error);
            });
      }),
    [applyStoryListFromServer],
  );

  useEffect(
    () =>
      subscribeConsolePersistedSubmitFailure((action) => {
        if (
          action.storyWrite === undefined &&
          action.optimisticStory === undefined
        ) {
          return;
        }
        const remainingPendingWrites = pendingStoryWritesRef.current.filter(
          (pendingWrite) => pendingWrite.actionId !== action.id,
        );
        pendingStoryWritesRef.current = remainingPendingWrites;
        setPendingStoryWrites(remainingPendingWrites);
        void applyStoryListFromServer().catch((error: unknown) => {
          console.error(
            'Failed to refresh stories after failed persisted write:',
            error,
          );
        });
      }),
    [applyStoryListFromServer],
  );

  const storyCommitChainRef = useRef(Promise.resolve());
  const storyOfflinePayload = useCallback(
    (
      apiPath: string,
      requestBody: Record<string, unknown>,
    ): Omit<ConsoleOfflinePayload, 'id'> => ({
      itemUrl: `https://github.com/${defaultNameWithOwner ?? pjcode ?? ''}`,
      projectItemId: '',
      itemNumber: 0,
      itemTitle: null,
      repo: defaultNameWithOwner ?? '',
      nameWithOwner: defaultNameWithOwner ?? '',
      isPr: false,
      apiPath,
      requestBody,
    }),
    [defaultNameWithOwner, pjcode],
  );
  const enqueueStoryWrite = useCallback(
    (
      write: ConsoleStoryWrite | null,
      message: string,
      offline: Omit<ConsoleOfflinePayload, 'id'>,
      onUncommitted?: (outcome: 'undone' | 'failed') => void,
      optimisticStory?: ConsoleStoryEntry,
    ): string => {
      const pendingWriteId = `${Date.now()}-${Math.random()}`;
      const actionId = generateActionId();
      const sequence = ++nextStoryWriteSequenceRef.current;
      if (write !== null || optimisticStory !== undefined) {
        pendingStoryWritesRef.current = [
          ...pendingStoryWritesRef.current,
          { id: pendingWriteId, actionId, sequence, write, optimisticStory },
        ];
        setPendingStoryWrites((previous) => [
          ...previous,
          { id: pendingWriteId, actionId, sequence, write, optimisticStory },
        ]);
      }
      const removePendingWrite = (removeEarlierReorders = false): void => {
        setPendingStoryWrites((previous) => {
          const remainingPendingWrites = previous.filter(
            (pendingWrite) =>
              pendingWrite.id !== pendingWriteId &&
              (!removeEarlierReorders ||
                pendingWrite.sequence > sequence ||
                pendingWrite.write?.type !== 'reorder'),
          );
          pendingStoryWritesRef.current = remainingPendingWrites;
          return remainingPendingWrites;
        });
      };
      actionQueue.enqueue({
        message,
        color: 'blue',
        advance: () => {},
        commit: async () => {},
        staysOnCurrentProject: true,
        allowConcurrentCommit: true,
        commitWithActionId: async () => {
          const previousCommit = storyCommitChainRef.current;
          let releaseAcceptance: () => void = () => {};
          const acceptance = new Promise<void>((resolve) => {
            releaseAcceptance = resolve;
          });
          const unsubscribeAcceptance = subscribeConsoleActionAccepted(
            (acceptedId) => {
              if (acceptedId !== actionId) return;
              releaseAcceptance();
              unsubscribeAcceptance();
            },
          );
          const currentCommit = previousCommit
            .catch(() => undefined)
            .then(async () => {
              try {
                const response = await postConsoleOperation(offline.apiPath, {
                  ...offline.requestBody,
                  actionId,
                });
                const result =
                  typeof response === 'object' &&
                  response !== null &&
                  'stories' in response &&
                  Array.isArray(response.stories)
                    ? response.stories
                    : null;
                const returnedGeneratedAt =
                  typeof response === 'object' &&
                  response !== null &&
                  'generatedAt' in response &&
                  typeof response.generatedAt === 'string'
                    ? response.generatedAt
                    : undefined;
                const deliveredPendingWrite =
                  pendingStoryWritesRef.current.find(
                    (pendingWrite) => pendingWrite.actionId === actionId,
                  );
                const shouldShowReturnedStories =
                  deliveredPendingWrite !== undefined &&
                  deliveredPendingWrite.sequence >
                    lastShownStoryWriteSequenceRef.current;
                let shouldRemoveEarlierReorders = false;
                try {
                  let fresh: ConsoleTabSnapshot | null = null;
                  if (result === null) {
                    fresh = await applyStoryListFromServer();
                  } else {
                    const returnedStories = consoleStoryEntriesFromWriteResult(
                      result,
                      latestConfirmedStoryEntriesRef.current,
                    );
                    if (returnedStories !== null && shouldShowReturnedStories) {
                      shouldRemoveEarlierReorders = true;
                      lastShownStoryWriteSequenceRef.current =
                        deliveredPendingWrite?.sequence ??
                        lastShownStoryWriteSequenceRef.current;
                      showStoryEntriesAtOnce(
                        returnedStories,
                        returnedGeneratedAt,
                      );
                      await Promise.resolve();
                      fresh = await applyStoryListFromServer();
                    } else if (write?.type === 'update_description') {
                      showStoryEntriesAtOnce(
                        applyConsoleStoryWrite(
                          latestConfirmedStoryEntriesRef.current,
                          write,
                        ),
                        returnedGeneratedAt,
                      );
                      await Promise.resolve();
                      fresh = await applyStoryListFromServer();
                    } else {
                      fresh = await applyStoryListFromServer();
                    }
                  }
                  const serverReachedWrite =
                    returnedGeneratedAt === undefined ||
                    (fresh !== null &&
                      Date.parse(fresh.generatedAt) >=
                        Date.parse(returnedGeneratedAt));
                  if (!serverReachedWrite) {
                    return;
                  }
                } catch (refreshError: unknown) {
                  console.error(
                    'Failed to refresh stories after write:',
                    refreshError,
                  );
                }
                removePendingWrite(shouldRemoveEarlierReorders);
              } catch (error: unknown) {
                if (!isHeldOfflineCommitFailure(error, 0, 1)) {
                  setLocalStoryEntriesOverride(null);
                  try {
                    await applyStoryListFromServer();
                  } catch (refreshError: unknown) {
                    console.error(
                      'Failed to refresh stories after failed write:',
                      refreshError,
                    );
                  }
                }
                throw error;
              } finally {
                releaseAcceptance();
                unsubscribeAcceptance();
              }
            });
          storyCommitChainRef.current = acceptance;
          try {
            await currentCommit;
          } catch (error) {
            if (!isHeldOfflineCommitFailure(error, 0, 1)) {
              removePendingWrite();
              onUncommitted?.('failed');
            }
            throw error;
          }
        },
        offline: [
          {
            ...offline,
            id: actionId,
            storyWrite: write,
            optimisticStory,
          },
        ],
        revertOptimistic: () => {
          removePendingWrite();
          setLocalStoryEntriesOverride(null);
          void applyStoryListFromServer().catch((error: unknown) => {
            console.error(
              'Failed to refresh stories after reverted write:',
              error,
            );
          });
        },
        onUncommitted: (outcome) => {
          if (outcome.status === 'undone' || outcome.status === 'failed') {
            removePendingWrite();
            setLocalStoryEntriesOverride(null);
            onUncommitted?.(outcome.status);
          }
        },
      });
      return pendingWriteId;
    },
    [actionQueue, applyStoryListFromServer, showStoryEntriesAtOnce],
  );

  const handleReorderStory = useCallback(
    async (
      storyOptionId: string,
      direction: 'up' | 'down',
      targetStoryOptionId?: string,
    ): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      const storyName =
        storyEntries.find((entry) => entry.storyOptionId === storyOptionId)
          ?.storyName ?? storyOptionId;
      enqueueStoryWrite(
        { type: 'reorder', storyOptionId, direction, targetStoryOptionId },
        `Story moved ${direction === 'up' ? 'up' : 'down'} — ${storyName}`,
        storyOfflinePayload(REORDER_STORY_OPERATION_PATH, {
          pjcode,
          storyOptionId,
          direction,
          ...(targetStoryOptionId === undefined ? {} : { targetStoryOptionId }),
        }),
      );
    },
    [pjcode, storyEntries, enqueueStoryWrite, storyOfflinePayload],
  );

  const handleSortStoriesByColor = useCallback(async (): Promise<void> => {
    if (pjcode === null) {
      throw new Error('No project specified in the URL path.');
    }
    enqueueStoryWrite(
      { type: 'sort_by_color' },
      'Stories sorted by color',
      storyOfflinePayload(SORT_STORIES_BY_COLOR_OPERATION_PATH, { pjcode }),
    );
  }, [pjcode, enqueueStoryWrite, storyOfflinePayload]);

  const handleStoryAdd = useCallback(
    async (storyName: string, color: ConsoleColor): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      enqueueStoryWrite(
        null,
        `Story added — ${storyName}`,
        storyOfflinePayload(ADD_STORY_OPERATION_PATH, {
          pjcode,
          storyName,
          color,
        }),
        undefined,
        {
          storyName,
          storyOptionId: generateActionId(),
          color,
          description: '',
          openItemCount: 0,
          storyViewUrl: null,
          items: [],
        },
      );
    },
    [pjcode, enqueueStoryWrite, storyOfflinePayload],
  );

  const handleStoryTaskCreateEdit = useCallback(
    (storyName: string, title: string): void => {
      const snapshot = createTaskSnapshotRef.current;
      if (snapshot === null) {
        return;
      }
      setDialogDraft({ title, body: null, storyName, agentOptionId: null });
      openHeaderCreateDialog(snapshot);
    },
    [openHeaderCreateDialog],
  );

  const [storyColorErrors, setStoryColorErrors] = useState<
    Record<string, string>
  >({});

  const handleSelectColor = useCallback(
    (storyOptionId: string, newColor: ConsoleColor): void => {
      const originalEntry = storyEntries.find(
        (e) => e.storyOptionId === storyOptionId,
      );
      if (pjcode === null || defaultNameWithOwner === null) {
        setStoryColorErrors((previous) => ({
          ...previous,
          [storyOptionId]: 'No project or repository configured.',
        }));
        return;
      }
      setStoryColorErrors((previous) => {
        const next = { ...previous };
        delete next[storyOptionId];
        return next;
      });
      const storyName = originalEntry?.storyName ?? storyOptionId;
      enqueueStoryWrite(
        { type: 'color', storyOptionId, color: newColor },
        `Story color changed — ${storyName}`,
        storyOfflinePayload(STORY_COLOR_OPERATION_PATH, {
          pjcode,
          storyOptionId,
          newColor,
          nameWithOwner: defaultNameWithOwner,
        }),
      );
    },
    [
      pjcode,
      defaultNameWithOwner,
      storyEntries,
      enqueueStoryWrite,
      storyOfflinePayload,
    ],
  );

  const handleStoryDelete = useCallback(
    async (storyOptionId: string): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      const storyName =
        storyEntries.find((entry) => entry.storyOptionId === storyOptionId)
          ?.storyName ?? storyOptionId;
      enqueueStoryWrite(
        { type: 'delete', storyOptionId },
        `Story deleted — ${storyName}`,
        storyOfflinePayload(DELETE_STORY_OPERATION_PATH, {
          pjcode,
          storyOptionId,
        }),
      );
    },
    [pjcode, storyEntries, enqueueStoryWrite, storyOfflinePayload],
  );

  const handleStoryRename = useCallback(
    async (storyOptionId: string, newName: string): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      enqueueStoryWrite(
        { type: 'rename', storyOptionId, newName },
        `Story renamed — ${newName}`,
        storyOfflinePayload(STORY_RENAME_OPERATION_PATH, {
          pjcode,
          storyOptionId,
          newName,
        }),
      );
    },
    [pjcode, enqueueStoryWrite, storyOfflinePayload],
  );

  const handleStoryUpdateDescription = useCallback(
    async (storyOptionId: string, newDescription: string): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      const storyName =
        storyEntries.find((entry) => entry.storyOptionId === storyOptionId)
          ?.storyName ?? storyOptionId;
      enqueueStoryWrite(
        { type: 'update_description', storyOptionId, newDescription },
        `Story description saved — ${storyName}`,
        storyOfflinePayload(UPDATE_STORY_DESCRIPTION_PATH, {
          pjcode,
          storyOptionId,
          description: newDescription,
        }),
      );
    },
    [pjcode, storyEntries, enqueueStoryWrite, storyOfflinePayload],
  );

  const latestStorySnapshotRef = useRef({
    generatedAt: storiesSnapshot?.generatedAt,
    pendingAppliedStoryEntries,
  });
  useEffect(() => {
    latestStorySnapshotRef.current = {
      generatedAt: storiesSnapshot?.generatedAt,
      pendingAppliedStoryEntries,
    };
  });

  const handleSetTaskStory = useCallback(
    (item: ConsoleListItem, option: ConsoleFieldOption): Promise<void> => {
      setLocalStoryEntriesOverride((previous) => {
        const latest = latestStorySnapshotRef.current;
        const baseEntries =
          previous !== null &&
          previous.pjcode === pjcode &&
          previous.generatedAt === latest.generatedAt
            ? previous.stories
            : latest.pendingAppliedStoryEntries;
        return {
          pjcode,
          generatedAt: latest.generatedAt,
          stories: moveTaskToStory(baseEntries, item.projectItemId, option),
        };
      });
      const actionId = generateActionId();
      handleQueueAction({
        kind: { type: 'set_story', optionName: option.name },
        item,
        skipAdvance: true,
        allowConcurrentCommit: true,
        commit: async () => {
          const storySetAtMs = consoleStorySetAtMsRead(
            await operations.setStory(item, option, actionId),
          );
          if (storySetAtMs !== undefined) {
            setPendingStoryMoves((previous) => [
              ...previous,
              {
                projectItemId: item.projectItemId,
                target: option,
                storySetAtMs,
              },
            ]);
          }
        },
        commitWithActionId: async () => {
          try {
            const storySetAtMs = consoleStorySetAtMsRead(
              await operations.setStory(item, option, actionId),
            );
            if (storySetAtMs !== undefined) {
              setPendingStoryMoves((previous) => [
                ...previous,
                {
                  projectItemId: item.projectItemId,
                  target: option,
                  storySetAtMs,
                },
              ]);
            }
          } catch (caught: unknown) {
            if (!isHeldOfflineCommitFailure(caught, 0, 1)) {
              setLocalStoryEntriesOverride(null);
            }
            throw caught;
          }
        },
        offline: [
          buildTriageOfflinePayload(pjcode ?? '', item, 'set_story', {
            storyOptionId: option.id,
            actionId,
          }),
        ],
        onUncommitted: (outcome) => {
          if (outcome.status === 'undone') {
            setLocalStoryEntriesOverride(null);
          }
        },
      });
      return Promise.resolve();
    },
    [handleQueueAction, operations, pjcode],
  );

  const patchStoryTaskOptimistically = useCallback(
    (projectItemId: string, patch: Partial<ConsoleListItem>): void => {
      setLocalStoryEntriesOverride((previous) => {
        const latest = latestStorySnapshotRef.current;
        const baseEntries =
          previous !== null &&
          previous.pjcode === pjcode &&
          previous.generatedAt === latest.generatedAt
            ? previous.stories
            : latest.pendingAppliedStoryEntries;
        return {
          pjcode,
          generatedAt: latest.generatedAt,
          stories: patchTaskInStories(baseEntries, projectItemId, patch),
        };
      });
    },
    [pjcode],
  );

  const applyStoryTaskChange = useCallback(
    (
      item: ConsoleListItem,
      kind: ConsoleActionKind,
      patch: Partial<ConsoleListItem>,
      revertPatch: Partial<ConsoleListItem>,
      commit: (actionId: string) => Promise<void>,
      offline: (actionId: string) => ConsoleOfflinePayload,
    ): Promise<void> => {
      patchStoryTaskOptimistically(item.projectItemId, patch);
      const actionId = generateActionId();
      handleQueueAction({
        kind,
        item,
        skipAdvance: true,
        commit: async () => {
          try {
            await commit(actionId);
          } catch (caught: unknown) {
            patchStoryTaskOptimistically(item.projectItemId, revertPatch);
            throw caught;
          }
        },
        commitWithActionId: async () => {
          try {
            await commit(actionId);
          } catch (caught: unknown) {
            patchStoryTaskOptimistically(item.projectItemId, revertPatch);
            throw caught;
          }
        },
        offline: [offline(actionId)],
        onUncommitted: (outcome) => {
          if (outcome.status === 'undone') {
            patchStoryTaskOptimistically(item.projectItemId, revertPatch);
          }
        },
      });
      return Promise.resolve();
    },
    [handleQueueAction, patchStoryTaskOptimistically],
  );

  const handleSetTaskAgent = useCallback(
    (item: ConsoleListItem, option: ConsoleFieldOption): Promise<void> =>
      applyStoryTaskChange(
        item,
        { type: 'set_agent', optionName: option.name },
        { agent: option.name, agentOptionId: option.id },
        { agent: item.agent, agentOptionId: item.agentOptionId ?? null },
        (actionId) => operations.setAgent(item, option, actionId),
        (actionId) =>
          buildTriageOfflinePayload(pjcode ?? '', item, 'set_agent', {
            agentOptionId: option.id,
            actionId,
          }),
      ),
    [applyStoryTaskChange, operations, pjcode],
  );

  const handleSetTaskStatus = useCallback(
    (item: ConsoleListItem, option: ConsoleFieldOption): Promise<void> =>
      applyStoryTaskChange(
        item,
        { type: 'set_status', optionName: option.name },
        { status: option.name },
        { status: item.status },
        (actionId) => operations.setStatus(item, option, actionId),
        (actionId) =>
          buildTriageOfflinePayload(pjcode ?? '', item, 'set_status', {
            statusName: option.name,
            actionId,
          }),
      ),
    [applyStoryTaskChange, operations, pjcode],
  );

  const handleSetTaskDependedIssueUrl = useCallback(
    (item: ConsoleListItem, dependedIssueUrl: string): Promise<void> =>
      applyStoryTaskChange(
        item,
        { type: 'set_depended_issue_url' },
        {
          dependedIssueUrls: parseDependedIssueUrlsInput(dependedIssueUrl),
        },
        { dependedIssueUrls: item.dependedIssueUrls },
        (actionId) =>
          operations.replaceDependedIssueUrl(
            item,
            dependedIssueUrl,
            undefined,
            undefined,
            actionId,
          ),
        (actionId) => ({
          ...buildSetDependedIssueUrlOfflinePayload(
            pjcode ?? '',
            item,
            dependedIssueUrl,
            actionId,
          ),
        }),
      ),
    [applyStoryTaskChange, operations, pjcode],
  );

  const handleSetTaskNextActionDate = useCallback(
    (item: ConsoleListItem, nextActionDate: string): Promise<void> =>
      applyStoryTaskChange(
        item,
        { type: 'set_next_action_date' },
        {
          nextActionDate:
            nextActionDate === '' ? null : `${nextActionDate}T00:00:00.000Z`,
        },
        { nextActionDate: item.nextActionDate },
        (actionId) =>
          operations.setNextActionDateValue(item, nextActionDate, actionId),
        (actionId) =>
          buildTriageOfflinePayload(
            pjcode ?? '',
            item,
            'set_next_action_date',
            {
              nextActionDate,
              actionId,
            },
          ),
      ),
    [applyStoryTaskChange, operations, pjcode],
  );

  const handleSetTaskNextActionHour = useCallback(
    (item: ConsoleListItem, nextActionHour: number | null): Promise<void> =>
      applyStoryTaskChange(
        item,
        { type: 'set_next_action_hour' },
        { nextActionHour },
        { nextActionHour: item.nextActionHour },
        (actionId) =>
          operations.setNextActionHourValue(item, nextActionHour, actionId),
        (actionId) =>
          buildTriageOfflinePayload(
            pjcode ?? '',
            item,
            'set_next_action_hour',
            {
              nextActionHour,
              actionId,
            },
          ),
      ),
    [applyStoryTaskChange, operations, pjcode],
  );

  const [shownStoryRowFields, setShownStoryRowFields] = useState<
    ConsoleStoryRowField[]
  >(() => parseShownConsoleStoryRowFieldsFromSearch(window.location.search));
  const hiddenStoryRowFields = useMemo(
    () => hiddenConsoleStoryRowFields(shownStoryRowFields),
    [shownStoryRowFields],
  );

  const handleToggleStoryRowField = useCallback(
    (field: ConsoleStoryRowField): void => {
      setShownStoryRowFields((previous) =>
        toggleConsoleStoryRowField(previous, field),
      );
    },
    [],
  );

  useEffect(() => {
    if (activeTab !== 'stories') {
      return;
    }
    const search = formatShownConsoleStoryRowFieldsIntoSearch(
      window.location.search,
      shownStoryRowFields,
    );
    if (search !== window.location.search) {
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${search}${window.location.hash}`,
      );
    }
  }, [activeTab, shownStoryRowFields]);

  const prsTabSummaries = useMemo(
    () =>
      Object.fromEntries(
        pendingItems.map((item) => [
          item.projectItemId,
          item.executiveSummary ?? null,
        ]),
      ),
    [pendingItems],
  );

  const handleOkAndAwaitingWorkspaceFromList = useCallback(
    (item: ConsoleListItem, option: ConsoleFieldOption): void => {
      handleQueueAction({
        kind: { type: 'ok_and_awaiting_workspace' },
        item,
        commit: (sentStepCount) =>
          operations.okAndMoveToAwaitingWorkspace(item, option, sentStepCount),
        commitWithActionId: (sentStepCount, actionId) =>
          operations.okAndMoveToAwaitingWorkspace(
            item,
            option,
            sentStepCount,
            actionId,
          ),
        offline:
          pjcode !== null
            ? okAndAwaitingWorkspaceOfflinePayloadsBuild(pjcode, item, option)
            : undefined,
        skipAdvance: true,
        overlayPatch: {
          done: true,
          status: { name: option.name, color: option.color },
        },
      });
    },
    [handleQueueAction, operations, pjcode],
  );

  const handleSaveMaxSettings = useCallback(() => {
    awaitingOwnerListVisibilitySettings.save();
    commentFoldSettings.save();
    void projectSettings.save();
  }, [
    awaitingOwnerListVisibilitySettings,
    commentFoldSettings,
    projectSettings,
  ]);

  const offlineSubmitBarState = resolveConsoleOfflineSubmitBarState({
    isOnline: actionQueue.consoleOnline,
    queued: offlineBarQueued,
    failed: offlineBarFailed,
    flush: actionQueue.consoleFlushProgress,
  });
  const offlineSubmitBar = (
    <ConsoleOfflineSubmitBar
      isOnline={actionQueue.consoleOnline}
      dataGeneratedAt={generatedAt}
      nextCheckAt={actionQueue.consoleNextCheckAt}
      queued={offlineBarQueued}
      failed={offlineBarFailed}
      flush={actionQueue.consoleFlushProgress}
      onRetry={actionQueue.retryFailedSubmit}
      onRetryAll={actionQueue.retryAllFailedSubmits}
      onDiscard={actionQueue.discardSubmit}
    />
  );

  return (
    <main className="console-app">
      <ConsoleActionToastStack
        pendingEntries={actionQueue.pending}
        errorEntries={actionQueue.error}
        displayLimit={4}
        onUndo={handleUndoPress}
        onDismiss={actionQueue.dismiss}
        onDismissError={actionQueue.dismissError}
      />
      {createIssueNotice !== null && (
        <div className="console-create-issue-notice" role="status">
          {createIssueNotice.displayMessage}
          <button
            type="button"
            className="console-create-issue-notice-dismiss"
            onClick={() => setCreateIssueNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      <ConsoleCreatedTaskUrlToastStack
        urls={createdTaskUrls}
        onDismiss={dismissCreatedTaskUrl}
      />
      {projectSettings.isOpen && (
        <ConsoleProjectSettingsModalScreen
          pjcodes={pjcodes}
          inputValues={projectSettings.inputValues}
          onChangeInput={projectSettings.changeInput}
          isLoading={projectSettings.isLoading}
          isSaving={projectSettings.isSaving}
          error={projectSettings.error}
          nameWithOwnerByPjcode={nameWithOwnerByPjcode}
          showExecutiveSummaryAndActionButtonOnAwaitingOwnerList={
            awaitingOwnerListVisibilitySettings.draftShowExecutiveSummaryAndActionButton
          }
          onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList={
            awaitingOwnerListVisibilitySettings.toggleDraft
          }
          commentOldestCount={commentFoldSettings.draft.oldestCount}
          commentLatestCount={commentFoldSettings.draft.latestCount}
          onChangeCommentOldestCount={
            commentFoldSettings.changeDraftOldestCount
          }
          onChangeCommentLatestCount={
            commentFoldSettings.changeDraftLatestCount
          }
          onSave={handleSaveMaxSettings}
          onClose={projectSettings.close}
        />
      )}
      <ConsoleTabList
        activeTab={activeTab}
        counts={counts}
        badgeCounts={storyTabBadgeCounts}
        loadingTabs={loadingTabs}
        pjcode={pjcode}
        pjcodes={pjcodes}
        disabledPjcodes={disabledPjcodes}
        projectErrors={projectErrors}
        generatedAt={generatedAt}
        fromCache={fromCache}
        lastRefreshedAt={lastRefreshedAt}
        refreshIntervalMs={CONSOLE_TAB_REFRESH_INTERVAL_MS}
        tabHref={navigation.tabHref}
        onSelectTab={selectTab}
        onSelectProject={selectProject}
        heldIndicator={
          offlineSubmitBarState === 'hidden' ? undefined : offlineSubmitBar
        }
        settingsButton={
          <>
            <ConsoleTimerSettingsModalDialog
              isOpen={isSettingsOpen}
              isTimerActive={timerMode}
              timerMode={draftTimerMode}
              projectMinutes={draftProjectMinutes}
              pjcodes={pjcodes}
              isLoadingPjcodes={isLoadingPjcodes}
              projectListError={projectListError}
              saveError={timerSettingsError}
              onRetryProjects={refetchProjectList}
              onOpen={handleOpenSettings}
              onToggleTimerMode={toggleDraftTimerMode}
              onChangeMinutes={changeDraftMinutes}
              onSave={saveSettings}
              onClose={closeSettings}
              timerHeaderInput={timerHeaderInput ?? undefined}
            />
            <button
              type="button"
              className="console-tab-settings-button"
              aria-label="Open settings"
              onClick={projectSettings.open}
            >
              ⚙
            </button>
            {pjcode !== null && (
              <>
                <button
                  type="button"
                  className="console-task-create-button"
                  disabled={
                    defaultNameWithOwner === null || storyEntries.length === 0
                  }
                  onClick={() => {
                    const snapshot = createTaskSnapshotRef.current;
                    if (snapshot !== null) {
                      openHeaderCreateDialog(snapshot);
                    }
                  }}
                  aria-label="Create new task"
                  title="Create new task"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                    <path d="M18.375 2.625a2.121 2.121 0 0 1 3 3L7 18l-4 1 1-4Z" />
                  </svg>
                </button>
                {isDialogOpen && headerDialogSnapshot !== null && (
                  <IssueCreateModalDialog
                    key={visibleDialogSubmitFailure?.progress.actionId ?? 'new'}
                    storyEntries={headerDialogOptions.storyEntries}
                    agentOptions={headerDialogOptions.agentOptions}
                    workflowStoryEntries={workflowStoryEntries ?? undefined}
                    workflowAgentOptions={workflowAgentOptions ?? undefined}
                    initialDestination="project"
                    onSubmitProject={(params) =>
                      handleCreateIssueFromDialog(
                        params,
                        'header',
                        headerDialogSnapshot,
                      )
                    }
                    onSubmitWorkflow={
                      fleetTaskCreateUrl !== null
                        ? (params) =>
                            handleCreateFleetTaskFromDialog(params, 'header')
                        : undefined
                    }
                    onClose={() => {
                      closeHeaderCreateDialog();
                      setDialogSubmitFailure((current) =>
                        current?.unresolved === true ||
                        current?.progress.postCreationStepsIncomplete === true
                          ? current
                          : null,
                      );
                    }}
                    initialDraft={
                      visibleDialogSubmitFailure !== null
                        ? {
                            title: visibleDialogSubmitFailure.params.title,
                            body: visibleDialogSubmitFailure.params.body,
                            storyName:
                              visibleDialogSubmitFailure.params.storyName,
                            agentOptionId:
                              visibleDialogSubmitFailure.params.agentOptionId,
                            files: visibleDialogSubmitFailure.params.files,
                          }
                        : dialogDraft
                    }
                    initialSubmitError={
                      visibleDialogSubmitFailure?.reason ?? null
                    }
                    onDraftChange={setDialogDraft}
                    fleetTaskCreateUrl={fleetTaskCreateUrl}
                    newIssueUrl={headerDialogNewIssueUrl}
                    projectSwitcher={{
                      pjcodes,
                      disabledPjcodes,
                      selectedPjcode: headerDialogSnapshot.pjcode,
                      isLoadingOptions:
                        headerProjectOptionsLoad.status === 'loading',
                      loadError:
                        headerProjectOptionsLoad.status === 'failed'
                          ? `Could not load ${headerDialogSnapshot.pjcode}. Pick the project again.`
                          : null,
                      onSelectProject: selectHeaderDialogProject,
                    }}
                  />
                )}
              </>
            )}
          </>
        }
        projectUrl={pjcode !== null ? (projectUrls?.[pjcode] ?? null) : null}
        onFleetTaskCreate={
          fleetTaskCreateUrl !== null
            ? () => {
                setFleetDialogSnapshot(createTaskSnapshotRef.current);
                setIsFleetTaskCreateDialogOpen(true);
              }
            : null
        }
      />
      <ConsoleUnwrittenOperationsBar operations={unwrittenOperations} />
      {isFleetTaskCreateDialogOpen && (
        <IssueCreateModalDialog
          storyEntries={fleetDialogOptions.storyEntries}
          agentOptions={fleetDialogOptions.agentOptions}
          workflowStoryEntries={workflowStoryEntries ?? undefined}
          workflowAgentOptions={workflowAgentOptions ?? undefined}
          initialDraft={
            fleetDialogSubmitFailure !== null
              ? {
                  title: fleetDialogSubmitFailure.params.title,
                  body: fleetDialogSubmitFailure.params.body,
                  storyName: fleetDialogSubmitFailure.params.storyName,
                  agentOptionId: fleetDialogSubmitFailure.params.agentOptionId,
                  files: fleetDialogSubmitFailure.params.files,
                }
              : fleetDialogDraft
          }
          initialSubmitError={fleetDialogSubmitFailure?.reason ?? null}
          onDraftChange={setFleetDialogDraft}
          initialDestination="workflow"
          onSubmitProject={(params) =>
            fleetDialogSnapshot === null
              ? Promise.resolve()
              : handleCreateIssueFromDialog(
                  params,
                  'fleet',
                  fleetDialogSnapshot,
                )
          }
          onSubmitWorkflow={(params) =>
            handleCreateFleetTaskFromDialog(params, 'fleet')
          }
          onClose={() => {
            setIsFleetTaskCreateDialogOpen(false);
            setFleetDialogSubmitFailure((current) =>
              current?.unresolved === true ||
              current?.progress.postCreationStepsIncomplete === true
                ? current
                : null,
            );
          }}
          containerClassName="console-fleet-task-create-dialog-container"
        />
      )}
      <ConsoleProjectTimerBar
        timerEndsAt={activeSnapshot?.timerEndsAt ?? null}
        timerTotalSeconds={activeSnapshot?.timerTotalSeconds ?? null}
      />
      {activeTab === 'stories' && selectedItem === null ? (
        <div className="console-list-screen">
          <ConsoleStoryReorderableList
            stories={storyEntriesWithClosedOverlay}
            isLoading={isActiveTabLoading}
            error={error}
            hideArchived={hideArchived}
            showDone={showDone}
            onCreateIssue={handleCreateIssue}
            onAddStory={handleStoryAdd}
            onSelectColor={handleSelectColor}
            onToggleHideArchived={handleToggleHideArchived}
            hideTriggered={hideTriggered}
            hideEmptyStories={hideEmptyStories}
            onToggleHideTriggered={handleToggleHideTriggered}
            onToggleHideEmptyStories={handleToggleHideEmptyStories}
            selectedStatuses={displayedStoryStatuses}
            statusOptionNames={storyStatusOptionNames}
            isStatusSelectionDefault={storedStoryStatuses === null}
            onToggleStatus={handleToggleStoryStatus}
            onClearStatuses={handleClearStoryStatuses}
            onReorderStory={handleReorderStory}
            onSortStoriesByColor={handleSortStoriesByColor}
            onDeleteStory={handleStoryDelete}
            onRenameStory={handleStoryRename}
            onUpdateDescription={handleStoryUpdateDescription}
            onStoryTaskCreateEdit={handleStoryTaskCreateEdit}
            optimisticColors={{}}
            optimisticStoryOptionIds={
              new Set(
                pendingStoryWrites.flatMap((pendingWrite) =>
                  pendingWrite.optimisticStory === undefined
                    ? []
                    : [pendingWrite.optimisticStory.storyOptionId],
                ),
              )
            }
            colorChangeInFlight={null}
            colorErrors={storyColorErrors}
            onOpenItem={(item) => navigation.openItem(item.projectItemId)}
            agentOptions={agentOptions}
            statusFieldOptions={statusOptions}
            hiddenRowFields={hiddenStoryRowFields}
            onToggleRowField={handleToggleStoryRowField}
            taskActions={{
              onSetStory: handleSetTaskStory,
              onSetAgent: handleSetTaskAgent,
              onSetStatus: handleSetTaskStatus,
              onSetDependedIssueUrl: handleSetTaskDependedIssueUrl,
              onSetNextActionDate: handleSetTaskNextActionDate,
              onSetNextActionHour: handleSetTaskNextActionHour,
            }}
            searchQuery={storySearchQuery}
            onSearchQueryChange={handleStorySearchQueryChange}
          />
        </div>
      ) : selectedItem === null || pjcode === null ? (
        activeTab === 'queued' ? (
          <div className="console-list-screen">
            <ConsoleQueuedList
              rows={rows}
              storyColors={storyColors}
              statusOptions={statusOptions}
              agentOptions={agentOptions}
              activeItemId={null}
              isLoading={isActiveTabLoading}
              error={error}
              onSelectItem={(item) => navigation.openItem(item.projectItemId)}
            />
          </div>
        ) : activeTab === 'prs' ? (
          <div className="console-list-screen">
            <ConsolePrsAgentFilter
              agentOptions={agentOptions}
              agentCounts={prsAgentCounts}
              selectedAgent={prsAgentFilter}
              onAgentChange={setPrsAgentFilter}
            />
            <ConsoleItemList
              rows={rows}
              storyColors={storyColors}
              statusOptions={statusOptions}
              activeItemId={null}
              isLoading={isActiveTabLoading}
              error={error}
              onSelectItem={(item) => navigation.openItem(item.projectItemId)}
              executiveSummaries={
                awaitingOwnerListVisibilitySettings.showExecutiveSummaryAndActionButton
                  ? prsTabSummaries
                  : undefined
              }
              onOkAndAwaitingWorkspace={
                awaitingOwnerListVisibilitySettings.showExecutiveSummaryAndActionButton
                  ? handleOkAndAwaitingWorkspaceFromList
                  : undefined
              }
            />
          </div>
        ) : (
          <div className="console-list-screen">
            <ConsoleItemList
              rows={rows}
              storyColors={storyColors}
              statusOptions={statusOptions}
              activeItemId={null}
              isLoading={isActiveTabLoading}
              error={error}
              onSelectItem={(item) => navigation.openItem(item.projectItemId)}
            />
          </div>
        )
      ) : (
        <div className="console-detail-screen" ref={detailScreenRef}>
          <ConsoleItemDetailContainer
            key={selectedItem.projectItemId}
            commentFoldSettings={commentFoldSettings.saved}
            onSubmitNetworkFailure={actionQueue.reportNetworkUnavailable}
            consoleOnline={actionQueue.consoleOnline}
            tab={activeTab}
            item={selectedItem}
            caches={caches}
            operations={operations}
            pjcode={pjcode}
            statusOptions={statusOptions}
            storyOptions={storyOptions}
            agentOptions={agentOptions}
            storyEntries={storyEntries}
            storyColors={storyColors}
            storyName={storyNameForSelected}
            storyOptionId={storyOptionIdForSelected}
            overlayStatus={overlayStatusForSelected}
            initialCommentDraft={
              commentDrafts.current.get(selectedItem.projectItemId) ?? ''
            }
            commentDraftRevision={commentDraftRevision}
            onCommentDraftRestored={commentDraftRestored}
            onCommentDraftChange={handleCommentDraftChange}
            onUploadFile={(files) => handleUploadFile(selectedItem, files)}
            onRetryHeldUpload={async (heldId) => {
              const storedRetryNotBeforeEpochMs =
                loadHeldAttachmentRetryTime(heldId);
              if (
                storedRetryNotBeforeEpochMs !== null &&
                Date.now() < storedRetryNotBeforeEpochMs
              ) {
                return JSON.stringify([
                  {
                    fileName: 'held upload',
                    status: 'failed',
                    rateLimited: true,
                    retryNotBeforeEpochMs: storedRetryNotBeforeEpochMs,
                  },
                ]);
              }
              let file: File;
              try {
                [file] = await attachmentBlobStore.loadAttachments(heldId, 1);
              } catch (error: unknown) {
                if (!(error instanceof AttachmentFilesMissingError)) {
                  return heldRetryFailureJson('held upload', error);
                }
                return JSON.stringify([
                  {
                    fileName: 'held upload',
                    status: 'failed',
                    permanent: true,
                    error:
                      error instanceof Error
                        ? error.message
                        : 'held attachment is unavailable',
                  },
                ]);
              }
              try {
                const rawResult = await operations.uploadAttachment(
                  selectedItem,
                  file,
                );
                const parsed: unknown = JSON.parse(rawResult);
                const firstResult = Array.isArray(parsed)
                  ? parsed[0]
                  : undefined;
                if (
                  typeof firstResult === 'object' &&
                  firstResult !== null &&
                  'status' in firstResult &&
                  firstResult.status === 'failed' &&
                  'rateLimited' in firstResult &&
                  firstResult.rateLimited === true
                ) {
                  saveHeldAttachmentRetryTime(
                    heldId,
                    heldRetryTimeFor(
                      'retryNotBeforeEpochMs' in firstResult
                        ? firstResult.retryNotBeforeEpochMs
                        : undefined,
                      Date.now(),
                    ),
                  );
                }
                if (
                  typeof firstResult === 'object' &&
                  firstResult !== null &&
                  'status' in firstResult &&
                  firstResult.status === 'uploaded'
                ) {
                  try {
                    clearHeldAttachmentRetryTime(heldId);
                  } catch (error: unknown) {
                    console.error(error);
                  }
                  try {
                    await discardHeldAttachmentsUnlessReferenced([heldId]);
                  } catch (error: unknown) {
                    console.error(error);
                  }
                }
                return rawResult;
              } catch (error: unknown) {
                if (error instanceof ConsoleAttachmentTransientFailureError) {
                  if (error.retryNotBeforeEpochMs !== null) {
                    saveHeldAttachmentRetryTime(
                      heldId,
                      error.retryNotBeforeEpochMs,
                    );
                  }
                  return heldRetryFailureJson(file.name, error);
                }
                return heldRetryFailureJson(file.name, error);
              }
            }}
            onQueueAction={handleQueueAction}
            onPendingUploadActionStarted={(kind, overlayPatch) => {
              const actedKey = overlayKeyForItem(selectedItem);
              if (actionAdvances(kind, activeTab)) {
                advanceToNext(actedKey);
              }
              overlayState.patchOverlay(actedKey, overlayPatch, activeTab);
            }}
            onPendingUploadActionReverted={() => {
              const actedKey = overlayKeyForItem(selectedItem);
              overlayState.revertOverlayEntry(actedKey);
            }}
            onCommentError={(message, reason) =>
              actionQueue.showError(message, reason)
            }
            onRestoreCommentDraft={restoreCommentDraft}
            onDeleteStory={
              selectedItemStoryEntry !== null
                ? async () => {
                    await handleStoryDelete(
                      selectedItemStoryEntry.storyOptionId,
                    );
                    if (selectedItemKey !== null) {
                      advanceToNext(selectedItemKey);
                    }
                  }
                : null
            }
            storyNameForDeletion={selectedItemStoryEntry?.storyName ?? null}
            createTaskBridge={createTaskBridge}
            onCreateIssueFromComment={
              fleetTaskCreateUrl !== null
                ? {
                    onSubmitProject: (params) => {
                      const snapshot = commentCreateSnapshotRef.current;
                      return snapshot === null
                        ? Promise.resolve()
                        : handleCreateIssueFromDialog(
                            params,
                            'comment',
                            snapshot,
                          );
                    },
                    onSubmitWorkflow: (params) =>
                      handleCreateFleetTaskFromDialog(params, 'comment'),
                  }
                : undefined
            }
          />
        </div>
      )}
    </main>
  );
};
