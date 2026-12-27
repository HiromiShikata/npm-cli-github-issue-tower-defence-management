import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sortFieldOptionsByColor } from '../../../../../../../../domain/entities/FieldOptionColorOrder';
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
import { ConsoleStoryList } from '../components/list/ConsoleStoryList';
import { ConsoleActionToastStack } from '../components/operations/ConsoleActionToastStack';
import { ConsoleCreatedTaskUrlToastStack } from '../components/operations/ConsoleCreatedTaskUrlToastStack';
import {
  ConsoleOfflineSubmitBar,
  type ConsoleOfflineSubmitBarItem,
  formatConsoleOfflineSubmitLabel,
  resolveConsoleOfflineSubmitBarState,
} from '../components/operations/ConsoleOfflineSubmitBar';
import {
  CREATE_TASK_WITH_ATTACHMENTS_PATH,
  setAttachmentTaskDeliverer,
  subscribeConsoleActionDelivered,
  updatePersistedRequestBody,
} from '../hooks/consoleActionDelivery';
import {
  heldRetryFailureJson,
  heldRetryTimeFor,
  uploadOrHoldAttachments,
} from '../hooks/heldAttachments';
import {
  type ConsoleOfflinePayload,
  type ConsoleOfflineQueuedAction,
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
  fetchConsoleProjectCreateOptions,
  isConsoleActiveTabLoading,
  useConsoleTabData,
} from '../hooks/useConsoleTabData';
import { useConsoleTabSelectHandler } from '../hooks/useConsoleTabSelectHandler';
import { useConsoleTimerFirstItemAutoOpen } from '../hooks/useConsoleTimerFirstItemAutoOpen';
import { useConsoleTimerSettings } from '../hooks/useConsoleTimerSettings';
import {
  AttachmentFilesMissingError,
  attachmentBlobStore,
} from '../lib/attachmentBlobStore';
import {
  attachmentMarkdownFromResult,
  ConsoleAttachmentPermanentFailureError,
  ConsoleAttachmentTransientFailureError,
  ConsoleNetworkError,
  ConsoleOperationRejectedError,
  CREATE_ISSUE_OPERATION_PATH,
  encodeAttachmentContent,
  postConsoleAddStory,
  postConsoleAttachment,
  postConsoleComment,
  postConsoleCreateIssue,
  postConsoleDeleteStory,
  postConsoleReorderStory,
  postConsoleSortStoriesByColor,
  postConsoleStoryColor,
  postConsoleStoryRename,
  postConsoleStoryWriteStatus,
  postConsoleUpdateStoryDescription,
  SET_DEPENDED_ISSUE_URL_OPERATION_PATH,
} from '../lib/consoleApi';
import {
  buildBoardImageGroups,
  buildBoardItemUrls,
} from '../lib/consoleImagePrefetch';
import { warmStoredConsoleItemVideos } from '../lib/consoleItemDetailPrefetch';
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

const isDependedIssueSubmission = (input: ConsoleQueueActionInput): boolean =>
  input.offline?.[0]?.apiPath === SET_DEPENDED_ISSUE_URL_OPERATION_PATH;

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

  const projectSettings = useConsoleProjectSettings(pjcodes);
  const awaitingOwnerListVisibilitySettings =
    useConsoleAwaitingOwnerListVisibilitySettings(projectSettings.isOpen);
  const commentFoldSettings = useConsoleCommentFoldSettings(
    projectSettings.isOpen,
  );

  const effectiveOverlay = useMemo(
    () => computeEffectiveOverlay(overlayState.overlay, snapshots),
    [overlayState.overlay, snapshots],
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
  const refreshQueuedTab = useCallback(
    () => refreshSingleTab('queued'),
    [refreshSingleTab],
  );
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
  const selectedItemKeyRef = useRef<string | null>(selectedItemKey);
  selectedItemKeyRef.current = selectedItemKey;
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
  const [storyWriteCount, setStoryWriteCount] = useState(0);
  const storyReorderPendingRef = useRef(0);
  const latestSuccessfulStoryReorderRef = useRef<ConsoleStoryEntry[] | null>(
    null,
  );
  const [storyReorderPendingCount, setStoryReorderPendingCount] = useState(0);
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
  const nextOpenedItemUrl =
    selectedItem === null ? (pendingItems[0]?.url ?? null) : null;
  useEffect(() => {
    if (nextOpenedItemUrl === null) return;
    void warmStoredConsoleItemVideos(nextOpenedItemUrl).catch(
      (cause: unknown) => {
        console.warn(
          `Failed to warm stored videos for ${nextOpenedItemUrl}:`,
          cause,
        );
      },
    );
  }, [nextOpenedItemUrl]);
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
        isDependedIssueSubmission(input)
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
  const storyEntries =
    localStoryEntriesOverride !== null &&
    localStoryEntriesOverride.pjcode === pjcode &&
    (storyWriteCount > 0 ||
      storyReorderPendingCount > 0 ||
      localStoryEntriesOverride.generatedAt === storiesSnapshot?.generatedAt)
      ? localStoryEntriesOverride.stories
      : pendingAppliedStoryEntries;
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

  // Every story write is followed by a re-read of the stories tab from the
  // server, which holds the lists the write rebuilt. The screen never keeps a
  // copy computed from the list it held before the write: the next write would
  // reuse that stale copy.
  const applyStoryListFromServer = useCallback(async (): Promise<void> => {
    await refreshSingleTab('stories');
    if (storyReorderPendingRef.current === 0) {
      setLocalStoryEntriesOverride(null);
    }
  }, [refreshSingleTab]);

  const [storyOptimisticColors, setStoryOptimisticColors] = useState<
    Record<string, ConsoleColor>
  >({});
  const [storyColorChangeInFlight, setStoryColorChangeInFlight] = useState<
    string | null
  >(null);
  const [storyColorErrors, setStoryColorErrors] = useState<
    Record<string, string>
  >({});
  const [storyWriteErrors, setStoryWriteErrors] = useState<
    Record<string, string>
  >({});
  const [storyWriteGeneralError, setStoryWriteGeneralError] = useState<
    string | null
  >(null);
  const [deferredSortStoriesError, setDeferredSortStoriesError] = useState<
    string | null
  >(null);

  const latestStoriesGeneratedAtRef = useRef<string | undefined>(
    storiesSnapshot?.generatedAt,
  );
  const latestStoryEntriesRef = useRef(storyEntries);
  const storyListRequestSequenceRef = useRef(0);
  latestStoryEntriesRef.current = storyEntries;
  latestStoriesGeneratedAtRef.current = storiesSnapshot?.generatedAt;

  const showStoryEntriesAtOnce = useCallback(
    (stories: ConsoleStoryEntry[]): void => {
      latestStoryEntriesRef.current = stories;
      setLocalStoryEntriesOverride({
        pjcode,
        generatedAt: latestStoriesGeneratedAtRef.current,
        stories,
      });
    },
    [pjcode],
  );

  const storyEntriesFromWriteResult = useCallback(
    (result: unknown): ConsoleStoryEntry[] | null => {
      const rawStories = Array.isArray(result)
        ? result
        : typeof result === 'object' &&
            result !== null &&
            'stories' in result &&
            Array.isArray(result.stories)
          ? result.stories
          : null;
      if (rawStories === null) {
        return null;
      }
      const entries: ConsoleStoryEntry[] = [];
      for (const rawStory of rawStories) {
        if (
          typeof rawStory !== 'object' ||
          rawStory === null ||
          !('id' in rawStory) ||
          typeof rawStory.id !== 'string' ||
          !('name' in rawStory) ||
          typeof rawStory.name !== 'string' ||
          !('color' in rawStory) ||
          typeof rawStory.color !== 'string'
        ) {
          return null;
        }
        const existing = latestStoryEntriesRef.current.find(
          (entry) => entry.storyOptionId === rawStory.id,
        );
        entries.push({
          storyOptionId: rawStory.id,
          storyName: rawStory.name,
          color: rawStory.color as ConsoleColor,
          description:
            existing?.description ??
            ('description' in rawStory &&
            typeof rawStory.description === 'string'
              ? rawStory.description
              : ''),
          openItemCount: existing?.openItemCount ?? 0,
          storyViewUrl: existing?.storyViewUrl ?? null,
          items: existing?.items ?? [],
        });
      }
      return entries;
    },
    [],
  );

  const runStoryWrite = useCallback(
    async (
      write: () => Promise<unknown>,
      target?: { storyOptionId?: string; isAdd?: boolean },
    ): Promise<void> => {
      const requestSequence = ++storyListRequestSequenceRef.current;
      setLocalStoryEntriesOverride((previous) =>
        previous !== null &&
        previous.pjcode === pjcode &&
        (storyWriteCount > 0 ||
          previous.generatedAt === latestStoriesGeneratedAtRef.current)
          ? previous
          : {
              pjcode,
              generatedAt: latestStoriesGeneratedAtRef.current,
              stories: storyEntries,
            },
      );
      setStoryWriteCount((count) => count + 1);
      try {
        const result = await write();
        if (
          result !== null &&
          typeof result === 'object' &&
          'storyWriteId' in result &&
          typeof result.storyWriteId === 'string'
        ) {
          void postConsoleStoryWriteStatus(result.storyWriteId)
            .then(async (completed) => {
              const returnedStories = storyEntriesFromWriteResult(completed);
              if (returnedStories !== null) {
                showStoryEntriesAtOnce(returnedStories);
              } else {
                await applyStoryListFromServer();
              }
            })
            .catch(async (error: unknown) => {
              const message =
                error instanceof Error ? error.message : String(error);
              if (target?.storyOptionId !== undefined) {
                setStoryWriteErrors((previous) => ({
                  ...previous,
                  [target.storyOptionId as string]: message,
                }));
              } else if (target?.isAdd === true) {
                setStoryWriteGeneralError(message);
              }
              await applyStoryListFromServer();
            });
          return;
        }
        const returnedStories = storyEntriesFromWriteResult(result);
        if (storyListRequestSequenceRef.current !== requestSequence) return;
        if (returnedStories === null) {
          await applyStoryListFromServer();
        } else if (storyReorderPendingRef.current === 0) {
          showStoryEntriesAtOnce(returnedStories);
        }
      } catch (error) {
        if (storyListRequestSequenceRef.current !== requestSequence) return;
        try {
          await applyStoryListFromServer();
        } catch (refreshError) {
          setLocalStoryEntriesOverride(null);
          console.error(
            'Failed to refresh console stories after a write:',
            refreshError,
          );
        }
        throw error;
      } finally {
        setStoryWriteCount((count) => count - 1);
      }
    },
    [
      pjcode,
      showStoryEntriesAtOnce,
      storyEntries,
      storyEntriesFromWriteResult,
      storyWriteCount,
    ],
  );

  const settleStoryReorder = useCallback(
    async (
      returnedStories: ConsoleStoryEntry[] | null,
      reorderRequestSequence: number,
    ): Promise<void> => {
      if (returnedStories !== null) {
        latestSuccessfulStoryReorderRef.current = returnedStories;
      }
      storyReorderPendingRef.current -= 1;
      setStoryReorderPendingCount(storyReorderPendingRef.current);
      if (storyReorderPendingRef.current > 0) {
        return;
      }
      const latestSuccessfulStories = latestSuccessfulStoryReorderRef.current;
      latestSuccessfulStoryReorderRef.current = null;
      if (storyListRequestSequenceRef.current !== reorderRequestSequence) {
        return;
      }
      if (
        latestSuccessfulStories !== null &&
        storyListRequestSequenceRef.current === reorderRequestSequence
      ) {
        showStoryEntriesAtOnce(latestSuccessfulStories);
        return;
      }
      try {
        await applyStoryListFromServer();
      } catch (refreshError) {
        setLocalStoryEntriesOverride(null);
        console.error(
          'Failed to refresh console stories after a reorder:',
          refreshError,
        );
      }
    },
    [applyStoryListFromServer, showStoryEntriesAtOnce],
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
      const reorderRequestSequence = ++storyListRequestSequenceRef.current;
      if (storyReorderPendingRef.current === 0) {
        latestSuccessfulStoryReorderRef.current = null;
      }
      const currentEntries = latestStoryEntriesRef.current;
      const index = currentEntries.findIndex(
        (entry) => entry.storyOptionId === storyOptionId,
      );
      const targetIndex =
        targetStoryOptionId === undefined
          ? index + (direction === 'up' ? -1 : 1)
          : currentEntries.findIndex(
              (entry) => entry.storyOptionId === targetStoryOptionId,
            );
      if (
        index >= 0 &&
        targetIndex >= 0 &&
        targetIndex < currentEntries.length &&
        targetIndex !== index
      ) {
        const swapped = [...currentEntries];
        const [storyToMove] = swapped.splice(index, 1);
        const adjustedTargetIndex = targetIndex - (targetIndex > index ? 1 : 0);
        const insertionIndex =
          direction === 'up' ? adjustedTargetIndex : adjustedTargetIndex + 1;
        swapped.splice(insertionIndex, 0, storyToMove);
        showStoryEntriesAtOnce(swapped);
      }
      storyReorderPendingRef.current += 1;
      setStoryReorderPendingCount(storyReorderPendingRef.current);
      let returnedStories: ConsoleStoryEntry[] | null;
      try {
        const result = await postConsoleReorderStory({
          pjcode,
          storyOptionId,
          direction,
          targetStoryOptionId,
        });
        returnedStories = storyEntriesFromWriteResult(result);
      } catch (error) {
        void settleStoryReorder(null, reorderRequestSequence);
        throw error;
      }
      await settleStoryReorder(returnedStories, reorderRequestSequence);
    },
    [
      pjcode,
      showStoryEntriesAtOnce,
      settleStoryReorder,
      storyEntriesFromWriteResult,
    ],
  );

  const handleSortStoriesByColor = useCallback(async (): Promise<void> => {
    if (pjcode === null) {
      throw new Error('No project specified in the URL path.');
    }
    showStoryEntriesAtOnce(sortFieldOptionsByColor(storyEntries));
    setDeferredSortStoriesError(null);
    setStoryWriteCount((count) => count + 1);
    try {
      const result = await postConsoleSortStoriesByColor({ pjcode });
      if (
        result !== null &&
        !Array.isArray(result) &&
        typeof result.storyWriteId === 'string'
      ) {
        void postConsoleStoryWriteStatus(result.storyWriteId)
          .then((completed) => {
            const entries = storyEntriesFromWriteResult(completed);
            if (entries !== null && storyReorderPendingRef.current === 0) {
              showStoryEntriesAtOnce(entries);
            }
          })
          .catch(async (error: unknown) => {
            setDeferredSortStoriesError(
              error instanceof Error ? error.message : String(error),
            );
            try {
              await applyStoryListFromServer();
            } catch (refreshError) {
              console.error(
                'Failed to refresh console stories after a deferred sort:',
                refreshError,
              );
            }
          });
        return;
      }
      const entries = storyEntriesFromWriteResult(result);
      if (entries === null) {
        await applyStoryListFromServer();
      } else if (storyReorderPendingRef.current === 0) {
        showStoryEntriesAtOnce(entries);
      }
    } catch (error) {
      try {
        await applyStoryListFromServer();
      } catch (refreshError) {
        setLocalStoryEntriesOverride(null);
        console.error(
          'Failed to refresh console stories after a write:',
          refreshError,
        );
      }
      throw error;
    } finally {
      setStoryWriteCount((count) => count - 1);
    }
  }, [
    applyStoryListFromServer,
    pjcode,
    showStoryEntriesAtOnce,
    storyEntries,
    storyEntriesFromWriteResult,
  ]);

  const handleStoryAdd = useCallback(
    async (storyName: string, color: ConsoleColor): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      await runStoryWrite(
        () => postConsoleAddStory({ pjcode, storyName, color }),
        { isAdd: true },
      );
    },
    [pjcode, runStoryWrite],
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

  const handleSelectColor = useCallback(
    (storyOptionId: string, newColor: ConsoleColor): void => {
      const originalEntry = storyEntries.find(
        (e) => e.storyOptionId === storyOptionId,
      );
      const originalColor = originalEntry?.color;
      const requestSequence = ++storyListRequestSequenceRef.current;
      setStoryColorChangeInFlight(storyOptionId);
      setStoryOptimisticColors((prev) => ({
        ...prev,
        [storyOptionId]: newColor,
      }));
      setStoryColorErrors((prev) => {
        const next = { ...prev };
        delete next[storyOptionId];
        return next;
      });
      if (pjcode === null || defaultNameWithOwner === null) {
        setStoryOptimisticColors((prev) =>
          originalColor !== undefined
            ? { ...prev, [storyOptionId]: originalColor }
            : prev,
        );
        setStoryColorErrors((prev) => ({
          ...prev,
          [storyOptionId]: 'No project or repository configured.',
        }));
        setStoryColorChangeInFlight((current) =>
          current === storyOptionId ? null : current,
        );
        return;
      }
      postConsoleStoryColor({
        pjcode,
        storyOptionId,
        newColor,
        nameWithOwner: defaultNameWithOwner,
      })
        .then(async (returnedStories) => {
          if (
            returnedStories !== null &&
            !Array.isArray(returnedStories) &&
            typeof returnedStories.storyWriteId === 'string'
          ) {
            setStoryColorChangeInFlight((current) =>
              current === storyOptionId ? null : current,
            );
            try {
              const completed = await postConsoleStoryWriteStatus(
                returnedStories.storyWriteId,
              );
              const entries = storyEntriesFromWriteResult(completed);
              if (
                entries !== null &&
                storyListRequestSequenceRef.current === requestSequence
              ) {
                showStoryEntriesAtOnce(entries);
              }
              setStoryOptimisticColors((prev) =>
                Object.fromEntries(
                  Object.entries(prev).filter(([id]) => id !== storyOptionId),
                ),
              );
              return;
            } catch (error) {
              setStoryColorErrors((prev) => ({
                ...prev,
                [storyOptionId]:
                  error instanceof Error ? error.message : String(error),
              }));
              try {
                await applyStoryListFromServer();
              } catch (refreshError) {
                console.error(
                  'Failed to refresh console stories after a deferred color change:',
                  refreshError,
                );
              }
              return;
            }
          }
          const entries = storyEntriesFromWriteResult(returnedStories);
          if (storyListRequestSequenceRef.current !== requestSequence) return;
          if (entries === null) {
            await applyStoryListFromServer();
          } else {
            showStoryEntriesAtOnce(entries);
          }
          setStoryOptimisticColors((prev) =>
            Object.fromEntries(
              Object.entries(prev).filter(([id]) => id !== storyOptionId),
            ),
          );
        })
        .catch((err: unknown) => {
          setStoryOptimisticColors((prev) =>
            originalColor !== undefined
              ? { ...prev, [storyOptionId]: originalColor }
              : prev,
          );
          setStoryColorErrors((prev) => ({
            ...prev,
            [storyOptionId]: err instanceof Error ? err.message : String(err),
          }));
        })
        .finally(() => {
          setStoryColorChangeInFlight((current) =>
            current === storyOptionId ? null : current,
          );
        });
    },
    [
      pjcode,
      defaultNameWithOwner,
      storyEntries,
      applyStoryListFromServer,
      showStoryEntriesAtOnce,
      storyEntriesFromWriteResult,
    ],
  );

  const handleStoryDelete = useCallback(
    async (storyOptionId: string): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      if (storyReorderPendingRef.current === 0) {
        showStoryEntriesAtOnce(
          storyEntries.filter((entry) => entry.storyOptionId !== storyOptionId),
        );
      }
      await runStoryWrite(
        () => postConsoleDeleteStory({ pjcode, storyOptionId }),
        { storyOptionId },
      );
    },
    [pjcode, storyEntries, showStoryEntriesAtOnce, runStoryWrite],
  );

  const handleStoryRename = useCallback(
    async (storyOptionId: string, newName: string): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      showStoryEntriesAtOnce(
        storyEntries.map((entry) =>
          entry.storyOptionId === storyOptionId
            ? { ...entry, storyName: newName }
            : entry,
        ),
      );
      await runStoryWrite(
        () => postConsoleStoryRename({ pjcode, storyOptionId, newName }),
        { storyOptionId },
      );
    },
    [pjcode, storyEntries, showStoryEntriesAtOnce, runStoryWrite],
  );

  const handleStoryUpdateDescription = useCallback(
    async (storyOptionId: string, newDescription: string): Promise<void> => {
      if (pjcode === null) {
        throw new Error('No project specified in the URL path.');
      }
      showStoryEntriesAtOnce(
        storyEntries.map((entry) =>
          entry.storyOptionId === storyOptionId
            ? { ...entry, description: newDescription }
            : entry,
        ),
      );
      await runStoryWrite(
        () =>
          postConsoleUpdateStoryDescription({
            pjcode,
            storyOptionId,
            description: newDescription,
          }),
        { storyOptionId },
      );
    },
    [pjcode, storyEntries, showStoryEntriesAtOnce, runStoryWrite],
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
    async (
      item: ConsoleListItem,
      option: ConsoleFieldOption,
    ): Promise<void> => {
      const storySetAtMs = consoleStorySetAtMsRead(
        await operations.setStory(item, option),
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
    },
    [operations, pjcode],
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
    async (
      item: ConsoleListItem,
      patch: Partial<ConsoleListItem>,
      revertPatch: Partial<ConsoleListItem>,
      commit: () => Promise<void>,
    ): Promise<void> => {
      patchStoryTaskOptimistically(item.projectItemId, patch);
      try {
        await commit();
      } catch (caught: unknown) {
        patchStoryTaskOptimistically(item.projectItemId, revertPatch);
        throw caught;
      }
    },
    [patchStoryTaskOptimistically],
  );

  const handleSetTaskAgent = useCallback(
    (item: ConsoleListItem, option: ConsoleFieldOption): Promise<void> =>
      applyStoryTaskChange(
        item,
        { agent: option.name, agentOptionId: option.id },
        { agent: item.agent, agentOptionId: item.agentOptionId ?? null },
        () => operations.setAgent(item, option, generateActionId()),
      ),
    [applyStoryTaskChange, operations],
  );

  const handleSetTaskStatus = useCallback(
    (item: ConsoleListItem, option: ConsoleFieldOption): Promise<void> =>
      applyStoryTaskChange(
        item,
        { status: option.name },
        { status: item.status },
        () => operations.setStatus(item, option),
      ),
    [applyStoryTaskChange, operations],
  );

  const handleSetTaskDependedIssueUrl = useCallback(
    (item: ConsoleListItem, dependedIssueUrl: string): Promise<void> =>
      applyStoryTaskChange(
        item,
        {
          dependedIssueUrls: parseDependedIssueUrlsInput(dependedIssueUrl),
        },
        { dependedIssueUrls: item.dependedIssueUrls },
        () => operations.replaceDependedIssueUrl(item, dependedIssueUrl),
      ),
    [applyStoryTaskChange, operations],
  );

  const handleSetTaskNextActionDate = useCallback(
    (item: ConsoleListItem, nextActionDate: string): Promise<void> =>
      applyStoryTaskChange(
        item,
        {
          nextActionDate:
            nextActionDate === '' ? null : `${nextActionDate}T00:00:00.000Z`,
        },
        { nextActionDate: item.nextActionDate },
        () =>
          operations.setNextActionDateValue(
            item,
            nextActionDate,
            generateActionId(),
          ),
      ),
    [applyStoryTaskChange, operations],
  );

  const handleSetTaskNextActionHour = useCallback(
    (item: ConsoleListItem, nextActionHour: number | null): Promise<void> =>
      applyStoryTaskChange(
        item,
        { nextActionHour },
        { nextActionHour: item.nextActionHour },
        () =>
          operations.setNextActionHourValue(
            item,
            nextActionHour,
            generateActionId(),
          ),
      ),
    [applyStoryTaskChange, operations],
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
              aria-label="Open max settings"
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
          <ConsoleStoryList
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
            storyWriteInFlight={
              storyWriteCount > 0 || storyColorChangeInFlight !== null
            }
            sortByColorError={deferredSortStoriesError}
            storyWriteGeneralError={storyWriteGeneralError}
            onDeleteStory={handleStoryDelete}
            onRenameStory={handleStoryRename}
            onUpdateDescription={handleStoryUpdateDescription}
            onStoryTaskCreateEdit={handleStoryTaskCreateEdit}
            optimisticColors={storyOptimisticColors}
            colorChangeInFlight={storyColorChangeInFlight}
            colorErrors={storyColorErrors}
            storyWriteErrors={storyWriteErrors}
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
                    await attachmentBlobStore.deleteAttachments(heldId);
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
