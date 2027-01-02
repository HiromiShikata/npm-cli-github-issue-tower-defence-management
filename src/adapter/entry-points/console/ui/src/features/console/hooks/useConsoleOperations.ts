import { useCallback, useMemo, useRef } from 'react';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import {
  type ConsoleCommentRequest,
  type ConsoleDeleteAllCommentsRequest,
  type ConsoleIntmuxRequest,
  ConsoleOperationRejectedError,
  type ConsoleReviewCommentSide,
  type ConsoleReviewRequest,
  type ConsoleTriageRequest,
  encodeAttachmentContent,
  postConsoleAttachment,
  postConsoleComment,
  postConsoleDeleteAllComments,
  postConsoleIssueBodyUpdate,
  postConsoleIssueCommentBodyUpdate,
  postConsoleIssueRename,
  postConsoleOperation,
  postConsoleReviewComment,
  postConsoleSetDependedIssueUrl,
} from '../lib/consoleApi';
import {
  type ConsoleActionRecord,
  consoleActionRecordBodyFields,
} from '../logic/consoleActionRecord';
import {
  buildRequestChangesBody,
  buildUnnecessaryIssueCommentBody,
  type ConsoleCloseAction,
  type ConsoleNextActionDateAction,
  type ConsolePendingReviewComment,
  type ConsoleReviewAction,
  TOTALLY_WRONG_COMMENT_BODY,
  UNNECESSARY_COMMENT_BODY,
} from '../logic/operations';
import type {
  ConsoleComment,
  ConsoleFieldOption,
  ConsoleListItem,
} from '../logic/types';
import { discardHeldAttachmentsUnlessReferenced } from './consoleActionDelivery';
import {
  assertHeldUploadsDue,
  uploadConsoleAttachmentFile,
  uploadHeldAttachmentsInText,
} from './heldAttachments';
import { ConsoleActionPartiallySentError } from './useConsoleActionQueue';
import type { ConsoleCaches } from './useConsoleCaches';
import { overlayCloseSuccessRecord } from './useConsoleOverlay';

export const REVIEW_OPERATION_PATH = '/api/review';
export const TRIAGE_OPERATION_PATH = '/api/triage';
export const INTMUX_OPERATION_PATH = '/api/intmux';

export type ConsoleOperationsApi = {
  reviewPullRequest: (
    item: ConsoleListItem,
    prUrl: string,
    action: ConsoleReviewAction,
    pendingReviewComments?: ConsolePendingReviewComment[],
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
    headSha?: string,
  ) => Promise<void>;
  setNextActionDate: (
    item: ConsoleListItem,
    action: ConsoleNextActionDateAction,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  setStory: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<unknown>;
  setAgent: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  setStatus: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  setNextActionDateValue: (
    item: ConsoleListItem,
    nextActionDate: string,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  setNextActionHourValue: (
    item: ConsoleListItem,
    nextActionHour: number | null,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  setInTmuxByHuman: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  closeIssue: (
    item: ConsoleListItem,
    action: ConsoleCloseAction,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  okAndMoveToAwaitingWorkspace: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
    sentStepCount?: number,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  addComment: (
    item: ConsoleListItem,
    body: string,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<ConsoleComment>;
  addCommentAndMoveToAwaitingWorkspace: (
    item: ConsoleListItem,
    body: string,
    option: ConsoleFieldOption,
    actionId?: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<ConsoleComment>;
  uploadAttachment: (
    item: ConsoleListItem,
    files: File | File[],
  ) => Promise<string>;
  addInlineReviewComment: (
    prUrl: string,
    path: string,
    line: number,
    side: ConsoleReviewCommentSide,
    body: string,
  ) => Promise<void>;
  issueRename: (
    item: ConsoleListItem,
    newTitle: string,
    actionId?: string,
  ) => Promise<void>;
  issueBodyUpdate?: (item: ConsoleListItem, newBody: string) => Promise<void>;
  issueCommentBodyUpdate?: (
    item: ConsoleListItem,
    commentId: number,
    newBody: string,
  ) => Promise<void>;
  deleteAllComments: (
    item: ConsoleListItem,
    actionId?: string,
  ) => Promise<void>;
  setDependedIssueUrl: (
    item: ConsoleListItem,
    dependedIssueUrl: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
  ) => Promise<void>;
  replaceDependedIssueUrl: (
    item: ConsoleListItem,
    dependedIssueUrl: string,
    openedToActionMs?: number,
    actionRecord?: ConsoleActionRecord,
    actionId?: string,
  ) => Promise<void>;
  onAfterMoveToAwaitingWorkspace?: () => Promise<void>;
};

export const reviewRequest = (
  pjcode: string,
  item: ConsoleListItem,
  prUrl: string,
  action: ConsoleReviewAction,
  pendingReviewComments: ConsolePendingReviewComment[],
  actionId?: string,
  openedToActionMs?: number,
  actionRecord?: ConsoleActionRecord,
  headSha?: string,
): ConsoleReviewRequest => {
  if (action === 'approve_and_merge') {
    return {
      pjcode,
      action: 'approve_and_merge',
      prUrl,
      projectItemId: item.projectItemId,
      expectedStatusName: item.status,
      ...(headSha === undefined ? {} : { headSha }),
      ...(actionId === undefined ? {} : { actionId }),
      ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
      ...consoleActionRecordBodyFields(actionRecord),
    };
  }
  if (action === 'request_changes') {
    const firstComment = pendingReviewComments[0];
    return {
      pjcode,
      action: 'request_changes',
      prUrl,
      projectItemId: item.projectItemId,
      commentBody: buildRequestChangesBody(pendingReviewComments),
      expectedStatusName: item.status,
      ...(actionId === undefined ? {} : { actionId }),
      ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
      ...consoleActionRecordBodyFields(actionRecord),
      ...(firstComment === undefined
        ? {}
        : {
            changedFilePath: firstComment.path,
            line: firstComment.line,
            side: firstComment.side,
          }),
    };
  }
  if (action === 'totally_wrong') {
    return {
      pjcode,
      action: 'close',
      prUrl,
      issueUrl: item.url,
      projectItemId: item.projectItemId,
      commentBody: TOTALLY_WRONG_COMMENT_BODY,
      expectedStatusName: item.status,
      ...(actionId === undefined ? {} : { actionId }),
      ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
      ...consoleActionRecordBodyFields(actionRecord),
    };
  }
  return {
    pjcode,
    action: 'unnecessary',
    prUrl,
    projectItemId: item.projectItemId,
    issueUrl: item.url,
    commentBody: UNNECESSARY_COMMENT_BODY,
    issueCommentBody: buildUnnecessaryIssueCommentBody(prUrl),
    expectedStatusName: item.status,
    ...(actionId === undefined ? {} : { actionId }),
    ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
    ...consoleActionRecordBodyFields(actionRecord),
  };
};

export const buildTriageRequest = (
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
    nextActionDate?: string;
    nextActionHour?: number | null;
    actionId?: string;
    commentBody?: string;
    setStatusWhenCommentFails?: boolean;
    openedToActionMs?: number;
    elapsedAction?: string;
    elapsedValue?: string;
  },
  includeExpectedStatusName = true,
): ConsoleTriageRequest => {
  const { actionId, ...requestExtra } = extra ?? {};
  return {
    pjcode,
    action,
    issueUrl: item.url,
    projectItemId: item.projectItemId,
    ...(includeExpectedStatusName ? { expectedStatusName: item.status } : {}),
    ...requestExtra,
    ...(actionId === undefined ? {} : { actionId }),
  };
};

export const buildIntmuxRequest = (
  pjcode: string,
  item: ConsoleListItem,
  actionId?: string,
  openedToActionMs?: number,
  actionRecord?: ConsoleActionRecord,
): ConsoleIntmuxRequest => ({
  pjcode,
  action: 'set_intmux',
  issueUrl: item.url,
  projectItemId: item.projectItemId,
  expectedStatusName: item.status,
  ...(actionId === undefined ? {} : { actionId }),
  ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
  ...consoleActionRecordBodyFields(actionRecord),
});

export const commentRequestBuild = (
  pjcode: string,
  item: ConsoleListItem,
  body: string,
  actionId?: string,
  openedToActionMs?: number,
  actionRecord?: ConsoleActionRecord,
): ConsoleCommentRequest => ({
  pjcode,
  url: item.url,
  body,
  ...(actionId === undefined ? {} : { actionId }),
  ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
  ...consoleActionRecordBodyFields(actionRecord),
});

export const deleteAllCommentsRequestBuild = (
  item: ConsoleListItem,
  actionId?: string,
  seenCommentIds?: number[],
): ConsoleDeleteAllCommentsRequest => ({
  issueUrl: item.url,
  ...(actionId === undefined ? {} : { actionId }),
  ...(seenCommentIds === undefined ? {} : { seenCommentIds }),
});

export const generateActionId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const missingPjcodeError = (): Error =>
  new Error('No project specified in the URL path.');

export const AWAITING_WORKSPACE_COMMENT_BODY = 'ok';

export const useConsoleOperations = (
  pjcode: string | null,
  caches?: ConsoleCaches,
  onAfterMoveToAwaitingWorkspace?: () => Promise<void>,
): ConsoleOperationsApi & {
  issueBodyUpdate: (item: ConsoleListItem, newBody: string) => Promise<void>;
  issueCommentBodyUpdate: (
    item: ConsoleListItem,
    commentId: number,
    newBody: string,
  ) => Promise<void>;
} => {
  const invalidateItemContent = useCallback(
    (item: ConsoleListItem) => {
      if (caches === undefined) {
        return;
      }
      const key = `${item.repo}#${item.number}`;
      caches.body.invalidate(key);
      caches.comments.invalidate(key);
      caches.crossReferences.invalidate(key);
    },
    [caches],
  );
  const combinedActionIdsRef = useRef<Set<string>>(new Set());

  const reviewPullRequest = useCallback(
    async (
      item: ConsoleListItem,
      prUrl: string,
      action: ConsoleReviewAction,
      pendingReviewComments: ConsolePendingReviewComment[] = [],
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
      headSha?: string,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      await postConsoleOperation(
        REVIEW_OPERATION_PATH,
        reviewRequest(
          pjcode,
          item,
          prUrl,
          action,
          pendingReviewComments,
          actionId,
          openedToActionMs,
          actionRecord,
          headSha,
        ),
      );
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const setNextActionDate = useCallback(
    async (
      item: ConsoleListItem,
      action: ConsoleNextActionDateAction,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request: ConsoleTriageRequest = {
        pjcode,
        action,
        issueUrl: item.url,
        projectItemId: item.projectItemId,
        actionId: actionId ?? generateActionId(),
        ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
        ...consoleActionRecordBodyFields(actionRecord),
      };
      await postConsoleOperation(TRIAGE_OPERATION_PATH, request);
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const setAgent = useCallback(
    async (
      item: ConsoleListItem,
      option: ConsoleFieldOption,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request: ConsoleTriageRequest = {
        pjcode,
        action: 'set_agent',
        issueUrl: item.url,
        projectItemId: item.projectItemId,
        agentOptionId: option.id,
        actionId: actionId ?? generateActionId(),
        ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
        ...consoleActionRecordBodyFields(actionRecord),
      };
      await postConsoleOperation(TRIAGE_OPERATION_PATH, request);
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const setStory = useCallback(
    async (
      item: ConsoleListItem,
      option: ConsoleFieldOption,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request: ConsoleTriageRequest = {
        pjcode,
        action: 'set_story',
        issueUrl: item.url,
        projectItemId: item.projectItemId,
        storyOptionId: option.id,
        actionId: actionId ?? generateActionId(),
        ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
        ...consoleActionRecordBodyFields(actionRecord),
      };
      const response = await postConsoleOperation(
        TRIAGE_OPERATION_PATH,
        request,
      );
      invalidateItemContent(item);
      return response;
    },
    [pjcode, invalidateItemContent],
  );

  const setStatus = useCallback(
    async (
      item: ConsoleListItem,
      option: ConsoleFieldOption,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request = buildTriageRequest(pjcode, item, 'set_status', {
        statusName: option.name,
        actionId: actionId ?? generateActionId(),
        openedToActionMs,
        ...consoleActionRecordBodyFields(actionRecord),
      });
      await postConsoleOperation(TRIAGE_OPERATION_PATH, request);
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const setNextActionDateValue = useCallback(
    async (
      item: ConsoleListItem,
      nextActionDate: string,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request = buildTriageRequest(pjcode, item, 'set_next_action_date', {
        nextActionDate,
        actionId: actionId ?? generateActionId(),
        openedToActionMs,
        ...consoleActionRecordBodyFields(actionRecord),
      });
      await postConsoleOperation(TRIAGE_OPERATION_PATH, request);
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const setNextActionHourValue = useCallback(
    async (
      item: ConsoleListItem,
      nextActionHour: number | null,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request = buildTriageRequest(pjcode, item, 'set_next_action_hour', {
        nextActionHour,
        actionId: actionId ?? generateActionId(),
        openedToActionMs,
        ...consoleActionRecordBodyFields(actionRecord),
      });
      await postConsoleOperation(TRIAGE_OPERATION_PATH, request);
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const setInTmuxByHuman = useCallback(
    async (
      item: ConsoleListItem,
      _option: ConsoleFieldOption,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request = buildIntmuxRequest(
        pjcode,
        item,
        actionId ?? generateActionId(),
        openedToActionMs,
        actionRecord,
      );
      await postConsoleOperation(INTMUX_OPERATION_PATH, request);
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const closeIssue = useCallback(
    async (
      item: ConsoleListItem,
      action: ConsoleCloseAction,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      const request: ConsoleTriageRequest = {
        pjcode,
        action,
        issueUrl: item.url,
        projectItemId: item.projectItemId,
        actionId: actionId ?? generateActionId(),
        ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
        ...consoleActionRecordBodyFields(actionRecord),
      };
      const response = await postConsoleOperation(
        TRIAGE_OPERATION_PATH,
        request,
      );
      overlayCloseSuccessRecord(request, response);
      invalidateItemContent(item);
    },
    [pjcode, invalidateItemContent],
  );

  const awaitingWorkspaceStatusMoveAfterCommentPosted = useCallback(
    async (item: ConsoleListItem, option: ConsoleFieldOption) => {
      try {
        await setStatus(item, option);
      } catch (cause: unknown) {
        throw new ConsoleActionPartiallySentError(1, cause);
      }
      await onAfterMoveToAwaitingWorkspace?.();
    },
    [setStatus, onAfterMoveToAwaitingWorkspace],
  );

  const okAndMoveToAwaitingWorkspace = useCallback(
    async (
      item: ConsoleListItem,
      option: ConsoleFieldOption,
      sentStepCount = 0,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) throw missingPjcodeError();
      const resolvedActionId = actionId ?? generateActionId();
      if (sentStepCount > 0) {
        await awaitingWorkspaceStatusMoveAfterCommentPosted(item, option);
        return;
      }
      const request = buildTriageRequest(pjcode, item, 'set_status', {
        statusName: option.name,
        commentBody: AWAITING_WORKSPACE_COMMENT_BODY,
        actionId: resolvedActionId,
        setStatusWhenCommentFails: true,
        openedToActionMs,
        ...consoleActionRecordBodyFields(actionRecord),
      });
      let response: unknown;
      try {
        response = await postConsoleOperation(TRIAGE_OPERATION_PATH, request);
      } catch (cause: unknown) {
        if (
          cause instanceof ConsoleOperationRejectedError &&
          cause.httpStatus !== null &&
          cause.httpStatus >= 200 &&
          cause.httpStatus < 300 &&
          cause.payload !== null
        ) {
          response = cause.payload;
        } else {
          throw cause;
        }
      }
      invalidateItemContent(item);
      if (
        isRecord(response) &&
        response.commentPosted === false &&
        response.ok === false
      ) {
        throw new Error(
          `Comment not posted — ${String(response.error ?? 'Comment was not posted')}. Status was changed. Re-post: ${AWAITING_WORKSPACE_COMMENT_BODY}`,
        );
      }
      await onAfterMoveToAwaitingWorkspace?.();
    },
    [
      pjcode,
      invalidateItemContent,
      onAfterMoveToAwaitingWorkspace,
      awaitingWorkspaceStatusMoveAfterCommentPosted,
    ],
  );

  const addComment = useCallback(
    async (
      item: ConsoleListItem,
      body: string,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      assertHeldUploadsDue(body);
      const attached = await uploadHeldAttachmentsInText({
        text: body,
        store: attachmentBlobStore,
        uploadFile: uploadConsoleAttachmentFile(pjcode, item.url),
      });
      const result = await postConsoleComment(
        commentRequestBuild(
          pjcode,
          item,
          attached.text,
          actionId,
          openedToActionMs,
          actionRecord,
        ),
      );
      if (!result.posted) {
        const resetInfo =
          result.rateLimitResetAt !== null
            ? ` Rate limit resets at ${result.rateLimitResetAt}.`
            : '';
        throw new Error(`${result.error}.${resetInfo}`);
      }
      await discardHeldAttachmentsUnlessReferenced(attached.heldIds);
      invalidateItemContent(item);
      return result.comment;
    },
    [pjcode, invalidateItemContent],
  );

  const addCommentAndMoveToAwaitingWorkspaceWithText = useCallback(
    async (
      item: ConsoleListItem,
      body: string,
      option: ConsoleFieldOption,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw new ConsoleOperationRejectedError(
          missingPjcodeError().message,
          false,
        );
      }
      const resolvedActionId = actionId ?? generateActionId();
      const hasAttemptedAction =
        combinedActionIdsRef.current.has(resolvedActionId);
      combinedActionIdsRef.current.add(resolvedActionId);
      const request = buildTriageRequest(pjcode, item, 'set_status', {
        statusName: option.name,
        commentBody: body,
        actionId: resolvedActionId,
        openedToActionMs,
        ...consoleActionRecordBodyFields(actionRecord),
      });
      const response = await postConsoleOperation(
        TRIAGE_OPERATION_PATH,
        request,
      ).catch((cause: unknown) => {
        if (
          cause instanceof ConsoleOperationRejectedError &&
          cause.commentPosted
        ) {
          throw new ConsoleActionPartiallySentError(1, cause);
        }
        throw cause;
      });
      if (
        !hasAttemptedAction &&
        isRecord(response) &&
        Object.keys(response).length === 0
      ) {
        const commentResult = await postConsoleComment(
          commentRequestBuild(pjcode, item, body),
        );
        if (!commentResult.posted) {
          throw new Error(commentResult.error);
        }
        await awaitingWorkspaceStatusMoveAfterCommentPosted(item, option);
        return commentResult.comment;
      }
      if (
        isRecord(response) &&
        response.ok !== true &&
        response.commentPosted === false
      ) {
        throw new ConsoleOperationRejectedError(
          String(response.error ?? 'Comment was not posted'),
          false,
        );
      }
      if (
        !isRecord(response) ||
        response.ok !== true ||
        response.commentPosted === false
      ) {
        throw new Error(
          String(
            isRecord(response)
              ? (response.error ?? 'Comment was not posted')
              : 'Comment was not posted',
          ),
        );
      }
      invalidateItemContent(item);
      await onAfterMoveToAwaitingWorkspace?.();
      const comment: ConsoleComment = {
        id: 0,
        author: '',
        body,
        createdAt: new Date().toISOString(),
      };
      return comment;
    },
    [
      pjcode,
      invalidateItemContent,
      awaitingWorkspaceStatusMoveAfterCommentPosted,
      onAfterMoveToAwaitingWorkspace,
    ],
  );

  const addCommentAndMoveToAwaitingWorkspace = useCallback(
    async (
      item: ConsoleListItem,
      body: string,
      option: ConsoleFieldOption,
      actionId?: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw new ConsoleOperationRejectedError(
          missingPjcodeError().message,
          false,
        );
      }
      assertHeldUploadsDue(body);
      const attached = await uploadHeldAttachmentsInText({
        text: body,
        store: attachmentBlobStore,
        uploadFile: uploadConsoleAttachmentFile(pjcode, item.url),
      });
      const comment = await addCommentAndMoveToAwaitingWorkspaceWithText(
        item,
        attached.text,
        option,
        actionId,
        openedToActionMs,
        actionRecord,
      );
      await discardHeldAttachmentsUnlessReferenced(attached.heldIds);
      return comment;
    },
    [pjcode, addCommentAndMoveToAwaitingWorkspaceWithText],
  );

  const uploadAttachment = useCallback(
    async (item: ConsoleListItem, files: File | File[]) => {
      if (pjcode === null) {
        throw new Error('no project in the URL path');
      }
      const selectedFiles = Array.isArray(files) ? files : [files];
      const encodedFiles = await Promise.all(
        selectedFiles.map(async (file) => ({
          fileName: file.name,
          contentBase64: encodeAttachmentContent(
            new Uint8Array(await file.arrayBuffer()),
          ),
        })),
      );
      return postConsoleAttachment({
        pjcode,
        url: item.url,
        files: encodedFiles,
      });
    },
    [pjcode],
  );

  const addInlineReviewComment = useCallback(
    async (
      prUrl: string,
      path: string,
      line: number,
      side: ConsoleReviewCommentSide,
      body: string,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      await postConsoleReviewComment({
        pjcode,
        url: prUrl,
        path,
        line,
        side,
        body,
      });
    },
    [pjcode],
  );

  const issueRename = useCallback(
    async (item: ConsoleListItem, newTitle: string, actionId?: string) => {
      await postConsoleIssueRename({
        issueUrl: item.url,
        newTitle,
        seenTitle: item.title,
        ...(actionId === undefined ? {} : { actionId }),
      });
    },
    [],
  );

  const issueBodyUpdate = useCallback(
    async (item: ConsoleListItem, newBody: string) => {
      const seenBody = caches?.body.peek(`${item.repo}#${item.number}`);
      try {
        await postConsoleIssueBodyUpdate({
          issueUrl: item.url,
          body: newBody,
          ...(seenBody === undefined ? {} : { seenBody }),
        });
      } finally {
        invalidateItemContent(item);
      }
    },
    [invalidateItemContent, caches],
  );

  const issueCommentBodyUpdate = useCallback(
    async (item: ConsoleListItem, commentId: number, newBody: string) => {
      const seenCommentBody = caches?.comments
        .peek(`${item.repo}#${item.number}`)
        ?.find((comment) => comment.id === commentId)?.body;
      try {
        await postConsoleIssueCommentBodyUpdate({
          issueUrl: item.url,
          commentId,
          body: newBody,
          ...(seenCommentBody === undefined ? {} : { seenCommentBody }),
        });
      } finally {
        invalidateItemContent(item);
      }
    },
    [invalidateItemContent, caches],
  );

  const deleteAllComments = useCallback(
    async (item: ConsoleListItem, actionId?: string) => {
      const seenCommentIds = caches?.comments
        .peek(`${item.repo}#${item.number}`)
        ?.map((comment) => comment.id);
      await postConsoleDeleteAllComments(
        deleteAllCommentsRequestBuild(item, actionId, seenCommentIds),
      );
      invalidateItemContent(item);
    },
    [invalidateItemContent, caches],
  );

  const setDependedIssueUrl = useCallback(
    async (
      item: ConsoleListItem,
      dependedIssueUrl: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      await postConsoleSetDependedIssueUrl({
        pjcode,
        issueUrl: item.url,
        dependedIssueUrl,
        ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
        ...consoleActionRecordBodyFields(actionRecord),
      });
    },
    [pjcode],
  );

  const replaceDependedIssueUrl = useCallback(
    async (
      item: ConsoleListItem,
      dependedIssueUrl: string,
      openedToActionMs?: number,
      actionRecord?: ConsoleActionRecord,
      actionId?: string,
    ) => {
      if (pjcode === null) {
        throw missingPjcodeError();
      }
      await postConsoleSetDependedIssueUrl({
        pjcode,
        issueUrl: item.url,
        dependedIssueUrl,
        projectItemId: item.projectItemId,
        replaceExisting: true,
        ...(actionId === undefined ? {} : { actionId }),
        ...(openedToActionMs === undefined ? {} : { openedToActionMs }),
        ...consoleActionRecordBodyFields(actionRecord),
      });
    },
    [pjcode],
  );

  return useMemo(
    () => ({
      reviewPullRequest,
      setNextActionDate,
      setStory,
      setAgent,
      setStatus,
      setNextActionDateValue,
      setNextActionHourValue,
      setInTmuxByHuman,
      closeIssue,
      okAndMoveToAwaitingWorkspace,
      addComment,
      addCommentAndMoveToAwaitingWorkspace,
      uploadAttachment,
      addInlineReviewComment,
      issueRename,
      issueBodyUpdate,
      issueCommentBodyUpdate,
      deleteAllComments,
      setDependedIssueUrl,
      replaceDependedIssueUrl,
      onAfterMoveToAwaitingWorkspace,
    }),
    [
      reviewPullRequest,
      setNextActionDate,
      setStory,
      setAgent,
      setStatus,
      setNextActionDateValue,
      setNextActionHourValue,
      setInTmuxByHuman,
      closeIssue,
      okAndMoveToAwaitingWorkspace,
      addComment,
      addCommentAndMoveToAwaitingWorkspace,
      uploadAttachment,
      addInlineReviewComment,
      issueRename,
      issueBodyUpdate,
      issueCommentBodyUpdate,
      deleteAllComments,
      setDependedIssueUrl,
      replaceDependedIssueUrl,
      onAfterMoveToAwaitingWorkspace,
    ],
  );
};
