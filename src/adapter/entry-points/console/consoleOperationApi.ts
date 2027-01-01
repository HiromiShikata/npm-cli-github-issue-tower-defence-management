import type { ConsoleOperationResponse } from './consolePressedOperationQueue';
import { isRateLimitWaitAllowed } from '../../repositories/issue/githubRateLimitWaitPolicy';
import type { Issue } from '../../../domain/entities/Issue';
import {
  buildStoryListWithNew,
  FIELD_OPTION_COLORS,
  type FieldOption,
  type Project,
} from '../../../domain/entities/Project';
import { sortFieldOptionsByColor } from '../../../domain/entities/FieldOptionColorOrder';
import {
  buildStoryObjectMap,
  type StoryObjectMap,
} from '../../../domain/entities/StoryObjectMap';
import type { IssueAttachmentRepository } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import {
  type IssueRepository,
  type ProjectItemReference,
  type PullRequestReviewCommentSide,
  type PostedTextTarget,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import {
  CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES,
  CONSOLE_DONE_STORY_SELECTED_TAB_NAMES,
  recordDoneProjectItemIdAcrossTabs,
  recordDoneProjectItemIdForTabs,
} from './consoleDoneStore';
import { appendCloseEvent } from './consoleCloseEventStore';
import { parseNameWithOwner } from './nameWithOwner';
import {
  createActionMarkerLine,
  type DuplicateSweepCreationRequest,
  type DuplicateSweeper,
} from './consoleDuplicateSweep';
import {
  GitHubRateLimitError,
  isGitHubRateLimitError,
} from '../../repositories/issue/githubRateLimitRetry';
import { GraphqlRateLimitError } from '../../repositories/issue/throwIfGraphqlRateLimitError';
import {
  isQueuedRateLimitWriteError,
  isQueuedRateLimitWriteResult,
} from '../../repositories/issue/rateLimitWriteQueue';
import {
  extractProjectOwner,
  extractRepositoryReference,
  runWithRateLimitFallback,
} from './consoleGithubTokenResolver';
import {
  deleteProjectTimer,
  writeProjectTimer,
} from './consoleProjectTimerStore';
import {
  fetchProjectReadme,
  setProjectReadmeMaxPreparingIssuesCount,
  updateProjectV2Readme,
} from '../cli/projectConfig';
import { removeItemFromConsoleLists } from '../handlers/FileSystemConsoleTabsRepository';
import {
  ConsoleListsWriteLockUnavailableError,
  formatConsoleGeneratedAt,
  withConsoleListsWriteLock,
  writeConsoleLists,
} from '../handlers/consoleListsWriter';
import {
  appendConsoleOwnerMove,
  type ConsoleListTabName,
} from './consoleOwnerMoveStore';
import { CONSOLE_LIST_TAB_NAMES } from './consoleTabNames';
import { moveFieldOption } from '../../../domain/entities/FieldOptionMove';

const isConsoleListTabName = (tab: string): tab is ConsoleListTabName =>
  CONSOLE_LIST_TAB_NAMES.some((knownTab) => knownTab === tab) ||
  tab === 'in-tmux-by-human';

const consoleOwnerMoveTabs = (tabs: string[]): ConsoleListTabName[] =>
  tabs.filter(isConsoleListTabName);

const CONSOLE_OWNER_REMOVAL_TABS: ConsoleListTabName[] = [
  'workflow-blocker',
  'prs',
  'failed-preparation',
  'todo-by-human',
  'queued',
  'stories',
];
import {
  consoleListsProjectConfigPath,
  readConsoleListsProjectSettings,
} from './consoleListsProjectSettings';
import { AUTO_STATUS_CHECK_CONFLICT_MESSAGE } from '../../../domain/usecases/autoStatusCheckComments';
import { StaleProjectItemError } from '../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import { IssueCloseOutcomeConfirmUseCase } from '../../../domain/usecases/IssueCloseOutcomeConfirmUseCase';
import { BulkOkApprovalPropagationUseCase } from '../../../domain/usecases/BulkOkApprovalPropagationUseCase';
import {
  type ConsoleActionRecord,
  ACTION_RESULT_LIMIT,
  createdIssueListingNotBeforeMsOf,
  deleteConsoleActionRecord,
  readConsoleActionRecordById,
  readConsoleActionRecords,
  writeConsoleActionRecord,
} from './consoleActionResultStore';
import {
  appendConsoleElapsedTimeLine,
  formatConsoleElapsedTimeLine,
  shouldRecordConsoleElapsedTime,
  type ConsoleElapsedTimeRecord,
} from './consoleElapsedTimeComment';
import {
  runWithExpectedStatusName,
  runWithOwnerSeen,
} from './consoleRateLimitWriteRouting';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';

export const AWAITING_WORKSPACE_STATUS_NAME = 'awaiting workspace';
export const PREPARATION_STATUS_NAME = 'preparation';
export const GITHUB_ISSUE_TITLE_MAX_CHARS = 256;
export const IN_TMUX_BY_HUMAN_STATUS_NAME = 'in tmux by human';
export const CHORE_LABEL_NAME = 'chore';

export type ConsoleProjectBinding = {
  pjcode: string;
  project: Project;
};

export type ConsoleProjectResolver = (
  pjcode: string,
) => Promise<ConsoleProjectBinding | null>;

export type ConsolePjcodeValidator = (pjcode: string) => boolean;

export type ConsoleIssueRepositoryResolver = (
  issueOrPullRequestUrl: string,
) => IssueRepository;

export type ConsoleProjectRepositoryResolver = (
  projectUrl: string,
) => Pick<ProjectRepository, 'updateStoryList' | 'getProject'>;

export type ConsoleOperationContext = {
  resolveIssueRepository: ConsoleIssueRepositoryResolver;
  resolveIssueRepositoryForProjectUrl?:
    ((projectUrl: string) => IssueRepository) | null;
  resolveProject: ConsoleProjectResolver;
  isPjcodeConfigured: ConsolePjcodeValidator;
  isRepositoryConfigured:
    ((owner: string, repository: string) => boolean) | null;
  consoleDataOutputDir: string | null;
  operationQueueNamespace?: string;
  consoleActionStoreDir?: string | null;
  attachmentOutbox?: ConsoleAttachmentOutbox;
  // Rebuilds the console lists after a story write; null when the console
  // serves no lists. See createConsoleListsRebuilder.
  rebuildConsoleLists?: ConsoleListsRebuilder | null;
  createdIssueListingDelaysMs?: readonly number[];
  addIssueToProjectVerifyDelaysMs?: readonly number[];
  duplicateSweeper?: Pick<DuplicateSweeper, 'schedule'> | null;
  issueAttachmentRepository: IssueAttachmentRepository | null;
  resolveProjectRepository: ConsoleProjectRepositoryResolver | null;
  invalidateProject: ((pjcode: string) => void) | null;
  updateProjectCacheEntry:
    ((pjcode: string, updatedProject: Project) => void) | null;
  patchItemIntoQueuedTab:
    | ((
        pjcode: string,
        projectItemId: string,
        canonicalStatusName: string,
      ) => void)
    | null;
  resolveWorkflowProjectBinding:
    (() => Promise<ConsoleProjectBinding | null>) | null;
  workflowRepositoryNameWithOwner: string | null;
  listProjectBindings?: (() => Promise<ConsoleProjectBinding[]>) | null;
  priorAttempt?: ConsoleActionRecord | null;
  actionOnceClaimed?: boolean;
  resolveGithubTokenCandidates?: (owner: string) => string[];
};

export type { ConsoleOperationResponse } from './consolePressedOperationQueue';

const rethrowPressedRateLimit = (error: unknown): void => {
  if (!isRateLimitWaitAllowed() && isGitHubRateLimitError(error)) throw error;
};

const ok = (): ConsoleOperationResponse => ({
  statusCode: 200,
  body: { ok: true },
});

const inMemoryActionRecords = new Map<string, ConsoleActionRecord>();
const pendingActionResults = new Map<
  string,
  Promise<ConsoleOperationResponse>
>();
const reservedActionIds = new Set<string>();
const isHttpStatusError = (error: unknown): error is { status: number } =>
  error !== null &&
  typeof error === 'object' &&
  'status' in error &&
  typeof error.status === 'number';

const operationErrorMessage = (error: unknown): string =>
  error instanceof Error && error.message.length > 0
    ? error.message
    : String(error);

const badRequest = (message: string): ConsoleOperationResponse => ({
  statusCode: 400,
  body: { error: message },
});

const badGateway = (message: string): ConsoleOperationResponse => ({
  statusCode: 502,
  body: { error: message },
});

const forbidden = (message: string): ConsoleOperationResponse => ({
  statusCode: 403,
  body: { error: message },
});

const rejectWhenRepositoryIsNotConfigured = (
  context: ConsoleOperationContext,
  owner: string,
  repository: string,
): ConsoleOperationResponse | null =>
  context.isRepositoryConfigured === null ||
  !context.isRepositoryConfigured(owner, repository)
    ? forbidden(
        `repository "${owner}/${repository}" is not configured for a console project`,
      )
    : null;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

type ConsoleElapsedTimeAction = ConsoleElapsedTimeRecord;

const readConsoleElapsedTimeAction = (
  body: Record<string, unknown>,
): ConsoleElapsedTimeAction | ConsoleOperationResponse | null => {
  const hasElapsed = body.openedToActionMs !== undefined;
  if (!hasElapsed) return null;
  if (
    typeof body.openedToActionMs !== 'number' ||
    !Number.isFinite(body.openedToActionMs) ||
    !Number.isInteger(body.openedToActionMs) ||
    body.openedToActionMs < 0
  ) {
    return badRequest('openedToActionMs must be a finite non-negative integer');
  }
  if (!isNonEmptyString(body.elapsedAction)) return null;
  if (body.elapsedValue !== undefined && typeof body.elapsedValue !== 'string')
    return null;
  return {
    openedToActionMs: body.openedToActionMs,
    action: body.elapsedAction,
    ...(typeof body.elapsedValue === 'string'
      ? { value: body.elapsedValue }
      : {}),
  };
};

const appendElapsedTimeIfRecordable = (
  itemUrl: string,
  commentBody: string,
  elapsedAction: ConsoleElapsedTimeAction | null,
): string =>
  elapsedAction !== null && shouldRecordConsoleElapsedTime(itemUrl)
    ? appendConsoleElapsedTimeLine(
        commentBody,
        formatConsoleElapsedTimeLine(elapsedAction),
      )
    : commentBody;

const postElapsedTimeCommentAfterAction = async (
  issueRepository: IssueRepository,
  itemUrl: string,
  elapsedAction: ConsoleElapsedTimeAction | null,
): Promise<boolean | 'failed'> => {
  if (elapsedAction === null || !shouldRecordConsoleElapsedTime(itemUrl)) {
    return false;
  }
  const body = formatConsoleElapsedTimeLine(elapsedAction);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await issueRepository.createCommentByUrl(itemUrl, body);
      return true;
    } catch (error) {
      rethrowPressedRateLimit(error);
      if (attempt === 1) {
        console.error(
          '[console-operation] elapsed time comment post failed:',
          { url: itemUrl },
          error,
        );
        return 'failed';
      }
    }
  }
  return 'failed';
};

const successAfterElapsedTimeComment = async (
  issueRepository: IssueRepository,
  itemUrl: string,
  elapsedAction: ConsoleElapsedTimeAction | null,
): Promise<ConsoleOperationResponse> => {
  const elapsedCommentPosted = await postElapsedTimeCommentAfterAction(
    issueRepository,
    itemUrl,
    elapsedAction,
  );
  return withElapsedCommentRetryData(
    {
      statusCode: 200,
      body: {
        ok: true,
        ...(elapsedCommentPosted === true
          ? { elapsedCommentPosted: true }
          : {}),
        ...(elapsedCommentPosted === 'failed'
          ? { elapsedCommentFailed: true, elapsedCommentPending: true }
          : {}),
      },
    },
    itemUrl,
    elapsedAction,
    elapsedCommentPosted,
  );
};

type ConsoleElapsedCommentRetry = {
  itemUrl: string;
  elapsedAction: ConsoleElapsedTimeAction;
};

const ELAPSED_COMMENT_RETRY_DELAYS_MS = [
  30_000, 120_000, 600_000, 1_800_000, 7_200_000,
] as const;

const elapsedCommentFailureBody = (
  body: Record<string, unknown>,
  retryAttempt: number,
): Record<string, unknown> => {
  const result: Record<string, unknown> = {
    ...body,
    elapsedCommentRetryAttempt: retryAttempt,
  };
  if (ELAPSED_COMMENT_RETRY_DELAYS_MS[retryAttempt] === undefined) {
    delete result.elapsedCommentPending;
  } else {
    result.elapsedCommentPending = true;
  }
  return result;
};

const writeActionRecord = (
  context: ConsoleOperationContext,
  actionId: string,
  response: { statusCode: number; body: unknown },
  recordedAtMs: number,
): ConsoleActionRecord => {
  const body = isRecord(response.body) ? response.body : {};
  const record = { recordedAtMs, statusCode: response.statusCode, body };
  if (
    context.consoleDataOutputDir === null ||
    !writeConsoleActionRecord(
      context.consoleDataOutputDir,
      actionId,
      record,
      recordedAtMs,
    )
  ) {
    inMemoryActionRecords.set(actionId, record);
  }
  return record;
};

export const readStoredActionRecordFor = (
  context: ConsoleOperationContext,
  actionId: string,
): ConsoleActionRecord | null => {
  const record =
    context.consoleDataOutputDir === null
      ? null
      : readConsoleActionRecordById(
          context.consoleDataOutputDir,
          actionId,
          Date.now(),
        );
  const memoryRecord = inMemoryActionRecords.get(actionId) ?? null;
  const currentMemoryRecord =
    memoryRecord !== null && memoryRecord.recordedAtMs <= Date.now()
      ? memoryRecord
      : null;
  return context.consoleDataOutputDir === null
    ? currentMemoryRecord
    : (record ?? currentMemoryRecord);
};

const elapsedCommentRetryTimers = new Map<
  string,
  ReturnType<typeof setTimeout>
>();

const scheduleElapsedCommentRetry = (
  context: ConsoleOperationContext,
  actionId: string,
  record: ConsoleActionRecord,
  nowMs: number,
): boolean => {
  if (record.body.elapsedCommentPosted === true) return false;
  const retry = readElapsedCommentRetry(record.body);
  const attempt =
    typeof record.body.elapsedCommentRetryAttempt === 'number' &&
    Number.isInteger(record.body.elapsedCommentRetryAttempt) &&
    record.body.elapsedCommentRetryAttempt >= 0
      ? record.body.elapsedCommentRetryAttempt
      : 0;
  const delayMs = ELAPSED_COMMENT_RETRY_DELAYS_MS[attempt];
  if (retry === null || delayMs === undefined) return false;
  const previousTimer = elapsedCommentRetryTimers.get(actionId);
  if (previousTimer !== undefined) clearTimeout(previousTimer);
  const remainingDelayMs = Math.max(0, record.recordedAtMs + delayMs - nowMs);
  const timer = setTimeout(() => {
    elapsedCommentRetryTimers.delete(actionId);
    const currentRecord =
      readStoredActionRecordFor(context, actionId) ?? record;
    if (
      currentRecord === null ||
      currentRecord.body.elapsedCommentPosted === true
    )
      return;
    void successAfterElapsedTimeComment(
      context.resolveIssueRepository(retry.itemUrl),
      retry.itemUrl,
      retry.elapsedAction,
    ).then(
      (response) => {
        const nextBody = isRecord(response.body) ? response.body : {};
        writeActionRecord(
          context,
          actionId,
          {
            ...response,
            body: {
              ...nextBody,
              ...(nextBody.elapsedCommentFailed === true
                ? elapsedCommentFailureBody(nextBody, attempt + 1)
                : {}),
            },
          },
          Date.now(),
        );
        const nextRecord = readStoredActionRecordFor(context, actionId);
        if (nextRecord !== null) {
          scheduleElapsedCommentRetry(
            context,
            actionId,
            nextRecord,
            Date.now(),
          );
        }
      },
      (error: unknown) => {
        console.error('[elapsed-comment-retry] retry failed:', error);
        const failedBody = {
          ...currentRecord.body,
        };
        const failedRecord = writeActionRecord(
          context,
          actionId,
          {
            statusCode: 200,
            body: elapsedCommentFailureBody(failedBody, attempt + 1),
          },
          Date.now(),
        );
        scheduleElapsedCommentRetry(
          context,
          actionId,
          failedRecord,
          Date.now(),
        );
      },
    );
  }, remainingDelayMs);
  elapsedCommentRetryTimers.set(actionId, timer);
  if (typeof timer.unref === 'function') timer.unref();
  return true;
};

export const resumeConsoleElapsedCommentRetries = (
  context: ConsoleOperationContext,
  nowMs = Date.now(),
): number => {
  const records =
    context.consoleDataOutputDir === null
      ? [...inMemoryActionRecords.entries()]
      : Object.entries(
          readConsoleActionRecords(context.consoleDataOutputDir, nowMs),
        );
  let scheduledCount = 0;
  for (const [actionId, record] of records) {
    if (
      record.body.elapsedCommentFailed === true &&
      scheduleElapsedCommentRetry(context, actionId, record, nowMs)
    )
      scheduledCount += 1;
  }
  return scheduledCount;
};

const withElapsedCommentRetryData = (
  response: ConsoleOperationResponse,
  itemUrl: string,
  elapsedAction: ConsoleElapsedTimeAction | null,
  elapsedCommentPosted: boolean | 'failed',
): ConsoleOperationResponse =>
  elapsedCommentPosted === 'failed' && elapsedAction !== null
    ? {
        ...response,
        body: {
          ...(isRecord(response.body) ? response.body : {}),
          elapsedCommentRetry: { itemUrl, elapsedAction },
        },
      }
    : response;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readElapsedCommentRetry = (
  body: Record<string, unknown>,
): ConsoleElapsedCommentRetry | null => {
  const retry = body.elapsedCommentRetry;
  if (!isRecord(retry) || !isNonEmptyString(retry.itemUrl)) return null;
  const elapsedAction = retry.elapsedAction;
  if (!isRecord(elapsedAction)) return null;
  if (
    !isNonEmptyString(elapsedAction.action) ||
    typeof elapsedAction.openedToActionMs !== 'number' ||
    !Number.isFinite(elapsedAction.openedToActionMs) ||
    !Number.isInteger(elapsedAction.openedToActionMs) ||
    elapsedAction.openedToActionMs < 0 ||
    (elapsedAction.value !== undefined &&
      typeof elapsedAction.value !== 'string')
  ) {
    return null;
  }
  return {
    itemUrl: retry.itemUrl,
    elapsedAction: {
      openedToActionMs: elapsedAction.openedToActionMs,
      action: elapsedAction.action,
      ...(typeof elapsedAction.value === 'string'
        ? { value: elapsedAction.value }
        : {}),
    },
  };
};

const isStaleNodeIdError = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.includes('Could not resolve to a node with the global id');

const isPullRequestUrl = (url: string): boolean =>
  /github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(url);

const isValidIssueOrPullRequestUrl = (url: string): boolean =>
  /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/(issues|pull)\/\d+$/.test(
    url,
  );

const isReviewCommentSide = (
  value: unknown,
): value is PullRequestReviewCommentSide =>
  value === 'LEFT' || value === 'RIGHT';

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

const resolveStatusId = (
  project: Project,
  statusName: string,
): string | null => {
  const lower = statusName.toLowerCase();
  const match = project.status.statuses.find(
    (option) => option.name.toLowerCase() === lower,
  );
  return match ? match.id : null;
};

const projectItemReference = (
  issueUrl: string,
  projectItemId: string,
): Issue => ({
  nameWithOwner: '',
  number: 0,
  title: '',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: issueUrl,
  assignees: [],
  labels: [],
  org: '',
  repo: '',
  body: '',
  itemId: projectItemId,
  isPr: isPullRequestUrl(issueUrl),
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const CONSOLE_OWNER_LIST_MOVE_RETRY_DELAY_MS = 5 * 1000;

const applyConsoleOwnerListMove = (
  consoleDataOutputDir: string,
  pjcode: string,
  apply: () => void,
): void => {
  try {
    withConsoleListsWriteLock(consoleDataOutputDir, pjcode, apply);
  } catch (error) {
    if (!(error instanceof ConsoleListsWriteLockUnavailableError)) throw error;
    console.error(`Deferred a console list move for ${pjcode}:`, error);
    setTimeout(() => {
      try {
        applyConsoleOwnerListMove(consoleDataOutputDir, pjcode, apply);
      } catch (retryError) {
        console.error(
          `Failed to apply a deferred console list move for ${pjcode}:`,
          retryError,
        );
      }
    }, CONSOLE_OWNER_LIST_MOVE_RETRY_DELAY_MS).unref();
  }
};

const recordDone = (
  context: ConsoleOperationContext,
  pjcode: string,
  projectItemId: string,
): void => {
  if (context.consoleDataOutputDir === null) {
    return;
  }
  const consoleDataOutputDir = context.consoleDataOutputDir;
  const movedAtMs = Date.now();
  applyConsoleOwnerListMove(consoleDataOutputDir, pjcode, () => {
    recordDoneProjectItemIdAcrossTabs(
      consoleDataOutputDir,
      pjcode,
      projectItemId,
    );
    appendConsoleOwnerMove(consoleDataOutputDir, pjcode, {
      projectItemId,
      tabs: CONSOLE_OWNER_REMOVAL_TABS,
      movedAtMs,
    });
  });
};

const recordDoneForStatusChange = (
  context: ConsoleOperationContext,
  pjcode: string,
  projectItemId: string,
): void => {
  if (context.consoleDataOutputDir === null) {
    return;
  }
  const consoleDataOutputDir = context.consoleDataOutputDir;
  const movedAtMs = Date.now();
  applyConsoleOwnerListMove(consoleDataOutputDir, pjcode, () => {
    recordDoneProjectItemIdForTabs(
      consoleDataOutputDir,
      pjcode,
      projectItemId,
      CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES,
    );
    appendConsoleOwnerMove(consoleDataOutputDir, pjcode, {
      projectItemId,
      tabs: consoleOwnerMoveTabs(CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES),
      movedAtMs,
    });
  });
};

const recordDoneForStoryChange = (
  context: ConsoleOperationContext,
  pjcode: string,
  projectItemId: string,
): void => {
  if (context.consoleDataOutputDir === null) {
    return;
  }
  const consoleDataOutputDir = context.consoleDataOutputDir;
  const movedAtMs = Date.now();
  applyConsoleOwnerListMove(consoleDataOutputDir, pjcode, () => {
    recordDoneProjectItemIdForTabs(
      consoleDataOutputDir,
      pjcode,
      projectItemId,
      CONSOLE_DONE_STORY_SELECTED_TAB_NAMES,
    );
    appendConsoleOwnerMove(consoleDataOutputDir, pjcode, {
      projectItemId,
      tabs: consoleOwnerMoveTabs(CONSOLE_DONE_STORY_SELECTED_TAB_NAMES),
      movedAtMs,
    });
  });
};

const recordTaskClose = (
  context: ConsoleOperationContext,
  pjcode: string,
): void => {
  if (context.consoleDataOutputDir === null) {
    return;
  }
  appendCloseEvent(context.consoleDataOutputDir, pjcode, Date.now());
};

const resolveBinding = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleProjectBinding | ConsoleOperationResponse> => {
  const pjcode = body.pjcode;
  if (!isNonEmptyString(pjcode)) {
    return badRequest('pjcode is required');
  }
  const nameWithOwner = body.nameWithOwner;
  const matchesConfiguredWorkflowRepository =
    context.workflowRepositoryNameWithOwner !== null &&
    nameWithOwner === context.workflowRepositoryNameWithOwner;
  if (
    matchesConfiguredWorkflowRepository &&
    context.resolveWorkflowProjectBinding !== null
  ) {
    const workflowBinding = await context.resolveWorkflowProjectBinding();
    if (workflowBinding !== null) {
      return workflowBinding;
    }
  }
  const binding = await context.resolveProject(pjcode);
  if (binding === null) {
    return badRequest(`no project configured for pjcode "${pjcode}"`);
  }
  return binding;
};

type LinkedProjectItemResult =
  | { kind: 'linked'; itemUrl: string }
  | { kind: 'rejected'; response: ConsoleOperationResponse };

const findLinkedProjectItem = async (
  issueRepository: IssueRepository,
  project: Project,
  prUrl: string,
  projectItemId: string,
  includeClosedPullRequests: boolean,
): Promise<LinkedProjectItemResult> => {
  const item = await findProjectItemWithRefresh(
    issueRepository,
    project,
    projectItemId,
  );
  if (item === undefined) {
    return {
      kind: 'rejected',
      response: badRequest(
        `project item "${projectItemId}" not found in project`,
      ),
    };
  }
  const associatedPullRequestUrls = item.isPr
    ? [item.url]
    : (
        await issueRepository.findRelatedOpenPRs(item.url, {
          includeCiStatusUnavailable: true,
          ...(includeClosedPullRequests ? { includeClosedPullRequests } : {}),
        })
      ).map((pullRequest) => pullRequest.url);
  if (!associatedPullRequestUrls.includes(prUrl)) {
    return {
      kind: 'rejected',
      response: forbidden(
        `pull request "${prUrl}" is not linked to project item "${projectItemId}"`,
      ),
    };
  }
  return { kind: 'linked', itemUrl: item.url };
};

const rejectWhenPullRequestIsNotLinkedToProjectItem = async (
  issueRepository: IssueRepository,
  project: Project,
  prUrl: string,
  projectItemId: string,
  includeClosedPullRequests: boolean,
): Promise<ConsoleOperationResponse | null> => {
  const linked = await findLinkedProjectItem(
    issueRepository,
    project,
    prUrl,
    projectItemId,
    includeClosedPullRequests,
  );
  return linked.kind === 'rejected' ? linked.response : null;
};

const rejectWhenUrlIsNotProjectItemUrl = async (
  issueRepository: IssueRepository,
  project: Project,
  url: string,
  projectItemId: string,
): Promise<ConsoleOperationResponse | null> => {
  const item = await findProjectItemWithRefresh(
    issueRepository,
    project,
    projectItemId,
  );
  if (item === undefined) {
    return badRequest(`project item "${projectItemId}" not found in project`);
  }
  if (item.url !== url) {
    return forbidden(
      `url "${url}" is not the url of project item "${projectItemId}"`,
    );
  }
  return null;
};

const findProjectItemWithRefresh = async (
  issueRepository: IssueRepository,
  project: Project,
  projectItemId: string,
): Promise<ProjectItemReference | undefined> => {
  let directLookupFailure: { error: unknown } | undefined;
  try {
    const directMatch = await issueRepository.getProjectItemById(projectItemId);
    if (directMatch) {
      return directMatch.projectId === project.id ? directMatch : undefined;
    }
  } catch (error) {
    rethrowPressedRateLimit(error);
    if (error instanceof GraphqlRateLimitError) {
      throw error;
    }
    console.error(
      '[findProjectItemWithRefresh] direct item lookup failed; reading the project board:',
      error,
    );
    directLookupFailure = { error };
  }
  const firstResult = await issueRepository.getAllIssues(project.id);
  const firstMatch = firstResult.issues.find(
    (issue) => issue.itemId === projectItemId,
  );
  if (firstMatch !== undefined) {
    return {
      itemId: firstMatch.itemId,
      projectId: project.id,
      url: firstMatch.url,
      isPr: firstMatch.isPr,
    };
  }
  const refreshedResult = await issueRepository.getAllIssues(project.id, {
    refresh: true,
  });
  const refreshedMatch = refreshedResult.issues.find(
    (issue) => issue.itemId === projectItemId,
  );
  if (refreshedMatch !== undefined) {
    return {
      itemId: refreshedMatch.itemId,
      projectId: project.id,
      url: refreshedMatch.url,
      isPr: refreshedMatch.isPr,
    };
  }
  if (directLookupFailure !== undefined) {
    throw directLookupFailure.error;
  }
  return undefined;
};

const isOperationResponse = <T extends object>(
  value: T | ConsoleOperationResponse,
): value is ConsoleOperationResponse => Object.hasOwn(value, 'statusCode');

type ProjectWithStory = Project & { story: NonNullable<Project['story']> };

const FRESH_STORY_LIST_UNAVAILABLE_MESSAGE =
  'could not read the current story list from GitHub; nothing was written';

// A story list is written back to GitHub as a full list, so it is only ever
// built from a read made for this request. A stale list is never used as a
// fallback, because writing it would overwrite edits GitHub already holds.
const requireFreshProjectWithStory = (
  freshProject: Project | null,
): ProjectWithStory | ConsoleOperationResponse => {
  if (!freshProject?.story) {
    return badGateway(FRESH_STORY_LIST_UNAVAILABLE_MESSAGE);
  }
  return { ...freshProject, story: freshProject.story };
};

const resolveFreshStoryOption = async (
  projectRepository: Pick<ProjectRepository, 'updateStoryList' | 'getProject'>,
  project: Project,
  storyOptionId: string,
  notFoundMessage: string,
): Promise<
  | {
      storyOption: FieldOption;
      freshStories: FieldOption[];
      projectWithFreshStoryFieldId: ProjectWithStory;
    }
  | ConsoleOperationResponse
> => {
  const freshProject = requireFreshProjectWithStory(
    await projectRepository.getProject(project.id),
  );
  if (isOperationResponse(freshProject)) {
    return freshProject;
  }
  const storyOption = freshProject.story.stories.find(
    (s) => s.id === storyOptionId,
  );
  if (storyOption === undefined) {
    return badRequest(notFoundMessage);
  }
  return {
    storyOption,
    freshStories: freshProject.story.stories,
    projectWithFreshStoryFieldId: freshProject,
  };
};

const resolveConfiguredPjcode = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): string | ConsoleOperationResponse => {
  const pjcode = body.pjcode;
  if (!isNonEmptyString(pjcode)) {
    return badRequest('pjcode is required');
  }
  if (!context.isPjcodeConfigured(pjcode)) {
    return badRequest(`no project configured for pjcode "${pjcode}"`);
  }
  return pjcode;
};

const EXPECTED_STATUS_NAME_KEY = 'expectedStatusName';

type ExpectedStatusAtActionTime =
  { present: false } | { present: true; statusName: string | null };

const readExpectedStatusAtActionTime = (
  body: Record<string, unknown>,
): ExpectedStatusAtActionTime => {
  if (!Object.prototype.hasOwnProperty.call(body, EXPECTED_STATUS_NAME_KEY)) {
    return { present: false };
  }
  const rawValue = body[EXPECTED_STATUS_NAME_KEY];
  return {
    present: true,
    statusName: typeof rawValue === 'string' ? rawValue : null,
  };
};

const runWithExpectedStatusAtActionTime = <T>(
  expectedStatusAtActionTime: ExpectedStatusAtActionTime,
  task: () => Promise<T>,
): Promise<T> =>
  expectedStatusAtActionTime.present
    ? runWithExpectedStatusName(expectedStatusAtActionTime.statusName, task)
    : task();

const describeStatusNameForMismatchMessage = (
  statusName: string | null,
): string => (statusName === null ? 'no Status' : `"${statusName}"`);

const statusChangedSinceQueuedResponse = (
  expectedStatusName: string | null,
  liveStatusName: string | null,
): ConsoleOperationResponse =>
  badRequest(
    `Status changed since this action was queued: expected ${describeStatusNameForMismatchMessage(
      expectedStatusName,
    )} but the issue's Status is now ${describeStatusNameForMismatchMessage(
      liveStatusName,
    )}. Please re-check the issue and act again.`,
  );

const rejectWhenStatusChangedBeforePullRequestWrite = async (
  issueRepository: IssueRepository,
  taskItemUrl: string,
  expectedStatusAtActionTime: ExpectedStatusAtActionTime,
  targetStatusName?: string,
): Promise<ConsoleOperationResponse | null> => {
  if (!expectedStatusAtActionTime.present) {
    return null;
  }
  const liveIssue = await issueRepository.getIssueByUrl(taskItemUrl, {
    bypassCache: true,
  });
  if (liveIssue === null) {
    return badGateway(`issue "${taskItemUrl}" could not be loaded`);
  }
  const liveStatusName = liveIssue.status;
  if (
    targetStatusName === undefined &&
    liveStatusName?.toLowerCase() ===
      AWAITING_WORKSPACE_STATUS_NAME.toLowerCase()
  ) {
    return null;
  }
  if (
    targetStatusName !== undefined &&
    liveStatusName?.toLowerCase() === targetStatusName.toLowerCase()
  ) {
    return null;
  }
  if (liveStatusName !== expectedStatusAtActionTime.statusName) {
    return statusChangedSinceQueuedResponse(
      expectedStatusAtActionTime.statusName,
      liveStatusName,
    );
  }
  return null;
};

const logStaleStatusOperation = (
  outcome: 'skipped' | 'overwritten',
  issueUrl: string,
  statusAtTap: string | null,
  currentStatus: string | null,
  targetStatus: string,
): void => {
  console.log(
    `[console-operation] stale status operation ${outcome}: issue=${issueUrl} statusAtTap=${JSON.stringify(statusAtTap)} current=${JSON.stringify(currentStatus)} target=${JSON.stringify(targetStatus)}`,
  );
};

type StaleOverwrite = {
  statusAtTap: string | null;
  currentStatus: string | null;
};

type StatusWriteDecision =
  | { kind: 'write'; staleOverwrite: StaleOverwrite | null }
  | { kind: 'alreadyTarget' }
  | { kind: 'skipped' }
  | { kind: 'failed'; response: ConsoleOperationResponse };

const decideStatusWrite = async (
  issueRepository: IssueRepository,
  issueUrl: string,
  statusName: string,
  expectedStatusAtActionTime: ExpectedStatusAtActionTime,
): Promise<StatusWriteDecision> => {
  if (!expectedStatusAtActionTime.present) {
    return { kind: 'write', staleOverwrite: null };
  }
  const liveIssue = await issueRepository.getIssueByUrl(issueUrl, {
    bypassCache: true,
  });
  if (liveIssue === null) {
    return {
      kind: 'failed',
      response: badGateway(`issue "${issueUrl}" could not be loaded`),
    };
  }
  const liveStatusName = liveIssue.status;
  if (liveStatusName?.toLowerCase() === statusName.toLowerCase()) {
    return { kind: 'alreadyTarget' };
  }
  if (liveStatusName === expectedStatusAtActionTime.statusName) {
    return { kind: 'write', staleOverwrite: null };
  }
  if (liveStatusName?.toLowerCase() === PREPARATION_STATUS_NAME) {
    logStaleStatusOperation(
      'skipped',
      issueUrl,
      expectedStatusAtActionTime.statusName,
      liveStatusName,
      statusName,
    );
    return { kind: 'skipped' };
  }
  return {
    kind: 'write',
    staleOverwrite: {
      statusAtTap: expectedStatusAtActionTime.statusName,
      currentStatus: liveStatusName,
    },
  };
};

const writeStatusForDecision = async (
  issueRepository: IssueRepository,
  project: Project,
  issueUrl: string,
  projectItemId: string,
  statusId: string,
  statusName: string,
  expectedStatusAtActionTime: ExpectedStatusAtActionTime,
  decision: { kind: 'write'; staleOverwrite: StaleOverwrite | null },
): Promise<void> => {
  if (decision.staleOverwrite !== null) {
    logStaleStatusOperation(
      'overwritten',
      issueUrl,
      decision.staleOverwrite.statusAtTap,
      decision.staleOverwrite.currentStatus,
      statusName,
    );
  }
  const updateStatus = () =>
    issueRepository.updateStatus(
      project,
      projectItemReference(issueUrl, projectItemId),
      statusId,
    );
  if (expectedStatusAtActionTime.present) {
    await runWithExpectedStatusName(
      expectedStatusAtActionTime.statusName,
      updateStatus,
    );
  } else {
    const cachedIssues = await issueRepository.readCachedIssues(project.id);
    const cachedIssue = cachedIssues?.issues.find(
      (issue) => issue.url === issueUrl,
    );
    if (typeof cachedIssue?.status !== 'string') {
      await updateStatus();
      return;
    }
    await runWithExpectedStatusName(cachedIssue.status, updateStatus);
  }
};

const ownerSeenForProjectField = async (
  issueRepository: IssueRepository,
  issueUrl: string,
  field:
    | 'story'
    | 'nextActionDate'
    | 'nextActionHour'
    | 'agentOptionId'
    | 'dependedIssueUrls',
  knownIssue?: Issue | null,
): Promise<{
  story?: string | null;
  nextActionDate?: string | null;
  nextActionHour?: number | null;
  agentOptionId?: string | null;
  dependedIssueUrls?: string[] | null;
}> => {
  const issue =
    knownIssue === undefined
      ? await readIssueForWritePreRead(issueRepository, issueUrl)
      : knownIssue;
  if (field === 'nextActionDate') {
    return {
      nextActionDate: issue?.nextActionDate?.toISOString().slice(0, 10) ?? null,
    };
  }
  return { [field]: issue?.[field] ?? null };
};

type RateLimitedWritePreReadIssueUrls = Set<string>;

const consumeRateLimitedWritePreRead = (
  issueUrls: RateLimitedWritePreReadIssueUrls,
  issueUrl: string,
): boolean => issueUrls.delete(issueUrl);

const readIssueForWritePreRead = async (
  issueRepository: IssueRepository,
  issueUrl: string,
  rateLimitedIssueUrls?: RateLimitedWritePreReadIssueUrls,
): Promise<Issue | null> => {
  try {
    return await issueRepository.getIssueByUrlForWritePreRead(issueUrl);
  } catch (error) {
    if (!(error instanceof GitHubRateLimitError)) throw error;
    try {
      return await issueRepository.getIssueByUrl(issueUrl);
    } catch (fallbackError) {
      if (!(fallbackError instanceof GitHubRateLimitError)) throw fallbackError;
      const repositoryReference = extractRepositoryReference(issueUrl);
      if (repositoryReference === null) throw fallbackError;
      rateLimitedIssueUrls?.add(issueUrl);
      const issueNumberMatch = /\/(?:issues|pull)\/(\d+)(?:$|[/?#])/.exec(
        issueUrl,
      );
      return {
        nameWithOwner: `${repositoryReference.owner}/${repositoryReference.repo}`,
        number: Number(issueNumberMatch?.[1] ?? 0),
        title: '',
        state: 'OPEN',
        status: null,
        story: null,
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        url: issueUrl,
        assignees: [],
        labels: [],
        org: repositoryReference.owner,
        repo: repositoryReference.repo,
        body: '',
        itemId: '',
        isPr: issueUrl.includes('/pull/'),
        isInProgress: false,
        isClosed: false,
        createdAt: new Date(0),
        author: '',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
      };
    }
  }
};

type StatusWriteOutcome =
  | { kind: 'failed'; response: ConsoleOperationResponse }
  | { kind: 'applied' }
  | { kind: 'skipped' };

const skippedStatusWriteResponse = (): ConsoleOperationResponse => ({
  statusCode: 200,
  body: { ok: true, statusSet: false },
});

const updateStatusByName = async (
  issueRepository: IssueRepository,
  project: Project,
  issueUrl: string,
  projectItemId: string,
  statusName: string,
  expectedStatusAtActionTime: ExpectedStatusAtActionTime,
): Promise<StatusWriteOutcome> => {
  const statusId = resolveStatusId(project, statusName);
  if (statusId === null) {
    return {
      kind: 'failed',
      response: badRequest(
        `status option "${statusName}" not found in project`,
      ),
    };
  }
  const decision = await decideStatusWrite(
    issueRepository,
    issueUrl,
    statusName,
    expectedStatusAtActionTime,
  );
  if (decision.kind === 'failed') {
    return { kind: 'failed', response: decision.response };
  }
  if (decision.kind === 'skipped') {
    return { kind: 'skipped' };
  }
  if (decision.kind === 'write') {
    await writeStatusForDecision(
      issueRepository,
      project,
      issueUrl,
      projectItemId,
      statusId,
      statusName,
      expectedStatusAtActionTime,
      decision,
    );
  }
  return { kind: 'applied' };
};

const isMergeConflictRejectionError = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.includes('HTTP 405') &&
  error.message.toLowerCase().includes('merge conflicts');

const isHeadChangedRejectionError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes('HTTP 409');

const addChoreLabel = async (
  issueRepository: IssueRepository,
  issueUrl: string,
  rateLimitedIssueUrls: RateLimitedWritePreReadIssueUrls,
): Promise<ConsoleOperationResponse | null> => {
  const issue = await readIssueForWritePreRead(
    issueRepository,
    issueUrl,
    rateLimitedIssueUrls,
  );
  if (issue === null) {
    return badGateway(`issue "${issueUrl}" could not be loaded`);
  }
  if (issue.labels.includes(CHORE_LABEL_NAME)) {
    return null;
  }
  const updateResult = await runWithOwnerSeen({ labels: issue.labels }, () =>
    issueRepository.updateLabels(issue, [...issue.labels, CHORE_LABEL_NAME]),
  );
  if (isQueuedRateLimitWriteResult(updateResult)) {
    return { statusCode: 200, body: { ok: true, queued: true } };
  }
  return null;
};

const attachmentTextResolveInto = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
  textField: 'body' | 'commentBody',
  text: string,
): Promise<void> => {
  if (context.attachmentOutbox === undefined) return;
  const resolved = await context.attachmentOutbox.resolveText(text);
  if (resolved.ids.length > 0) body[textField] = resolved.text;
};

const hasPendingAttachmentLine = (
  text: string,
  attachmentIds: readonly string[],
): boolean =>
  attachmentIds.some((id) => text.includes(`server-attachment:${id}`));

const isDefinitelyRejectedPostError = (error: unknown): boolean => {
  if (!isRecord(error)) return false;
  const status =
    typeof error.status === 'number'
      ? error.status
      : isRecord(error.response) && typeof error.response.status === 'number'
        ? error.response.status
        : null;
  if (status !== null && status >= 400 && status < 500) return true;
  return (
    error.name === 'GitHubRateLimitError' ||
    (typeof error.message === 'string' && /rate limit/i.test(error.message))
  );
};

type PostedTextResult<T> = {
  result: T;
  targets: AttachmentWriteTarget[];
};

type AttachmentWriteTarget =
  | PostedTextTarget
  | {
      kind: 'issueBody';
      awaitingPostedText?: boolean;
    };

const registerAttachmentWrite = async (
  context: ConsoleOperationContext,
  issueUrl: string,
  text: string,
  target: AttachmentWriteTarget,
  attachmentIds: string[],
  held: boolean,
): Promise<string | null> => {
  const outbox = context.attachmentOutbox;
  if (outbox === undefined) return null;
  try {
    if (target.kind === 'reviewSummary') {
      const write = held
        ? outbox.holdWrite.bind(outbox)
        : outbox.deferWrite.bind(outbox);
      return await write(
        '/api/review',
        {
          action: 'replace_review_body',
          prUrl: issueUrl,
          ...(target.id === undefined ? {} : { reviewId: target.id }),
          commentBodyUpdateFromOutbox: true,
          commentBody: text,
        },
        attachmentIds,
      );
    }
    if (target.kind === 'issueBody') {
      const write = held
        ? outbox.holdWrite.bind(outbox)
        : outbox.deferWrite.bind(outbox);
      return await write(
        '/api/issuebody',
        {
          issueUrl,
          issueBodyUpdateFromOutbox: true,
          awaitingPostedText: target.awaitingPostedText,
          body: text,
        },
        attachmentIds,
      );
    }
    const body = {
      issueUrl,
      ...(target.id === undefined ? {} : { commentId: target.id }),
      commentKind: target.kind,
      commentBodyUpdateFromOutbox: true,
      body: text,
    };
    if (held)
      return await outbox.holdWrite('/api/comment', body, attachmentIds);
    await outbox.deferCommentBodyUpdate({
      issueUrl,
      ...(target.id === undefined ? {} : { commentId: target.id }),
      commentKind: target.kind,
      body: text,
      attachmentIds,
    });
    return null;
  } catch (error) {
    console.error(
      '[console-operation-api] failed to register a deferred attachment update:',
      { issueUrl, target },
      error,
    );
    return null;
  }
};

export const postTextWithAttachmentUpdates = async <T>(
  context: ConsoleOperationContext,
  issueUrl: string,
  postedText: string,
  expectedTargets: AttachmentWriteTarget[],
  post: () => Promise<PostedTextResult<T>>,
): Promise<T> => {
  const outbox = context.attachmentOutbox;
  const attachmentIds =
    outbox === undefined ? [] : await outbox.knownReferencedIds(postedText);
  if (outbox === undefined || attachmentIds.length === 0)
    return (await post()).result;
  const heldIds = (
    await Promise.all(
      expectedTargets.map((target) =>
        registerAttachmentWrite(
          context,
          issueUrl,
          postedText,
          target,
          attachmentIds,
          true,
        ),
      ),
    )
  ).filter((id): id is string => id !== null);
  try {
    const posted = await post();
    if (
      posted.targets.some(
        (target) => target.kind === 'reviewSummary' && target.id === undefined,
      )
    ) {
      for (const id of heldIds) await outbox.releaseWrite(id);
    } else if (posted.targets.length > 0) {
      for (const target of posted.targets)
        await registerAttachmentWrite(
          context,
          issueUrl,
          postedText,
          target,
          attachmentIds,
          false,
        );
      for (const id of heldIds) await outbox.discardWrite(id);
    } else {
      for (const id of heldIds) await outbox.releaseWrite(id);
    }
    return posted.result;
  } catch (error) {
    if (isDefinitelyRejectedPostError(error))
      for (const id of heldIds) await outbox.discardWrite(id);
    else for (const id of heldIds) await outbox.releaseWrite(id);
    throw error;
  }
};

const handleReviewImpl = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const rateLimitedIssueUrls = new Set<string>();
  const action = body.action;
  const prUrl = body.prUrl;
  const projectItemId = body.projectItemId;
  const expectedStatusAtActionTime = readExpectedStatusAtActionTime(body);
  if (!isNonEmptyString(action)) {
    return badRequest('action is required');
  }
  if (!isNonEmptyString(prUrl)) {
    return badRequest('prUrl is required');
  }
  if (action === 'replace_review_body') {
    const repository = context.resolveIssueRepository(prUrl);
    const reviewId = isPositiveInteger(body.reviewId)
      ? body.reviewId
      : await repository.findPullRequestReviewIdByBodyContaining(
          prUrl,
          Array.isArray(body.attachmentIds)
            ? body.attachmentIds
                .filter((id): id is string => typeof id === 'string')
                .map((id) => `server-attachment:${id}`)
            : [],
        );
    if (!isPositiveInteger(reviewId))
      return {
        statusCode: 404,
        body: { ok: false, error: 'review not found' },
      };
    let currentBody = await repository.getPullRequestReviewBody(
      prUrl,
      reviewId,
    );
    if (currentBody === null) {
      return {
        statusCode: 404,
        body: { ok: false, error: 'review not found' },
      };
    }
    if (
      body.commentBodyUpdateFromOutbox === true &&
      Array.isArray(body.attachmentIds) &&
      !hasPendingAttachmentLine(
        currentBody,
        body.attachmentIds.filter((id): id is string => typeof id === 'string'),
      )
    ) {
      return ok();
    }
    if (body.commentBodyUpdateFromOutbox === true && context.attachmentOutbox) {
      const boundedResolution =
        await context.attachmentOutbox.resolveTextAfterUploads(
          currentBody,
          1_000,
        );
      if (boundedResolution.pending) return ok();
      currentBody = await repository.getPullRequestReviewBody(prUrl, reviewId);
      if (currentBody === null) {
        return {
          statusCode: 404,
          body: { ok: false, error: 'review not found' },
        };
      }
    }
    const resolved =
      context.attachmentOutbox === undefined
        ? { text: currentBody, pending: false }
        : await context.attachmentOutbox.resolveText(currentBody);
    if (!resolved.pending)
      await repository.updatePullRequestReviewBody(
        prUrl,
        reviewId,
        resolved.text,
      );
    return ok();
  }
  if (!isNonEmptyString(projectItemId)) {
    return badRequest('projectItemId is required');
  }
  const elapsedActionResult = readConsoleElapsedTimeAction(body);
  if (elapsedActionResult !== null && isOperationResponse(elapsedActionResult))
    return elapsedActionResult;
  const elapsedAction = elapsedActionResult;
  if (isNonEmptyString(body.commentBody)) {
    await attachmentTextResolveInto(
      context,
      body,
      'commentBody',
      body.commentBody,
    );
  }
  if (action === 'close') {
    const configuredPjcode = resolveConfiguredPjcode(context, body);
    if (typeof configuredPjcode !== 'string') {
      return configuredPjcode;
    }
    const binding = await resolveBinding(context, body);
    if (isOperationResponse(binding)) {
      return binding;
    }
    const { project, pjcode } = binding;
    const linkFailure = await rejectWhenPullRequestIsNotLinkedToProjectItem(
      context.resolveIssueRepository(prUrl),
      project,
      prUrl,
      projectItemId,
      true,
    );
    if (linkFailure !== null) {
      return linkFailure;
    }
    const issueUrl = body.issueUrl;
    if (isNonEmptyString(issueUrl)) {
      const issueUrlFailure = await rejectWhenUrlIsNotProjectItemUrl(
        context.resolveIssueRepository(issueUrl),
        project,
        issueUrl,
        projectItemId,
      );
      if (issueUrlFailure !== null) {
        return issueUrlFailure;
      }
    }
    const statusFailure = isNonEmptyString(issueUrl)
      ? await runWithExpectedStatusAtActionTime(
          expectedStatusAtActionTime,
          () =>
            updateStatusByName(
              context.resolveIssueRepository(issueUrl),
              project,
              issueUrl,
              projectItemId,
              AWAITING_WORKSPACE_STATUS_NAME,
              expectedStatusAtActionTime,
            ),
        )
      : null;
    if (statusFailure?.kind === 'failed') {
      return statusFailure.response;
    }
    let commentPosted = context.priorAttempt?.body.commentPosted === true;
    if (isNonEmptyString(body.commentBody) && !commentPosted) {
      const postedText = appendElapsedTimeIfRecordable(
        prUrl,
        body.commentBody,
        elapsedAction,
      );
      await postTextWithAttachmentUpdates(
        context,
        prUrl,
        postedText,
        [{ kind: 'issue' }],
        async () => {
          const postedComment = await context
            .resolveIssueRepository(prUrl)
            .createCommentByUrl(prUrl, postedText);
          return {
            result: postedComment,
            targets:
              typeof postedComment?.id === 'number'
                ? [{ kind: 'issue', id: postedComment.id }]
                : [],
          };
        },
      );
      commentPosted = true;
    }
    try {
      await context.resolveIssueRepository(prUrl).closePullRequest(prUrl);
    } catch (error) {
      rethrowPressedRateLimit(error);
      if (!commentPosted) {
        throw error;
      }
      return {
        statusCode: 500,
        body: {
          ok: false,
          commentPosted: true,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
    if (statusFailure?.kind === 'skipped') {
      return skippedStatusWriteResponse();
    }
    recordDone(context, pjcode, projectItemId);
    return successAfterElapsedTimeComment(
      context.resolveIssueRepository(prUrl),
      prUrl,
      isNonEmptyString(body.commentBody) ||
        isNonEmptyString(body.issueCommentBody)
        ? null
        : elapsedAction,
    );
  }

  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { project, pjcode } = binding;

  if (action === 'unnecessary') {
    const issueUrl = body.issueUrl;
    if (!isNonEmptyString(issueUrl)) {
      return badRequest('issueUrl is required for unnecessary');
    }
    await readIssueForWritePreRead(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      rateLimitedIssueUrls,
    );
    const skipProjectItemValidation = consumeRateLimitedWritePreRead(
      rateLimitedIssueUrls,
      issueUrl,
    );
    const rejectIssueUrl =
      async (): Promise<ConsoleOperationResponse | null> =>
        skipProjectItemValidation
          ? null
          : rejectWhenUrlIsNotProjectItemUrl(
              context.resolveIssueRepository(issueUrl),
              project,
              issueUrl,
              projectItemId,
            );
    const rejectPullRequest =
      async (): Promise<ConsoleOperationResponse | null> =>
        skipProjectItemValidation
          ? null
          : rejectWhenPullRequestIsNotLinkedToProjectItem(
              context.resolveIssueRepository(prUrl),
              project,
              prUrl,
              projectItemId,
              true,
            );
    const firstFailure =
      prUrl === issueUrl ? await rejectIssueUrl() : await rejectPullRequest();
    if (firstFailure !== null) return firstFailure;
    const secondFailure =
      prUrl === issueUrl ? await rejectPullRequest() : await rejectIssueUrl();
    if (secondFailure !== null) return secondFailure;
    const labelFailure = await addChoreLabel(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      rateLimitedIssueUrls,
    );
    if (labelFailure !== null) {
      return labelFailure;
    }
    const failure = await runWithExpectedStatusAtActionTime(
      expectedStatusAtActionTime,
      () =>
        updateStatusByName(
          context.resolveIssueRepository(issueUrl),
          project,
          issueUrl,
          projectItemId,
          AWAITING_WORKSPACE_STATUS_NAME,
          expectedStatusAtActionTime,
        ),
    );
    if (failure.kind === 'failed') {
      return failure.response;
    }
    if (isNonEmptyString(body.commentBody)) {
      const postedText = isNonEmptyString(body.issueCommentBody)
        ? body.commentBody
        : appendElapsedTimeIfRecordable(prUrl, body.commentBody, elapsedAction);
      await postTextWithAttachmentUpdates(
        context,
        prUrl,
        postedText,
        [{ kind: 'review' }],
        async () => {
          const postedComment = await context
            .resolveIssueRepository(prUrl)
            .createCommentByUrl(prUrl, postedText);
          return {
            result: postedComment,
            targets:
              typeof postedComment?.id === 'number'
                ? [{ kind: 'review', id: postedComment.id }]
                : [],
          };
        },
      );
    }
    if (isNonEmptyString(body.issueCommentBody)) {
      const postedText = appendElapsedTimeIfRecordable(
        issueUrl,
        body.issueCommentBody,
        elapsedAction,
      );
      await postTextWithAttachmentUpdates(
        context,
        issueUrl,
        postedText,
        [{ kind: 'issue' }],
        async () => {
          const postedIssueComment = await context
            .resolveIssueRepository(issueUrl)
            .createCommentByUrl(issueUrl, postedText);
          return {
            result: postedIssueComment,
            targets:
              typeof postedIssueComment?.id === 'number'
                ? [{ kind: 'issue', id: postedIssueComment.id }]
                : [],
          };
        },
      );
    }
    await context.resolveIssueRepository(prUrl).closePullRequest(prUrl);
    if (failure.kind === 'skipped') {
      return skippedStatusWriteResponse();
    }
    recordDone(context, pjcode, projectItemId);
    return successAfterElapsedTimeComment(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      null,
    );
  }

  if (action === 'approve_and_merge') {
    const issueRepository = context.resolveIssueRepository(prUrl);
    const linked = await findLinkedProjectItem(
      issueRepository,
      project,
      prUrl,
      projectItemId,
      false,
    );
    if (linked.kind === 'rejected') {
      return linked.response;
    }
    const taskItemUrl = linked.itemUrl;
    const prStatus = await issueRepository.getOpenPullRequest(prUrl);
    if (prStatus === null) {
      return badRequest(
        'Cannot merge: pull request not found or already closed',
      );
    }
    const routeConflictToAwaitingWorkspace =
      async (): Promise<ConsoleOperationResponse> => {
        await issueRepository.createCommentByUrl(
          prUrl,
          appendElapsedTimeIfRecordable(
            prUrl,
            AUTO_STATUS_CHECK_CONFLICT_MESSAGE,
            elapsedAction,
          ),
        );
        const conflictFailure = await runWithExpectedStatusAtActionTime(
          expectedStatusAtActionTime,
          () =>
            updateStatusByName(
              issueRepository,
              project,
              taskItemUrl,
              projectItemId,
              AWAITING_WORKSPACE_STATUS_NAME,
              expectedStatusAtActionTime,
            ),
        );
        if (conflictFailure.kind === 'failed') {
          return conflictFailure.response;
        }
        if (conflictFailure.kind === 'skipped') {
          return skippedStatusWriteResponse();
        }
        recordDoneForStatusChange(context, pjcode, projectItemId);
        return successAfterElapsedTimeComment(issueRepository, prUrl, null);
      };
    if (prStatus.isConflicted) {
      return routeConflictToAwaitingWorkspace();
    }
    if (!prStatus.isPassedAllCiJob) {
      const missing = prStatus.missingRequiredCheckNames;
      const detail = missing.length > 0 ? `: ${missing.join(', ')}` : '';
      return badRequest(`Cannot merge: required checks are not green${detail}`);
    }
    const statusChangedFailure =
      await rejectWhenStatusChangedBeforePullRequestWrite(
        issueRepository,
        taskItemUrl,
        expectedStatusAtActionTime,
      );
    if (statusChangedFailure !== null) {
      return statusChangedFailure;
    }
    const priorMerged = context.priorAttempt?.body.merged === true;
    const prDetail = priorMerged
      ? null
      : await issueRepository.getPullRequestDetail(prUrl);
    const requestHeadSha = isNonEmptyString(body.headSha) ? body.headSha : null;
    const authenticatedUser = await issueRepository.getAuthenticatedUserLogin();
    const isSelfAuthored =
      prDetail !== null && prDetail.author === authenticatedUser;
    const ownerSeenHeadSha =
      requestHeadSha ??
      (typeof prDetail?.headSha === 'string' ? prDetail.headSha : null);
    const runPullRequestWrite = <T>(task: () => Promise<T>): Promise<T> =>
      ownerSeenHeadSha === null
        ? task()
        : runWithOwnerSeen({ headSha: ownerSeenHeadSha }, task);
    if (!priorMerged && !isSelfAuthored) {
      try {
        await runPullRequestWrite(() =>
          requestHeadSha === null
            ? issueRepository.approvePullRequest(prUrl)
            : issueRepository.approvePullRequest(prUrl, requestHeadSha),
        );
      } catch (error) {
        if (!(error instanceof Error && error.message.includes('HTTP 422'))) {
          throw error;
        }
      }
    }
    try {
      if (!priorMerged) {
        await runPullRequestWrite(() =>
          requestHeadSha === null
            ? issueRepository.mergePullRequest(prUrl)
            : issueRepository.mergePullRequest(prUrl, requestHeadSha),
        );
      }
    } catch (error) {
      if (isHeadChangedRejectionError(error)) {
        return badRequest(
          'Cannot merge: the pull request head changed after it was displayed. Reload the pull request and review the new commits before merging.',
        );
      }
      if (
        error instanceof Error &&
        error.message.includes('403') &&
        error.message.toLowerCase().includes('workflow')
      ) {
        return badRequest(
          `Cannot merge: this pull request modifies workflow files and the configured token lacks 'workflow' scope. Please merge this pull request manually.`,
        );
      }
      if (isMergeConflictRejectionError(error)) {
        return routeConflictToAwaitingWorkspace();
      }
      throw error;
    }
    let failure: StatusWriteOutcome;
    try {
      failure = await runWithExpectedStatusAtActionTime(
        expectedStatusAtActionTime,
        () =>
          updateStatusByName(
            issueRepository,
            project,
            taskItemUrl,
            projectItemId,
            AWAITING_WORKSPACE_STATUS_NAME,
            expectedStatusAtActionTime,
          ),
      );
    } catch (error) {
      rethrowPressedRateLimit(error);
      return {
        statusCode: 500,
        body: {
          ok: false,
          merged: true,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
    if (failure.kind === 'failed') {
      return {
        statusCode: failure.response.statusCode,
        body: {
          ...(isRecord(failure.response.body) ? failure.response.body : {}),
          merged: true,
        },
      };
    }
    if (failure.kind === 'skipped') {
      return skippedStatusWriteResponse();
    }
    recordDoneForStatusChange(context, pjcode, projectItemId);
    recordTaskClose(context, pjcode);
    return successAfterElapsedTimeComment(
      issueRepository,
      prUrl,
      elapsedAction,
    );
  }

  if (action === 'request_changes') {
    const commentBody = body.commentBody;
    if (!isNonEmptyString(commentBody)) {
      return badRequest('commentBody is required for request_changes');
    }
    const linked = await findLinkedProjectItem(
      context.resolveIssueRepository(prUrl),
      project,
      prUrl,
      projectItemId,
      false,
    );
    if (linked.kind === 'rejected') {
      return linked.response;
    }
    const taskItemUrl = linked.itemUrl;
    const changedFilePath = isNonEmptyString(body.changedFilePath)
      ? body.changedFilePath
      : null;
    const inlineCommentLocation =
      changedFilePath !== null &&
      isPositiveInteger(body.line) &&
      isReviewCommentSide(body.side)
        ? { line: body.line, side: body.side }
        : null;
    const issueRepository = context.resolveIssueRepository(prUrl);
    const postedText = appendElapsedTimeIfRecordable(
      prUrl,
      commentBody,
      elapsedAction,
    );
    await postTextWithAttachmentUpdates(
      context,
      prUrl,
      postedText,
      changedFilePath === null
        ? [{ kind: 'issue' }]
        : [{ kind: 'reviewSummary' }, { kind: 'review' }],
      async () => {
        const targets = await issueRepository.requestChangesWithInlineComment(
          prUrl,
          changedFilePath,
          postedText,
          inlineCommentLocation,
        );
        return {
          result: targets,
          targets: Array.isArray(targets) ? targets : [],
        };
      },
    );
    const failure = await runWithExpectedStatusAtActionTime(
      expectedStatusAtActionTime,
      () =>
        updateStatusByName(
          context.resolveIssueRepository(prUrl),
          project,
          taskItemUrl,
          projectItemId,
          AWAITING_WORKSPACE_STATUS_NAME,
          expectedStatusAtActionTime,
        ),
    );
    if (failure.kind === 'failed') {
      return failure.response;
    }
    if (failure.kind === 'skipped') {
      return skippedStatusWriteResponse();
    }
    recordDoneForStatusChange(context, pjcode, projectItemId);
    return ok();
  }

  return badRequest(`unknown review action "${action}"`);
};

const propagateBulkOkApprovalInBackground = (
  context: ConsoleOperationContext,
  workIssueUrl: string,
): void => {
  const listProjectBindings = context.listProjectBindings ?? null;
  if (listProjectBindings === null) {
    return;
  }
  const useCase = new BulkOkApprovalPropagationUseCase((message, error) =>
    console.error(
      '[console-operation] bulk ok approval item failed:',
      message,
      error,
    ),
  );
  void (async () => {
    const bindings = await listProjectBindings();
    const outcomes = await useCase.run({
      workIssueUrl,
      workIssueRepository: context.resolveIssueRepository(workIssueUrl),
      projects: bindings.map((binding) => binding.project),
      resolveIssueRepository: context.resolveIssueRepository,
    });
    for (const outcome of outcomes) {
      console.log(
        '[console-operation] bulk ok approval',
        workIssueUrl,
        outcome,
      );
    }
  })().catch((error) =>
    console.error(
      '[console-operation] bulk ok approval propagation failed for:',
      workIssueUrl,
      error,
    ),
  );
};

const handleTriageImpl = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const rateLimitedIssueUrls = new Set<string>();
  const action = body.action;
  const issueUrl = body.issueUrl;
  const projectItemId = body.projectItemId;
  if (!isNonEmptyString(action)) {
    return badRequest('action is required');
  }
  if (!isNonEmptyString(issueUrl)) {
    return badRequest('issueUrl is required');
  }
  if (!isNonEmptyString(projectItemId)) {
    return badRequest('projectItemId is required');
  }
  const elapsedActionResult = readConsoleElapsedTimeAction(body);
  if (elapsedActionResult !== null && isOperationResponse(elapsedActionResult))
    return elapsedActionResult;
  const elapsedAction = elapsedActionResult;
  if (isNonEmptyString(body.commentBody)) {
    await attachmentTextResolveInto(
      context,
      body,
      'commentBody',
      body.commentBody,
    );
  }

  if (action === 'close' || action === 'close_not_planned') {
    const configuredPjcode = resolveConfiguredPjcode(context, body);
    if (typeof configuredPjcode !== 'string') {
      return configuredPjcode;
    }
    const binding = await resolveBinding(context, body);
    if (isOperationResponse(binding)) {
      return binding;
    }
    const { project, pjcode } = binding;
    const linkFailure = await rejectWhenUrlIsNotProjectItemUrl(
      context.resolveIssueRepository(issueUrl),
      project,
      issueUrl,
      projectItemId,
    );
    if (linkFailure !== null) {
      return linkFailure;
    }
    let commentPosted = context.priorAttempt?.body.commentPosted === true;
    if (isNonEmptyString(body.commentBody) && !commentPosted) {
      const postedText = appendElapsedTimeIfRecordable(
        issueUrl,
        body.commentBody,
        elapsedAction,
      );
      await postTextWithAttachmentUpdates(
        context,
        issueUrl,
        postedText,
        [{ kind: 'issue' }],
        async () => {
          const postedComment = await context
            .resolveIssueRepository(issueUrl)
            .createCommentByUrl(issueUrl, postedText);
          return {
            result: postedComment,
            targets:
              typeof postedComment?.id === 'number'
                ? [{ kind: 'issue', id: postedComment.id }]
                : [],
          };
        },
      );
      commentPosted = true;
    }
    try {
      if (isPullRequestUrl(issueUrl)) {
        await context
          .resolveIssueRepository(issueUrl)
          .closePullRequest(issueUrl);
      } else {
        await new IssueCloseOutcomeConfirmUseCase(
          context.resolveIssueRepository(issueUrl),
        ).run(
          issueUrl,
          action === 'close_not_planned' ? 'not_planned' : 'completed',
        );
      }
    } catch (error) {
      rethrowPressedRateLimit(error);
      if (!commentPosted || context.actionOnceClaimed !== true) {
        throw error;
      }
      return {
        statusCode: 502,
        body: {
          ok: false,
          commentPosted: true,
          error: error instanceof Error ? error.message : String(error),
          ...(error instanceof GitHubRateLimitError
            ? { rateLimitResetAt: error.rateLimitResetAt }
            : {}),
        },
      };
    }
    const closedAtMs = Date.now();
    recordDone(context, pjcode, projectItemId);
    recordTaskClose(context, pjcode);
    if (action === 'close' && !isPullRequestUrl(issueUrl)) {
      propagateBulkOkApprovalInBackground(context, issueUrl);
    }
    const elapsedCommentPosted = await postElapsedTimeCommentAfterAction(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      isNonEmptyString(body.commentBody) ? null : elapsedAction,
    );
    return withElapsedCommentRetryData(
      {
        statusCode: 200,
        body: {
          ok: true,
          closedAtMs,
          ...(elapsedCommentPosted === true
            ? { elapsedCommentPosted: true }
            : {}),
          ...(elapsedCommentPosted === 'failed'
            ? { elapsedCommentFailed: true }
            : {}),
        },
      },
      issueUrl,
      isNonEmptyString(body.commentBody) ? null : elapsedAction,
      elapsedCommentPosted,
    );
  }

  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { project, pjcode } = binding;
  const preReadIssue =
    action === 'set_story' ||
    action === 'set_agent' ||
    action === 'set_next_action_date' ||
    action === 'set_next_action_hour' ||
    action === 'set_depended_issue'
      ? await readIssueForWritePreRead(
          context.resolveIssueRepository(issueUrl),
          issueUrl,
          rateLimitedIssueUrls,
        )
      : undefined;
  const skipProjectItemValidation = consumeRateLimitedWritePreRead(
    rateLimitedIssueUrls,
    issueUrl,
  );
  const linkFailure = skipProjectItemValidation
    ? null
    : await rejectWhenUrlIsNotProjectItemUrl(
        context.resolveIssueRepository(issueUrl),
        project,
        issueUrl,
        projectItemId,
      );
  if (!skipProjectItemValidation && linkFailure !== null) {
    return linkFailure;
  }
  if (action === 'set_status') {
    const previousResult = context.priorAttempt?.body;
    const statusName = body.statusName;
    if (!isNonEmptyString(statusName))
      return badRequest('statusName is required for set_status');
    const commentBody = body.commentBody;
    let commentPosted = previousResult?.commentPosted === true;
    let commentFailure: string | null = null;
    const expectedStatusAtTap = readExpectedStatusAtActionTime(body);
    if (
      isNonEmptyString(commentBody) &&
      previousResult?.commentPosted !== true
    ) {
      const gate = await decideStatusWrite(
        context.resolveIssueRepository(issueUrl),
        issueUrl,
        statusName,
        expectedStatusAtTap,
      );
      if (gate.kind === 'failed') {
        const failedBody =
          typeof gate.response.body === 'object' && gate.response.body !== null
            ? gate.response.body
            : {};
        return {
          ...gate.response,
          body: { ...failedBody, commentPosted: false, statusSet: false },
        };
      }
      if (gate.kind === 'skipped') {
        return { statusCode: 200, body: { ok: true, statusSet: false } };
      }
      try {
        const postedText = appendElapsedTimeIfRecordable(
          issueUrl,
          commentBody,
          elapsedAction,
        );
        await postTextWithAttachmentUpdates(
          context,
          issueUrl,
          postedText,
          [{ kind: 'issue' }],
          async () => {
            const postedComment = await context
              .resolveIssueRepository(issueUrl)
              .createCommentByUrl(issueUrl, postedText);
            return {
              result: postedComment,
              targets:
                typeof postedComment?.id === 'number'
                  ? [{ kind: 'issue', id: postedComment.id }]
                  : [],
            };
          },
        );
        commentPosted = true;
      } catch (error) {
        console.error(
          '[handleTriage] upstream comment post failed:',
          { pjcode, url: issueUrl },
          error,
        );
        commentFailure = error instanceof Error ? error.message : String(error);
        if (body.setStatusWhenCommentFails !== true) {
          return {
            statusCode: 200,
            body: {
              ok: false,
              commentPosted: false,
              statusSet: false,
              error: commentFailure,
            },
          };
        }
      }
    }
    let failure: ConsoleOperationResponse | null = null;
    try {
      const statusId = resolveStatusId(project, statusName);
      if (statusId === null) {
        failure = badRequest(
          `status option "${statusName}" not found in project`,
        );
      } else {
        const decision = await decideStatusWrite(
          context.resolveIssueRepository(issueUrl),
          issueUrl,
          statusName,
          expectedStatusAtTap,
        );
        if (decision.kind === 'failed') {
          failure = decision.response;
        } else if (decision.kind === 'skipped') {
          return {
            statusCode: 200,
            body: commentPosted
              ? { ok: true, commentPosted: true, statusSet: false }
              : { ok: true, statusSet: false },
          };
        } else if (decision.kind === 'write') {
          await writeStatusForDecision(
            context.resolveIssueRepository(issueUrl),
            project,
            issueUrl,
            projectItemId,
            statusId,
            statusName,
            expectedStatusAtTap,
            decision,
          );
        }
      }
    } catch (error) {
      if (error instanceof StaleProjectItemError) {
        failure = badRequest(
          `project item "${projectItemId}" no longer exists in GitHub`,
        );
      } else if (commentPosted) {
        return {
          statusCode: 502,
          body: {
            ok: false,
            commentPosted: true,
            statusSet: false,
            error: error instanceof Error ? error.message : String(error),
          },
        };
      } else {
        throw error;
      }
    }
    if (failure !== null) {
      const failureBody =
        typeof failure.body === 'object' && failure.body !== null
          ? failure.body
          : {};
      const resultBody = {
        ...failureBody,
        commentPosted,
        statusSet: false,
      };
      return { ...failure, body: resultBody };
    }
    try {
      recordDoneForStatusChange(context, pjcode, projectItemId);
      const lowerStatus = statusName.toLowerCase();
      if (
        lowerStatus === AWAITING_WORKSPACE_STATUS_NAME ||
        lowerStatus === PREPARATION_STATUS_NAME
      ) {
        const canonicalStatusName =
          project.status.statuses.find(
            (o) => o.name.toLowerCase() === lowerStatus,
          )?.name ?? statusName;
        context.patchItemIntoQueuedTab?.(
          pjcode,
          projectItemId,
          canonicalStatusName,
        );
      }
    } catch (error) {
      if (!commentPosted) throw error;
      return {
        statusCode: 502,
        body: {
          ok: false,
          commentPosted: true,
          statusSet: true,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
    const elapsedCommentPosted = await postElapsedTimeCommentAfterAction(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      isNonEmptyString(commentBody) ? null : elapsedAction,
    );
    const resultBody =
      commentFailure === null
        ? commentPosted
          ? { ok: true, commentPosted: true, statusSet: true }
          : {
              ok: true,
              ...(elapsedCommentPosted === true
                ? { elapsedCommentPosted: true }
                : {}),
              ...(elapsedCommentPosted === 'failed'
                ? { elapsedCommentFailed: true }
                : {}),
            }
        : {
            ok: false,
            commentPosted: false,
            statusSet: true,
            error: commentFailure,
          };
    return withElapsedCommentRetryData(
      {
        statusCode: 200,
        body:
          previousResult === undefined
            ? resultBody
            : { ...resultBody, duplicate: true },
      },
      issueUrl,
      isNonEmptyString(commentBody) ? null : elapsedAction,
      elapsedCommentPosted,
    );
  }

  if (action === 'set_story') {
    const storyOptionId = body.storyOptionId;
    if (!isNonEmptyString(storyOptionId)) {
      return badRequest('storyOptionId is required for set_story');
    }
    if (project.story === null) {
      return badRequest('project does not have a story field');
    }
    const storyField = project.story;
    const issueRepo = context.resolveIssueRepository(issueUrl);
    const ownerSeen = await ownerSeenForProjectField(
      issueRepo,
      issueUrl,
      'story',
      preReadIssue,
    );
    try {
      await runWithOwnerSeen(ownerSeen, () =>
        issueRepo.updateStory(
          { ...project, story: storyField },
          projectItemReference(issueUrl, projectItemId),
          storyOptionId,
        ),
      );
    } catch (error) {
      if (
        !isStaleNodeIdError(error) ||
        context.resolveProjectRepository === null
      ) {
        throw error;
      }
      const projectRepository = context.resolveProjectRepository(project.url);
      const freshProject = await projectRepository.getProject(project.id);
      if (freshProject === null || freshProject.story === null) {
        throw error;
      }
      const freshStoryField = freshProject.story;
      const staleName = project.story.stories.find(
        (s) => s.id === storyOptionId,
      )?.name;
      const freshOptionId =
        staleName === undefined
          ? storyOptionId
          : (freshProject.story.stories.find((s) => s.name === staleName)?.id ??
            storyOptionId);
      await runWithOwnerSeen(ownerSeen, () =>
        issueRepo.updateStory(
          { ...freshProject, story: freshStoryField },
          projectItemReference(issueUrl, projectItemId),
          freshOptionId,
        ),
      );
      context.updateProjectCacheEntry?.(pjcode, freshProject);
    }
    const storySetAtMs = Date.now();
    recordDoneForStoryChange(context, pjcode, projectItemId);
    const elapsedCommentPosted = await postElapsedTimeCommentAfterAction(
      issueRepo,
      issueUrl,
      elapsedAction,
    );
    return withElapsedCommentRetryData(
      {
        statusCode: 200,
        body: {
          ok: true,
          storySetAtMs,
          ...(elapsedCommentPosted === true
            ? { elapsedCommentPosted: true }
            : {}),
          ...(elapsedCommentPosted === 'failed'
            ? { elapsedCommentFailed: true }
            : {}),
        },
      },
      issueUrl,
      elapsedAction,
      elapsedCommentPosted,
    );
  }

  if (action === 'set_agent') {
    const agentOptionId = body.agentOptionId;
    if (!isNonEmptyString(agentOptionId)) {
      return badRequest('agentOptionId is required for set_agent');
    }
    if (project.agent === null) {
      return badRequest('project does not have an agent field');
    }
    const issueRepo = context.resolveIssueRepository(issueUrl);
    const ownerSeen = await ownerSeenForProjectField(
      issueRepo,
      issueUrl,
      'agentOptionId',
      preReadIssue,
    );
    try {
      const updateResult = await runWithOwnerSeen(ownerSeen, () =>
        issueRepo.setIssueAgentField(issueUrl, project, agentOptionId),
      );
      if (isQueuedRateLimitWriteResult(updateResult)) {
        return { statusCode: 200, body: { ok: true, queued: true } };
      }
    } catch (error) {
      if (!(error instanceof StaleProjectItemError)) throw error;
      return badRequest(
        `project item "${projectItemId}" no longer exists in GitHub`,
      );
    }
    recordDone(context, pjcode, projectItemId);
    const elapsedCommentPosted = await postElapsedTimeCommentAfterAction(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      elapsedAction,
    );
    return withElapsedCommentRetryData(
      {
        statusCode: 200,
        body: {
          ok: true,
          ...(elapsedCommentPosted === true
            ? { elapsedCommentPosted: true }
            : {}),
          ...(elapsedCommentPosted === 'failed'
            ? { elapsedCommentFailed: true }
            : {}),
        },
      },
      issueUrl,
      elapsedAction,
      elapsedCommentPosted,
    );
  }

  if (
    action === 'snooze_1hour' ||
    action === 'snooze_3hours' ||
    action === 'snooze_6hours'
  ) {
    if (project.nextActionHour === null) {
      return badRequest('project does not have a nextActionHour field');
    }
    const nextActionHourField = project.nextActionHour;
    const hoursToAdd =
      action === 'snooze_1hour' ? 1 : action === 'snooze_3hours' ? 3 : 6;
    const now = Date.now();
    const rawHour = new Date(now).getUTCHours() + hoursToAdd;
    const crossesMidnight = rawHour >= 24;
    const targetHour = rawHour % 24;
    const issueRepo = context.resolveIssueRepository(issueUrl);
    const ownerSeenHour = await ownerSeenForProjectField(
      issueRepo,
      issueUrl,
      'nextActionHour',
    );
    try {
      await runWithOwnerSeen(ownerSeenHour, () =>
        issueRepo.updateNextActionHour(
          { ...project, nextActionHour: nextActionHourField },
          projectItemReference(issueUrl, projectItemId),
          targetHour,
        ),
      );
      if (crossesMidnight) {
        const tomorrow = new Date(now);
        tomorrow.setUTCHours(0, 0, 0, 0);
        tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
        const ownerSeenDate = await ownerSeenForProjectField(
          issueRepo,
          issueUrl,
          'nextActionDate',
        );
        await runWithOwnerSeen(ownerSeenDate, () =>
          issueRepo.updateNextActionDate(
            issueUrl,
            project,
            tomorrow,
            projectItemId,
          ),
        );
      }
    } catch (error) {
      if (!(error instanceof StaleProjectItemError)) throw error;
      return badRequest(
        `project item "${projectItemId}" no longer exists in GitHub`,
      );
    }
    recordDone(context, pjcode, projectItemId);
    const elapsedCommentPosted = await postElapsedTimeCommentAfterAction(
      issueRepo,
      issueUrl,
      elapsedAction,
    );
    return withElapsedCommentRetryData(
      {
        statusCode: 200,
        body: {
          ok: true,
          ...(elapsedCommentPosted === true
            ? { elapsedCommentPosted: true }
            : {}),
          ...(elapsedCommentPosted === 'failed'
            ? { elapsedCommentFailed: true }
            : {}),
        },
      },
      issueUrl,
      elapsedAction,
      elapsedCommentPosted,
    );
  }

  if (
    action === 'snooze_1day' ||
    action === 'snooze_2days' ||
    action === 'snooze_3days' ||
    action === 'snooze_5days' ||
    action === 'snooze_1week'
  ) {
    const days =
      action === 'snooze_1day'
        ? 1
        : action === 'snooze_2days'
          ? 2
          : action === 'snooze_3days'
            ? 3
            : action === 'snooze_5days'
              ? 5
              : 7;
    const target = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const issueRepo = context.resolveIssueRepository(issueUrl);
    const ownerSeen = await ownerSeenForProjectField(
      issueRepo,
      issueUrl,
      'nextActionDate',
    );
    try {
      await runWithOwnerSeen(ownerSeen, () =>
        issueRepo.updateNextActionDate(
          issueUrl,
          project,
          target,
          projectItemId,
        ),
      );
    } catch (error) {
      if (!(error instanceof StaleProjectItemError)) throw error;
      return badRequest(
        `project item "${projectItemId}" no longer exists in GitHub`,
      );
    }
    recordDone(context, pjcode, projectItemId);
    return successAfterElapsedTimeComment(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      elapsedAction,
    );
  }

  if (action === 'snooze_1month') {
    const now = new Date();
    const targetYear = now.getUTCFullYear();
    const targetMonth = now.getUTCMonth() + 1;
    const sourceDay = now.getUTCDate();
    const lastDayOfTargetMonth = new Date(
      Date.UTC(targetYear, targetMonth + 1, 0),
    ).getUTCDate();
    const targetDay = Math.min(sourceDay, lastDayOfTargetMonth);
    const target = new Date(Date.UTC(targetYear, targetMonth, targetDay));
    const issueRepo = context.resolveIssueRepository(issueUrl);
    const ownerSeen = await ownerSeenForProjectField(
      issueRepo,
      issueUrl,
      'nextActionDate',
    );
    try {
      await runWithOwnerSeen(ownerSeen, () =>
        issueRepo.updateNextActionDate(
          issueUrl,
          project,
          target,
          projectItemId,
        ),
      );
    } catch (error) {
      if (!(error instanceof StaleProjectItemError)) throw error;
      return badRequest(
        `project item "${projectItemId}" no longer exists in GitHub`,
      );
    }
    recordDone(context, pjcode, projectItemId);
    return successAfterElapsedTimeComment(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      elapsedAction,
    );
  }

  if (action === 'set_next_action_date') {
    const nextActionDate = body.nextActionDate;
    if (project.nextActionDate === null) {
      return badRequest('project does not have a nextActionDate field');
    }
    const nextActionDateField = project.nextActionDate;
    if (nextActionDate === '') {
      const issueRepo = context.resolveIssueRepository(issueUrl);
      const ownerSeen = await ownerSeenForProjectField(
        issueRepo,
        issueUrl,
        'nextActionDate',
      );
      try {
        await runWithOwnerSeen(ownerSeen, () =>
          issueRepo.clearProjectField(
            project,
            nextActionDateField.fieldId,
            projectItemReference(issueUrl, projectItemId),
          ),
        );
      } catch (error) {
        if (!(error instanceof StaleProjectItemError)) throw error;
        return badRequest(
          `project item "${projectItemId}" no longer exists in GitHub`,
        );
      }
      recordDone(context, pjcode, projectItemId);
      return successAfterElapsedTimeComment(
        context.resolveIssueRepository(issueUrl),
        issueUrl,
        elapsedAction,
      );
    }
    const target =
      isNonEmptyString(nextActionDate) &&
      /^\d{4}-\d{2}-\d{2}$/.test(nextActionDate)
        ? new Date(`${nextActionDate}T00:00:00.000Z`)
        : null;
    if (
      target === null ||
      Number.isNaN(target.getTime()) ||
      target.toISOString().slice(0, 10) !== nextActionDate
    ) {
      return badRequest(
        'nextActionDate must be a valid YYYY-MM-DD date for set_next_action_date',
      );
    }
    const issueRepo = context.resolveIssueRepository(issueUrl);
    const ownerSeen = await ownerSeenForProjectField(
      issueRepo,
      issueUrl,
      'nextActionDate',
    );
    try {
      await runWithOwnerSeen(ownerSeen, () =>
        issueRepo.updateNextActionDate(
          issueUrl,
          project,
          target,
          projectItemId,
        ),
      );
    } catch (error) {
      if (!(error instanceof StaleProjectItemError)) throw error;
      return badRequest(
        `project item "${projectItemId}" no longer exists in GitHub`,
      );
    }
    recordDone(context, pjcode, projectItemId);
    return successAfterElapsedTimeComment(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      elapsedAction,
    );
  }

  if (action === 'set_next_action_hour') {
    const nextActionHour = body.nextActionHour;
    if (project.nextActionHour === null) {
      return badRequest('project does not have a nextActionHour field');
    }
    const nextActionHourField = project.nextActionHour;
    if (nextActionHour === null) {
      const issueRepo = context.resolveIssueRepository(issueUrl);
      const ownerSeen = await ownerSeenForProjectField(
        issueRepo,
        issueUrl,
        'nextActionHour',
      );
      try {
        await runWithOwnerSeen(ownerSeen, () =>
          issueRepo.clearProjectField(
            project,
            nextActionHourField.fieldId,
            projectItemReference(issueUrl, projectItemId),
          ),
        );
      } catch (error) {
        if (!(error instanceof StaleProjectItemError)) throw error;
        return badRequest(
          `project item "${projectItemId}" no longer exists in GitHub`,
        );
      }
      recordDone(context, pjcode, projectItemId);
      return successAfterElapsedTimeComment(
        context.resolveIssueRepository(issueUrl),
        issueUrl,
        elapsedAction,
      );
    }
    if (
      typeof nextActionHour !== 'number' ||
      !Number.isInteger(nextActionHour) ||
      nextActionHour < 0 ||
      nextActionHour > 23
    ) {
      return badRequest(
        'nextActionHour must be an integer from 0 to 23 for set_next_action_hour',
      );
    }
    const issueRepo = context.resolveIssueRepository(issueUrl);
    const ownerSeen = await ownerSeenForProjectField(
      issueRepo,
      issueUrl,
      'nextActionHour',
    );
    try {
      await runWithOwnerSeen(ownerSeen, () =>
        issueRepo.updateNextActionHour(
          { ...project, nextActionHour: nextActionHourField },
          projectItemReference(issueUrl, projectItemId),
          nextActionHour,
        ),
      );
    } catch (error) {
      if (!(error instanceof StaleProjectItemError)) throw error;
      return badRequest(
        `project item "${projectItemId}" no longer exists in GitHub`,
      );
    }
    recordDone(context, pjcode, projectItemId);
    return successAfterElapsedTimeComment(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      elapsedAction,
    );
  }

  return badRequest(`unknown triage action "${action}"`);
};

const handleCommentImpl = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (
    (isPositiveInteger(body.commentId) ||
      body.commentBodyUpdateFromOutbox === true) &&
    isNonEmptyString(body.issueUrl)
  ) {
    return handleIssueCommentBodyUpdate(context, body);
  }
  const url = body.url;
  const commentBody = body.body;
  if (!isNonEmptyString(url)) {
    return badRequest('url is required');
  }
  if (!isNonEmptyString(commentBody)) {
    return badRequest('body is required');
  }
  const elapsedActionResult = readConsoleElapsedTimeAction(body);
  if (elapsedActionResult !== null && isOperationResponse(elapsedActionResult))
    return elapsedActionResult;
  const elapsedAction = elapsedActionResult;
  const pjcode = isNonEmptyString(body.pjcode) ? body.pjcode : null;
  if (pjcode === null) {
    console.warn('[handleComment] pjcode absent in request body', { url });
  }
  const repositoryReference = extractRepositoryReference(url);
  if (repositoryReference === null) {
    return badRequest('url must be a github issue or pull request url');
  }
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    repositoryReference.owner,
    repositoryReference.repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  await attachmentTextResolveInto(context, body, 'body', commentBody);
  const resolvedCommentBody = body.body;
  if (!isNonEmptyString(resolvedCommentBody)) {
    return badRequest('body is required');
  }
  const postedText = appendElapsedTimeIfRecordable(
    url,
    resolvedCommentBody,
    elapsedAction,
  );
  try {
    const posted = await postTextWithAttachmentUpdates(
      context,
      url,
      postedText,
      [{ kind: 'issue' }],
      async () => {
        const result = await context
          .resolveIssueRepository(url)
          .createCommentByUrl(url, postedText);
        return {
          result,
          targets:
            typeof result?.id === 'number'
              ? [{ kind: 'issue', id: result.id }]
              : [],
        };
      },
    );
    const queued = isQueuedRateLimitWriteResult(posted);
    if (queued) return { statusCode: 200, body: { ok: true, queued: true } };
    const resultBody = {
      ok: true,
      comment: {
        id: posted.id,
        author: posted.author,
        body: posted.body,
        createdAt: new Date(posted.createdAt).toISOString(),
      },
    };
    return { statusCode: 200, body: resultBody };
  } catch (error) {
    rethrowPressedRateLimit(error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (isQueuedRateLimitWriteError(error)) {
      return { statusCode: 200, body: { ok: true, queued: true } };
    }
    console.error(
      '[handleComment] upstream comment post failed:',
      { pjcode, url },
      error,
    );
    if (error instanceof GitHubRateLimitError) {
      return {
        statusCode: 200,
        body: {
          ok: false,
          error: errorMessage,
          rateLimitResetAt: error.rateLimitResetAt,
        },
      };
    }
    return {
      statusCode: 200,
      body: { ok: false, error: errorMessage },
    };
  }
};

const duplicateResponse = (
  response: ConsoleOperationResponse,
): ConsoleOperationResponse => {
  const body =
    typeof response.body === 'object' && response.body !== null
      ? response.body
      : {};
  return { ...response, body: { ...body, duplicate: true } };
};

type ConsoleOperationOnceOptions = { markDuplicate: boolean };

export const runConsoleOperationOnce = async (
  context: ConsoleOperationContext,
  actionId: unknown,
  operation: (
    attemptContext: ConsoleOperationContext,
  ) => Promise<ConsoleOperationResponse> | null,
  options: ConsoleOperationOnceOptions = { markDuplicate: true },
): Promise<ConsoleOperationResponse | null> => {
  if (!isNonEmptyString(actionId) || context.actionOnceClaimed === true) {
    return operation(context);
  }
  const stored = readStoredActionRecordFor(context, actionId);
  const recordActionResult = (
    response: {
      statusCode: number;
      body: unknown;
    },
    retryAttempt?: number,
  ): void => {
    const body = isRecord(response.body) ? response.body : {};
    const persisted = readStoredActionRecordFor(context, actionId);
    const persistedCreationState =
      persisted !== null &&
      (persisted.body.issueCreationPending === true ||
        (persisted.body.issueCreated === true &&
          typeof persisted.body.issueUrl === 'string'))
        ? persisted.body
        : null;
    const recordBody =
      persistedCreationState !== null && body.queued === true
        ? { ...persistedCreationState, ...body }
        : (stored?.body.issueCreationPending === true ||
              persistedCreationState?.issueCreationPending === true) &&
            (response.statusCode >= 400 || body.ok === false)
          ? {
              ...(persistedCreationState ?? stored?.body ?? {}),
              ...body,
              issueCreationPending: true,
            }
          : persistedCreationState !== null &&
              (response.statusCode >= 400 || body.ok === false)
            ? { ...persistedCreationState, ...body }
            : body;
    const done =
      response.statusCode >= 200 &&
      response.statusCode < 300 &&
      recordBody.ok !== false;
    if (
      done ||
      recordBody.commentPosted === true ||
      recordBody.merged === true ||
      recordBody.elapsedCommentFailed === true ||
      response.statusCode >= 400 ||
      recordBody.ok === false
    ) {
      try {
        const record = writeActionRecord(
          context,
          actionId,
          {
            ...response,
            body: {
              ...recordBody,
              ...(recordBody.elapsedCommentFailed === true
                ? elapsedCommentFailureBody(
                    recordBody,
                    retryAttempt ??
                      (typeof recordBody.elapsedCommentRetryAttempt === 'number'
                        ? recordBody.elapsedCommentRetryAttempt
                        : 0),
                  )
                : {}),
            },
          },
          Date.now(),
        );
        if (recordBody.elapsedCommentFailed === true) {
          scheduleElapsedCommentRetry(context, actionId, record, Date.now());
        }
      } catch (error) {
        console.error('[console-operation] action result write failed:', error);
      }
    }
  };
  if (stored?.body.elapsedCommentFailed === true) {
    const retry = readElapsedCommentRetry(stored.body);
    if (retry !== null) {
      const retryResponse = await successAfterElapsedTimeComment(
        context.resolveIssueRepository(retry.itemUrl),
        retry.itemUrl,
        retry.elapsedAction,
      );
      recordActionResult(retryResponse, 1);
      return options.markDuplicate
        ? duplicateResponse(retryResponse)
        : retryResponse;
    }
  }
  if (
    stored !== null &&
    stored.body.elapsedCommentFailed !== true &&
    stored.statusCode >= 200 &&
    stored.statusCode < 300 &&
    stored.body.ok !== false
  ) {
    return {
      statusCode: stored.statusCode,
      body: options.markDuplicate
        ? { ...stored.body, duplicate: true }
        : stored.body,
    };
  }
  const reserved = reservedActionIds.delete(actionId);
  const pending = reserved ? undefined : pendingActionResults.get(actionId);
  if (pending !== undefined) {
    const pendingResponse = await pending;
    return options.markDuplicate
      ? duplicateResponse(pendingResponse)
      : pendingResponse;
  }
  if (pendingActionResults.size >= ACTION_RESULT_LIMIT) {
    const first = pendingActionResults.keys().next().value;
    if (typeof first === 'string') pendingActionResults.delete(first);
  }
  const priorAttempt =
    stored?.body.commentPosted === true ||
    stored?.body.merged === true ||
    stored?.body.issueCreated === true ||
    stored?.body.issueCreationPending === true
      ? stored
      : null;
  const operationResult = operation({
    ...context,
    priorAttempt,
    actionOnceClaimed: true,
  });
  if (operationResult === null) return null;
  const promise = Promise.resolve(operationResult).then((response) => {
    recordActionResult(response);
    return response;
  });
  pendingActionResults.set(actionId, promise);
  try {
    return await promise;
  } catch (error) {
    const response = {
      statusCode: 500,
      body: { ok: false, error: operationErrorMessage(error) },
    };
    recordActionResult(response);
    console.error('[console-operation] background operation failed:', error);
    return response;
  } finally {
    if (pendingActionResults.get(actionId) === promise) {
      pendingActionResults.delete(actionId);
    }
  }
};

export const reserveConsoleOperation = (
  context: ConsoleOperationContext,
  actionId: unknown,
): boolean => {
  if (!isNonEmptyString(actionId)) return false;
  if (pendingActionResults.has(actionId)) return false;
  const stored = readStoredActionRecordFor(context, actionId);
  if (
    stored !== null &&
    stored.body.elapsedCommentFailed !== true &&
    stored.statusCode >= 200 &&
    stored.statusCode < 300 &&
    stored.body.ok !== false
  ) {
    return false;
  }
  if (reservedActionIds.has(actionId)) return false;
  reservedActionIds.add(actionId);
  return true;
};

const requireOperationResponse = (
  response: ConsoleOperationResponse | null,
): ConsoleOperationResponse => {
  if (response === null) throw new Error('operation returned no response');
  return response;
};

export const handleTriage = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  requireOperationResponse(
    await runConsoleOperationOnce(context, body.actionId, (attemptContext) =>
      handleTriageImpl(attemptContext, body),
    ),
  );

export const handleReview = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  requireOperationResponse(
    await runConsoleOperationOnce(context, body.actionId, (attemptContext) =>
      handleReviewImpl(attemptContext, body),
    ),
  );

export const handleComment = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  requireOperationResponse(
    await runConsoleOperationOnce(context, body.actionId, (attemptContext) =>
      handleCommentImpl(attemptContext, body),
    ),
  );

export const handleAttachmentUpload = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const url = body.url;
  const files = body.files;
  if (!isNonEmptyString(url)) {
    return badRequest('url is required');
  }
  if (!isValidIssueOrPullRequestUrl(url)) {
    return badRequest('url must be a github issue or pull request url');
  }
  const repositoryReference = extractRepositoryReference(url);
  if (repositoryReference === null) {
    return badRequest('url must be a github issue or pull request url');
  }
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    repositoryReference.owner,
    repositoryReference.repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  const isLegacyRequest = !('files' in body);
  if (isLegacyRequest) {
    const fileName = body.fileName;
    const contentBase64 = body.contentBase64;
    if (!isNonEmptyString(fileName)) {
      return badRequest('fileName is required');
    }
    if (!isNonEmptyString(contentBase64)) {
      return badRequest('contentBase64 is required');
    }
    const pjcodeResult = resolveConfiguredPjcode(context, body);
    if (typeof pjcodeResult !== 'string') {
      return pjcodeResult;
    }
    if (context.issueAttachmentRepository === null) {
      return badGateway('attachment upload is not configured');
    }
    if (context.attachmentOutbox !== undefined) {
      const stored = await context.attachmentOutbox.storeUpload(
        {
          issueOrPullRequestUrl: url,
          fileName,
          content: Buffer.from(contentBase64, 'base64'),
        },
        context.issueAttachmentRepository.uploadAttachment.bind(
          context.issueAttachmentRepository,
        ),
      );
      if (stored.permanent)
        return {
          statusCode: 200,
          body: { ok: false, results: stored.results },
        };
      return { statusCode: 200, body: { ok: true, markdown: stored.markdown } };
    }
    const uploadResult =
      await context.issueAttachmentRepository.uploadAttachment({
        issueOrPullRequestUrl: url,
        fileName,
        content: Buffer.from(contentBase64, 'base64'),
      });
    const firstResult =
      typeof uploadResult === 'string' ? null : uploadResult[0];
    const markdown =
      typeof uploadResult === 'string'
        ? uploadResult
        : firstResult?.status === 'uploaded'
          ? firstResult.markdown
          : '';
    return {
      statusCode: 200,
      body: { ok: true, markdown },
    };
  }
  if (!Array.isArray(files) || files.length === 0) {
    return badRequest('files is required');
  }
  const decodedFiles: { fileName: string; content: Uint8Array }[] = [];
  for (const file of files) {
    if (
      !isRecord(file) ||
      !isNonEmptyString(file.fileName) ||
      !isNonEmptyString(file.contentBase64)
    ) {
      return badRequest('files must contain fileName and contentBase64');
    }
    decodedFiles.push({
      fileName: file.fileName,
      content: Buffer.from(file.contentBase64, 'base64'),
    });
  }
  const pjcodeResult = resolveConfiguredPjcode(context, body);
  if (typeof pjcodeResult !== 'string') {
    return pjcodeResult;
  }
  if (context.issueAttachmentRepository === null) {
    return badGateway('attachment upload is not configured');
  }
  if (context.attachmentOutbox !== undefined) {
    const results = [];
    for (const file of decodedFiles) {
      const stored = await context.attachmentOutbox.storeUpload(
        {
          issueOrPullRequestUrl: url,
          fileName: file.fileName,
          content: file.content,
        },
        context.issueAttachmentRepository.uploadAttachment.bind(
          context.issueAttachmentRepository,
        ),
      );
      if (stored.permanent && stored.results.length > 0) {
        results.push(...stored.results);
      } else {
        results.push({
          fileName: file.fileName,
          status: 'uploaded' as const,
          markdown: stored.markdown,
        });
      }
    }
    return { statusCode: 200, body: { ok: true, results } };
  }
  const uploadResult = await context.issueAttachmentRepository.uploadAttachment(
    { issueOrPullRequestUrl: url, files: decodedFiles },
  );
  const results =
    typeof uploadResult === 'string'
      ? [
          {
            fileName: decodedFiles[0].fileName,
            status: 'uploaded' as const,
            markdown: uploadResult,
          },
        ]
      : uploadResult;
  return {
    statusCode: 200,
    body: { ok: true, results },
  };
};

const CREATED_ISSUE_LISTING_DELAYS_MS: readonly number[] = [
  1000, 2000, 4000, 8000, 15000,
];

const ADD_ISSUE_TO_PROJECT_VERIFY_DELAYS_MS: readonly number[] = [
  500, 1000, 2000, 4000,
];

const issueNumberOf = (issueUrl: string): number =>
  Number(issueUrl.slice(issueUrl.lastIndexOf('/') + 1));

const oldestIssueOf = <T extends { url: string }>(
  issues: readonly T[],
): T | null =>
  issues.reduce<T | null>(
    (oldest, issue) =>
      oldest === null || issueNumberOf(issue.url) < issueNumberOf(oldest.url)
        ? issue
        : oldest,
    null,
  );

// Answers whether the task creation of an actionId already produced an issue on
// GitHub, so a client whose create answer was lost can settle the entry without
// sending the creation again. An in-flight creation is pending, not absent.
export const handleCreateTaskStatus = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const { actionId, nameWithOwner, title } = body;
  if (!isNonEmptyString(actionId)) {
    return badRequest('actionId is required');
  }
  if (!isNonEmptyString(title)) {
    return badRequest('title is required');
  }
  if (!isNonEmptyString(nameWithOwner)) {
    return badRequest('nameWithOwner is required');
  }
  const repositoryParts = parseNameWithOwner(nameWithOwner);
  if (repositoryParts === null) {
    return badRequest('nameWithOwner must be in owner/repo format');
  }
  const { owner: org, repositoryName: repo } = repositoryParts;
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    org,
    repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  if (pendingActionResults.has(actionId)) {
    return {
      statusCode: 503,
      body: {
        ok: false,
        error: 'The task creation is still in progress on the server.',
      },
    };
  }
  const effectiveTitle =
    title.length > GITHUB_ISSUE_TITLE_MAX_CHARS
      ? title.slice(0, GITHUB_ISSUE_TITLE_MAX_CHARS)
      : title;
  const issueRepository = context.resolveIssueRepository(
    `https://github.com/${nameWithOwner}/issues/0`,
  );
  const marker = createActionMarkerLine(actionId);
  const waitsMs: readonly number[] = [0, ...CREATED_ISSUE_LISTING_DELAYS_MS];
  try {
    const creator = await issueRepository.getAuthenticatedUserLogin();
    const storedRecord = readStoredActionRecordFor(context, actionId);
    const createdNotBeforeMs = createdIssueListingNotBeforeMsOf(
      storedRecord?.recordedAtMs ?? null,
      Date.now(),
      body.enqueuedAgeMs,
    );
    for (const waitMs of waitsMs) {
      if (waitMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
      }
      const matches = await issueRepository.listIssuesCreatedSince({
        owner: org,
        repositoryName: repo,
        creator,
        title: effectiveTitle,
        actionId,
        createdNotBeforeMs,
      });
      const created = oldestIssueOf(
        (matches ?? [])
          .filter((match) => match.body.includes(marker))
          .map((match) => ({ url: match.url })),
      );
      if (created !== null) {
        return { statusCode: 200, body: { ok: true, url: created.url } };
      }
    }
    return {
      statusCode: 200,
      body: { ok: false, error: 'No task was created for this action.' },
    };
  } catch (error) {
    console.error(
      '[handleCreateTaskStatus] task creation lookup failed:',
      error,
    );
    return {
      statusCode: 503,
      body: {
        ok: false,
        error: 'GitHub could not be reached to confirm the task creation.',
      },
    };
  }
};

export const handleActionStatus = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const { actionId } = body;
  if (!isNonEmptyString(actionId)) {
    return {
      statusCode: 400,
      body: { ok: false },
    };
  }
  if (pendingActionResults.has(actionId)) {
    return { statusCode: 200, body: { ok: true, state: 'in_progress' } };
  }
  const stored = readStoredActionRecordFor(context, actionId);
  if (
    stored !== null &&
    stored.body.elapsedCommentFailed !== true &&
    stored.statusCode >= 200 &&
    stored.statusCode < 300 &&
    stored.body.ok !== false
  ) {
    return {
      statusCode: 200,
      body: {
        ok: true,
        state: 'completed',
        statusCode: stored.statusCode,
        result: stored.body,
      },
    };
  }
  if (stored !== null) {
    return {
      statusCode: 200,
      body: {
        ok: true,
        state: 'failed',
        statusCode: stored.statusCode,
        error:
          typeof stored.body.error === 'string'
            ? stored.body.error
            : `HTTP ${stored.statusCode}`,
        result: stored.body,
        ...(typeof stored.body.rateLimitResetAt === 'string'
          ? { rateLimitResetAt: stored.body.rateLimitResetAt }
          : {}),
      },
    };
  }
  return { statusCode: 200, body: { ok: true, state: 'unknown' } };
};

export const handleCreateIssue = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  requireOperationResponse(
    await runConsoleOperationOnce(
      {
        ...context,
        consoleDataOutputDir:
          context.consoleActionStoreDir ?? context.consoleDataOutputDir,
      },
      body.actionId,
      (attemptContext) =>
        handleCreateIssueImpl(attemptContext, body, () =>
          handleCreateIssue(context, body),
        ),
      { markDuplicate: false },
    ),
  );

const creationRequestOf = (
  body: Record<string, unknown>,
): DuplicateSweepCreationRequest | undefined =>
  isNonEmptyString(body.pjcode)
    ? {
        pjcode: body.pjcode,
        body: typeof body.body === 'string' ? body.body : null,
        referenceUrl:
          typeof body.referenceUrl === 'string' ? body.referenceUrl : null,
      }
    : undefined;

const handleCreateIssueImpl = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
  resumeAdoptedCreation: () => Promise<ConsoleOperationResponse>,
): Promise<ConsoleOperationResponse> => {
  const createdIssueListingNotBeforeMs = createdIssueListingNotBeforeMsOf(
    context.priorAttempt?.recordedAtMs ?? null,
    Date.now(),
    body.enqueuedAgeMs,
  );
  const actionStoreDir =
    context.consoleActionStoreDir ?? context.consoleDataOutputDir;
  const title = body.title;
  const storyName =
    body.storyName === undefined || body.storyName === null
      ? ''
      : body.storyName;
  const nameWithOwner = body.nameWithOwner;
  if (!isNonEmptyString(title)) {
    return badRequest('title is required');
  }
  if (typeof storyName !== 'string') {
    return badRequest('storyName is required');
  }
  const hasStoryName = storyName.length > 0;
  if (!isNonEmptyString(nameWithOwner)) {
    return badRequest('nameWithOwner is required');
  }
  const repositoryParts = parseNameWithOwner(nameWithOwner);
  if (repositoryParts === null) {
    return badRequest('nameWithOwner must be in owner/repo format');
  }
  const { owner: org, repositoryName: repo } = repositoryParts;
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    org,
    repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  if (!isNonEmptyString(body.actionId)) {
    return badRequest('actionId is required');
  }

  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { project } = binding;

  if (hasStoryName && project.story === null) {
    return badRequest('project does not have a story field');
  }

  const cachedProjectStory = project.story;
  let preloadedFreshProject: Project | null = null;
  let resolvedStoryOption: FieldOption | null = null;
  if (hasStoryName) {
    const cachedStoryOption = cachedProjectStory?.stories.find(
      (s) => s.name === storyName,
    );
    if (cachedStoryOption !== undefined) {
      resolvedStoryOption = cachedStoryOption;
    } else {
      if (context.resolveProjectRepository !== null) {
        preloadedFreshProject = await context
          .resolveProjectRepository(project.url)
          .getProject(project.id);
      }
      const freshStoryOption = preloadedFreshProject?.story?.stories.find(
        (s) => s.name === storyName,
      );
      if (freshStoryOption === undefined) {
        return badRequest(`story option "${storyName}" not found in project`);
      }
      resolvedStoryOption = freshStoryOption;
    }
  }

  const agentOptionId =
    typeof body.agentOptionId === 'string' &&
    body.agentOptionId.trim().length > 0
      ? body.agentOptionId.trim()
      : null;
  const rawBodyText = typeof body.body === 'string' ? body.body.trim() : null;
  const bodyText =
    rawBodyText !== null && rawBodyText.length > 0 ? rawBodyText : null;
  const rawReferenceUrl =
    typeof body.referenceUrl === 'string' ? body.referenceUrl.trim() : null;
  const referenceUrl =
    rawReferenceUrl !== null && rawReferenceUrl.length > 0
      ? rawReferenceUrl
      : null;
  let issueBody = '';
  if (bodyText !== null && referenceUrl !== null) {
    issueBody = `${bodyText}\n\nRelated: ${referenceUrl}`;
  } else if (bodyText !== null) {
    issueBody = bodyText;
  } else if (referenceUrl !== null) {
    issueBody = `Related: ${referenceUrl}`;
  }

  const titleExceedsLimit = title.length > GITHUB_ISSUE_TITLE_MAX_CHARS;
  const effectiveTitle = titleExceedsLimit
    ? title.slice(0, GITHUB_ISSUE_TITLE_MAX_CHARS)
    : title;
  const effectiveBody = titleExceedsLimit
    ? issueBody.length > 0
      ? `${title}\n\n${issueBody}`
      : title
    : issueBody;
  const issueBodyResolution =
    context.attachmentOutbox === undefined
      ? { ids: [], pending: false, text: effectiveBody }
      : await context.attachmentOutbox.resolveText(effectiveBody);

  const proxyUrl = `https://github.com/${nameWithOwner}/issues/0`;
  const issueRepository = context.resolveIssueRepository(proxyUrl);
  const actionId = isNonEmptyString(body.actionId) ? body.actionId : null;
  const createdBody =
    actionId === null
      ? issueBodyResolution.text
      : issueBodyResolution.text.length > 0
        ? `${issueBodyResolution.text}\n${createActionMarkerLine(actionId)}`
        : createActionMarkerLine(actionId);
  const priorBody = context.priorAttempt?.body;
  const priorIssueUrl =
    priorBody !== undefined && typeof priorBody.issueUrl === 'string'
      ? priorBody.issueUrl
      : null;
  const priorAssignee =
    priorBody !== undefined && typeof priorBody.assignee === 'string'
      ? priorBody.assignee
      : null;
  const pendingIntent =
    priorBody?.issueCreationPending === true &&
    typeof priorBody.effectiveTitle === 'string' &&
    typeof priorBody.createdFrom === 'string' &&
    typeof priorBody.assignee === 'string'
      ? {
          effectiveTitle: priorBody.effectiveTitle,
          createdFrom: priorBody.createdFrom,
          assignee: priorBody.assignee,
          recreated: priorBody.recreated === true,
        }
      : null;
  const listingUnavailableMessage =
    'GitHub could not be reached to confirm the task creation.';
  const unconfirmedCreationMessage =
    'The task creation could not be confirmed; it may already exist on the board.';
  const sleepBeforeListing = (delayMs: number): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  const listingWaitsMs: readonly number[] = [
    0,
    ...(context.createdIssueListingDelaysMs ?? CREATED_ISSUE_LISTING_DELAYS_MS),
  ];
  const listMarkedIssuesOnce = async (
    assignee: string,
  ): Promise<
    | { kind: 'listed'; issues: { url: string; state?: string }[] }
    | { kind: 'unavailable' }
  > => {
    if (actionId === null) return { kind: 'unavailable' };
    try {
      const matches = await issueRepository.listIssuesCreatedSince({
        owner: org,
        repositoryName: repo,
        creator: assignee,
        title: effectiveTitle,
        actionId,
        createdNotBeforeMs: createdIssueListingNotBeforeMs,
      });
      const marker = createActionMarkerLine(actionId);
      return {
        kind: 'listed',
        issues: (matches ?? [])
          .filter((match) => match.body.includes(marker))
          .map((match) => ({ url: match.url, state: match.state })),
      };
    } catch (listingError) {
      rethrowPressedRateLimit(listingError);
      console.error(
        '[handleCreateIssue] issue creation listing failed:',
        listingError,
      );
      return { kind: 'unavailable' };
    }
  };
  const findCreatedIssueWithinWindow = async (
    assignee: string,
  ): Promise<
    | { kind: 'found'; url: string }
    | { kind: 'absent' }
    | { kind: 'unavailable' }
  > => {
    for (const waitMs of listingWaitsMs) {
      if (waitMs > 0) await sleepBeforeListing(waitMs);
      const listing = await listMarkedIssuesOnce(assignee);
      if (listing.kind === 'unavailable') return listing;
      const oldest = oldestIssueOf(listing.issues);
      if (oldest !== null) return { kind: 'found', url: oldest.url };
    }
    return { kind: 'absent' };
  };
  const settleDuplicateCreatedIssues = async (
    assignee: string,
    currentUrl: string,
  ): Promise<string> => {
    const createdUrlByNumber = new Map<number, string>();
    createdUrlByNumber.set(issueNumberOf(currentUrl), currentUrl);
    let listingAvailable = true;
    for (const waitMs of listingWaitsMs) {
      if (waitMs > 0) await sleepBeforeListing(waitMs);
      const listing = await listMarkedIssuesOnce(assignee);
      if (listing.kind === 'unavailable') {
        listingAvailable = false;
        break;
      }
      for (const issue of listing.issues) {
        if (issue.state === 'closed') continue;
        createdUrlByNumber.set(issueNumberOf(issue.url), issue.url);
      }
    }
    if (!listingAvailable) return currentUrl;
    const candidates = [...createdUrlByNumber.values()].map((url) => ({
      url,
    }));
    const keptUrl = oldestIssueOf(candidates)?.url ?? currentUrl;
    for (const duplicate of candidates) {
      if (duplicate.url === keptUrl) continue;
      const closeComment = `Closed as not planned: duplicate of ${keptUrl}. GitHub created this issue for the same task submission as ${keptUrl}; the oldest one is kept.`;
      try {
        await issueRepository.createCommentByUrl(duplicate.url, closeComment);
      } catch (commentError) {
        console.error(
          '[handleCreateIssue] duplicate issue comment failed:',
          commentError,
        );
      }
      try {
        await issueRepository.closeIssueByUrl(duplicate.url, 'not_planned');
      } catch (closeError) {
        console.error(
          '[handleCreateIssue] duplicate issue close failed:',
          closeError,
        );
      }
    }
    return keptUrl;
  };
  const persistCreationIntent = (
    createdFrom: string,
    assignee: string,
    recreated: boolean,
  ): string | null => {
    if (actionId === null) return null;
    const intentRecord: ConsoleActionRecord = {
      recordedAtMs: Date.now(),
      statusCode: 500,
      body: {
        ok: false,
        issueCreationPending: true,
        effectiveTitle,
        createdFrom,
        assignee,
        recreated,
      },
    };
    if (actionStoreDir === null) {
      inMemoryActionRecords.set(actionId, intentRecord);
      return null;
    }
    try {
      if (
        writeConsoleActionRecord(
          actionStoreDir,
          actionId,
          intentRecord,
          Date.now(),
        )
      ) {
        return null;
      }
    } catch (error) {
      console.error('[handleCreateIssue] creation intent write failed:', error);
      return error instanceof Error ? error.message : String(error);
    }
    const message = `creation intent for action ${actionId} could not be written to the console action store`;
    console.error(`[handleCreateIssue] ${message}`);
    return message;
  };
  const releaseCreationIntent = (): void => {
    inMemoryActionRecords.delete(actionId ?? '');
    if (actionId !== null && actionStoreDir !== null) {
      deleteConsoleActionRecord(actionStoreDir, actionId, Date.now());
    }
  };
  const creatorCache: { login: string | null } = { login: null };
  const resolveCreator = async (): Promise<string> => {
    if (creatorCache.login === null) {
      creatorCache.login =
        pendingIntent?.assignee ??
        priorAssignee ??
        (await issueRepository.getAuthenticatedUserLogin());
    }
    return creatorCache.login;
  };
  const attemptCreate = async (
    assignee: string,
  ): Promise<
    | { kind: 'created'; url: string }
    | {
        kind: 'rateLimited';
        error: string;
        rateLimitResetAt: string | null;
      }
    | { kind: 'rejected'; error: string }
    | { kind: 'ambiguous'; error: string }
  > => {
    try {
      const issueNumber = await issueRepository.createNewIssue(
        org,
        repo,
        effectiveTitle,
        createdBody,
        [assignee],
        [],
      );
      if (isQueuedRateLimitWriteResult(issueNumber)) {
        return {
          kind: 'rateLimited',
          error: issueNumber.error ?? 'GitHub API rate limit exceeded',
          rateLimitResetAt: issueNumber.rateLimitResetAt ?? null,
        };
      }
      return {
        kind: 'created',
        url: `https://github.com/${nameWithOwner}/issues/${issueNumber}`,
      };
    } catch (error) {
      if (!isRateLimitWaitAllowed() && isGitHubRateLimitError(error)) {
        releaseCreationIntent();
        throw error;
      }
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.error('[handleCreateIssue] issue creation failed:', error);
      if (
        isHttpStatusError(error) &&
        error.status >= 400 &&
        error.status < 500
      ) {
        return { kind: 'rejected', error: errorMessage };
      }
      return { kind: 'ambiguous', error: errorMessage };
    }
  };
  const recoverUnconfirmedCreation = async (
    assignee: string,
    recreated: boolean,
  ): Promise<
    | string
    | {
        error: string;
        rateLimitResetAt: string | null;
      }
    | { error: string; issueCreated?: boolean; listingUnavailable?: boolean }
  > => {
    const listing = await findCreatedIssueWithinWindow(assignee);
    if (listing.kind === 'found') return listing.url;
    if (listing.kind === 'unavailable') {
      return { error: listingUnavailableMessage, listingUnavailable: true };
    }
    if (recreated) return { error: unconfirmedCreationMessage };
    const refreshedCreatedFrom = new Date().toISOString();
    const recreateIntentError = persistCreationIntent(
      refreshedCreatedFrom,
      assignee,
      true,
    );
    if (recreateIntentError !== null) return { error: recreateIntentError };
    recreatedThisRun = true;
    const retried = await attemptCreate(assignee);
    if (retried.kind === 'created') return retried.url;
    if (retried.kind === 'rateLimited') return retried;
    if (retried.kind === 'rejected') {
      persistCreationIntent(refreshedCreatedFrom, assignee, false);
      return { error: retried.error, issueCreated: false };
    }
    return { error: retried.error };
  };
  let recreatedThisRun = false;
  const issueUrlResult =
    priorIssueUrl ??
    (await (async () => {
      let authenticatedUser: string;
      let createdFrom: string;
      try {
        authenticatedUser = await resolveCreator();
        createdFrom = pendingIntent?.createdFrom ?? new Date().toISOString();
      } catch (error) {
        rethrowPressedRateLimit(error);
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        console.error(
          '[handleCreateIssue] issue creation preparation failed:',
          error,
        );
        return { error: errorMessage, issueCreated: false };
      }
      if (pendingIntent !== null) {
        return recoverUnconfirmedCreation(
          authenticatedUser,
          pendingIntent.recreated,
        );
      }
      if (actionId !== null) {
        const existing = await listMarkedIssuesOnce(authenticatedUser);
        if (existing.kind === 'unavailable') {
          return {
            error: listingUnavailableMessage,
            listingUnavailable: true,
            issueCreated: false,
          };
        }
        const alreadyCreated = oldestIssueOf(existing.issues);
        if (alreadyCreated !== null) return alreadyCreated.url;
      }
      const intentError = persistCreationIntent(
        createdFrom,
        authenticatedUser,
        false,
      );
      if (intentError !== null) return { error: intentError };
      const created = await attemptCreate(authenticatedUser);
      if (created.kind === 'created') return created.url;
      if (created.kind === 'rateLimited') {
        releaseCreationIntent();
        return created;
      }
      if (created.kind === 'rejected') {
        releaseCreationIntent();
        return { error: created.error, issueCreated: false };
      }
      return recoverUnconfirmedCreation(authenticatedUser, false);
    })());
  if (typeof issueUrlResult !== 'string') {
    if ('rateLimitResetAt' in issueUrlResult) {
      return {
        statusCode: 200,
        body: {
          ok: false,
          error: issueUrlResult.error,
          rateLimitResetAt: issueUrlResult.rateLimitResetAt,
        },
      };
    }
    if (
      actionId !== null &&
      issueUrlResult.issueCreated !== false &&
      creatorCache.login !== null
    ) {
      try {
        context.duplicateSweeper?.schedule(
          {
            actionId,
            nameWithOwner,
            creator: creatorCache.login,
            title: effectiveTitle,
            keptIssueUrl: null,
            requestedSettings: {
              projectUrl: project.url,
              storyName,
              agentOptionId,
            },
            creationRequest: creationRequestOf(body),
          },
          resumeAdoptedCreation,
        );
      } catch (error) {
        console.error(
          '[handleCreateIssue] unconfirmed creation sweep registration failed:',
          error,
        );
      }
    }
    return {
      statusCode: 500,
      body: {
        ok: false,
        ...(issueUrlResult.issueCreated === false
          ? { issueCreated: false }
          : {}),
        ...(issueUrlResult.listingUnavailable === true
          ? { listingUnavailable: true }
          : {}),
        error: issueUrlResult.error,
      },
    };
  }
  let issueUrl = issueUrlResult;
  if (
    context.attachmentOutbox !== undefined &&
    issueBodyResolution.ids.length > 0 &&
    (issueBodyResolution.pending || pendingIntent !== null)
  ) {
    try {
      await context.attachmentOutbox.deferWrite(
        '/api/issuebody',
        {
          issueUrl,
          issueBodyUpdateFromOutbox: true,
          body: createdBody,
        },
        issueBodyResolution.ids,
      );
    } catch (error) {
      console.error(
        '[console-operation-api] failed to register a deferred attachment update:',
        { issueUrl, target: { kind: 'issue' } },
        error,
      );
    }
  }

  const completedSteps = new Set(
    priorBody !== undefined && Array.isArray(priorBody.completedSteps)
      ? priorBody.completedSteps.filter(
          (step): step is string => typeof step === 'string',
        )
      : [],
  );
  const duplicateCheckPending =
    recreatedThisRun ||
    pendingIntent?.recreated === true ||
    priorBody?.duplicateCheckPending === true;
  const persistProgress = (): void => {
    if (actionId === null) return;
    const knownCreator = creatorCache.login ?? priorAssignee;
    const record: ConsoleActionRecord = {
      recordedAtMs: Date.now(),
      statusCode: 500,
      body: {
        ok: false,
        issueCreated: true,
        issueUrl,
        completedSteps: [...completedSteps],
        duplicateCheckPending,
        ...(knownCreator === null ? {} : { assignee: knownCreator }),
      },
    };
    if (actionStoreDir === null) {
      inMemoryActionRecords.set(actionId, record);
    } else {
      if (
        !writeConsoleActionRecord(actionStoreDir, actionId, record, Date.now())
      ) {
        inMemoryActionRecords.set(actionId, record);
      }
    }
  };
  persistProgress();

  const runStep = async (
    step: string,
    operation: () => Promise<void>,
  ): Promise<ConsoleOperationResponse | null> => {
    if (completedSteps.has(step)) return null;
    try {
      await operation();
      completedSteps.add(step);
      persistProgress();
      return null;
    } catch (error) {
      rethrowPressedRateLimit(error);
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.error(`[handleCreateIssue] ${step} failed:`, error);
      if (actionId === null) throw error;
      persistProgress();
      return {
        statusCode: 500,
        body: {
          ok: false,
          issueCreated: true,
          issueUrl,
          failedStep: step,
          error: errorMessage,
        },
      };
    }
  };

  if (duplicateCheckPending && actionId !== null) {
    let duplicateCheckCreator: string;
    try {
      duplicateCheckCreator = await resolveCreator();
    } catch (error) {
      rethrowPressedRateLimit(error);
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.error(
        '[handleCreateIssue] duplicate check creator lookup failed:',
        error,
      );
      try {
        context.duplicateSweeper?.schedule({
          actionId,
          nameWithOwner,
          creator: null,
          title: effectiveTitle,
          keptIssueUrl: issueUrl,
          requestedSettings: {
            projectUrl: project.url,
            storyName,
            agentOptionId,
          },
          creationRequest: creationRequestOf(body),
        });
      } catch (scheduleError) {
        console.error(
          '[handleCreateIssue] duplicate sweep registration failed:',
          scheduleError,
        );
      }
      return {
        statusCode: 500,
        body: {
          ok: false,
          issueCreated: true,
          issueUrl,
          failedStep: 'duplicateCheck',
          error: errorMessage,
        },
      };
    }
    if (!completedSteps.has('closeDuplicateIssues')) {
      issueUrl = await settleDuplicateCreatedIssues(
        duplicateCheckCreator,
        issueUrl,
      );
      completedSteps.add('closeDuplicateIssues');
      persistProgress();
    }
    try {
      context.duplicateSweeper?.schedule({
        actionId,
        nameWithOwner,
        creator: duplicateCheckCreator,
        title: effectiveTitle,
        keptIssueUrl: issueUrl,
        requestedSettings: {
          projectUrl: project.url,
          storyName,
          agentOptionId,
        },
        creationRequest: creationRequestOf(body),
      });
    } catch (error) {
      console.error(
        '[handleCreateIssue] duplicate sweep registration failed:',
        error,
      );
    }
  }

  let addedIssue: Issue | null = null;
  let effectiveProject = project;
  let effectiveStory = cachedProjectStory;
  const applyAddedIssueProject = async (): Promise<void> => {
    if (addedIssue === null) return;
    const projectRepository =
      context.resolveProjectRepository !== null
        ? context.resolveProjectRepository(project.url)
        : null;
    const freshProject =
      preloadedFreshProject ??
      (projectRepository !== null
        ? await projectRepository.getProject(project.id)
        : null);
    effectiveProject = freshProject ?? project;
    effectiveStory = freshProject?.story ?? cachedProjectStory;
  };
  const readIssueWithRetries = async (
    url: string,
  ): Promise<{
    issue: Issue | null;
    readFailure: { error: unknown } | null;
  }> => {
    const verifyDelaysMs =
      context.addIssueToProjectVerifyDelaysMs ??
      ADD_ISSUE_TO_PROJECT_VERIFY_DELAYS_MS;
    let readFailure: { error: unknown } | null = null;
    for (const waitMs of [0, ...verifyDelaysMs]) {
      if (waitMs > 0) await sleepBeforeListing(waitMs);
      try {
        const issue = await issueRepository.get(url, project);
        if (issue !== null) return { issue, readFailure: null };
        readFailure = null;
      } catch (error) {
        rethrowPressedRateLimit(error);
        console.error(
          '[handleCreateIssue] reading the issue from the project failed, retrying:',
          error,
        );
        readFailure = { error };
      }
    }
    return { issue: null, readFailure };
  };
  const addProjectAlreadyDone = completedSteps.has('addIssueToProject');
  const addProjectFailure = await runStep('addIssueToProject', async () => {
    let addFailure: { error: unknown } | null = null;
    try {
      await issueRepository.addIssueToProject(project, issueUrl);
    } catch (error) {
      rethrowPressedRateLimit(error);
      console.error(
        '[handleCreateIssue] addIssueToProject rejected; checking the live project state:',
        error,
      );
      addFailure = { error };
    }
    const verification = await readIssueWithRetries(issueUrl);
    if (verification.issue !== null) {
      addedIssue = verification.issue;
    } else if (addFailure !== null) {
      throw addFailure.error;
    } else if (verification.readFailure !== null) {
      throw verification.readFailure.error;
    } else {
      throw new Error(
        `issue ${issueUrl} was not found when re-reading it after adding it to the project`,
      );
    }
  });
  if (addProjectFailure !== null) return addProjectFailure;
  if (addProjectAlreadyDone) {
    try {
      const verification = await readIssueWithRetries(issueUrl);
      if (verification.issue === null) {
        if (verification.readFailure !== null) {
          throw verification.readFailure.error;
        }
        throw new Error(
          `issue ${issueUrl} was not found when re-reading it on resume`,
        );
      }
      addedIssue = verification.issue;
    } catch (error) {
      rethrowPressedRateLimit(error);
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.error('[handleCreateIssue] addIssueToProject failed:', error);
      persistProgress();
      return {
        statusCode: 500,
        body: {
          ok: false,
          issueCreated: true,
          issueUrl,
          failedStep: 'addIssueToProject',
          error: errorMessage,
        },
      };
    }
  }
  const completeStepIfLiveStateMatches = async (
    step: string,
    failure: unknown,
    issue: Issue,
    isAchieved: (liveIssue: Issue) => boolean,
  ): Promise<void> => {
    let liveStateMatches = false;
    try {
      const liveIssue = await issueRepository.get(issue.url, project);
      liveStateMatches = liveIssue !== null && isAchieved(liveIssue);
    } catch (readError) {
      console.error(
        `[handleCreateIssue] ${step} live state re-read failed:`,
        readError,
      );
    }
    if (!liveStateMatches) throw failure;
    console.error(
      `[handleCreateIssue] ${step} failed but the live state already matches; treating the step as completed:`,
      failure,
    );
  };
  const loadProjectFields =
    async (): Promise<ConsoleOperationResponse | null> => {
      const attemptWaitsMs: readonly number[] = [
        0,
        ...(context.addIssueToProjectVerifyDelaysMs ??
          ADD_ISSUE_TO_PROJECT_VERIFY_DELAYS_MS),
      ];
      let lastError: unknown = null;
      for (const waitMs of attemptWaitsMs) {
        if (waitMs > 0) await sleepBeforeListing(waitMs);
        try {
          await applyAddedIssueProject();
          completedSteps.add('loadProjectFields');
          persistProgress();
          return null;
        } catch (error) {
          console.error(
            '[handleCreateIssue] loadProjectFields attempt failed:',
            error,
          );
          lastError = error;
        }
      }
      const errorMessage =
        lastError instanceof Error ? lastError.message : String(lastError);
      persistProgress();
      return {
        statusCode: 500,
        body: {
          ok: false,
          issueCreated: true,
          issueUrl,
          failedStep: 'loadProjectFields',
          error: errorMessage,
        },
      };
    };
  if (addedIssue !== null) {
    const issue = addedIssue;
    const projectFieldsFailure = await loadProjectFields();
    if (projectFieldsFailure !== null) return projectFieldsFailure;
    const story = effectiveStory;
    if (hasStoryName && resolvedStoryOption !== null && story !== null) {
      const storyOption =
        story.stories.find((s) => s.name === storyName) ?? resolvedStoryOption;
      const storyFailure = await runStep('updateStory', async () => {
        try {
          await issueRepository.updateStory(
            { ...effectiveProject, story },
            issue,
            storyOption.id,
          );
        } catch (error) {
          await completeStepIfLiveStateMatches(
            'updateStory',
            error,
            issue,
            (liveIssue) => liveIssue.story === storyName,
          );
        }
      });
      if (storyFailure !== null) return storyFailure;
    }
    if (agentOptionId !== null && effectiveProject.agent !== null) {
      const agentFailure = await runStep('setIssueAgentField', async () => {
        try {
          await issueRepository.setIssueAgentField(
            issueUrl,
            effectiveProject,
            agentOptionId,
          );
        } catch (error) {
          await completeStepIfLiveStateMatches(
            'setIssueAgentField',
            error,
            issue,
            (liveIssue) => liveIssue.agentOptionId === agentOptionId,
          );
        }
      });
      if (agentFailure !== null) return agentFailure;
    }
  }

  return { statusCode: 200, body: { ok: true, issueUrl } };
};

export const handleCreateWorkflowIssue = async (
  issueRepository: IssueRepository,
  body: Record<string, unknown>,
  isRepositoryConfigured:
    ((owner: string, repository: string) => boolean) | null,
): Promise<ConsoleOperationResponse> => {
  const nameWithOwner = body.nameWithOwner;
  const title = body.title;
  if (!isNonEmptyString(nameWithOwner)) {
    return badRequest('nameWithOwner is required');
  }
  if (!isNonEmptyString(title)) {
    return badRequest('title is required');
  }
  const repositoryParts = parseNameWithOwner(nameWithOwner);
  if (repositoryParts === null) {
    return badRequest('nameWithOwner must be in owner/repo format');
  }
  const { owner: org, repositoryName: repo } = repositoryParts;
  if (isRepositoryConfigured === null || !isRepositoryConfigured(org, repo)) {
    return forbidden(
      `repository "${org}/${repo}" is not configured for a console project`,
    );
  }
  const issueBodyValue = body.body;
  const issueBody = isNonEmptyString(issueBodyValue) ? issueBodyValue : '';
  const issueNumber = await issueRepository.createNewIssue(
    org,
    repo,
    title.trim(),
    issueBody,
    [],
    [],
  );
  if (isQueuedRateLimitWriteResult(issueNumber)) {
    return {
      statusCode: 200,
      body: issueNumber,
    };
  }
  const issueUrl = `https://github.com/${nameWithOwner}/issues/${issueNumber}`;
  return { statusCode: 200, body: { ok: true, issueUrl } };
};

export const handleReviewComment = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const url = body.url;
  const path = body.path;
  const line = body.line;
  const side = body.side;
  const commentBody = body.body;
  if (!isNonEmptyString(url)) {
    return badRequest('url is required');
  }
  if (!isNonEmptyString(path)) {
    return badRequest('path is required');
  }
  if (!isPositiveInteger(line)) {
    return badRequest('line must be a positive integer');
  }
  if (!isReviewCommentSide(side)) {
    return badRequest('side must be "LEFT" or "RIGHT"');
  }
  if (!isNonEmptyString(commentBody)) {
    return badRequest('body is required');
  }
  const repositoryReference = extractRepositoryReference(url);
  if (repositoryReference === null) {
    return badRequest('url must be a github issue or pull request url');
  }
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    repositoryReference.owner,
    repositoryReference.repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  await attachmentTextResolveInto(context, body, 'body', commentBody);
  const resolvedCommentBody = body.body;
  if (!isNonEmptyString(resolvedCommentBody)) {
    return badRequest('body is required');
  }
  const postedText = resolvedCommentBody;
  try {
    await postTextWithAttachmentUpdates(
      context,
      url,
      postedText,
      [{ kind: 'review' }],
      async () => {
        const target = await context
          .resolveIssueRepository(url)
          .createPullRequestReviewComment(url, path, line, side, postedText);
        return {
          result: target,
          targets:
            target !== null &&
            target !== undefined &&
            typeof target.id === 'number'
              ? [target]
              : [],
        };
      },
    );
  } catch (error) {
    rethrowPressedRateLimit(error);
    return badGateway(error instanceof Error ? error.message : 'unknown error');
  }
  return ok();
};

const isStoryColor = (value: unknown): value is FieldOption['color'] =>
  FIELD_OPTION_COLORS.some((c) => c === value);

export type ConsoleListsRebuildOptions = {
  itemReadStartedAt?: Record<string, number>;
  refreshIssues: boolean;
  refreshCachedList?: boolean;
};

export type ConsoleListsRebuilder = (
  pjcode: string,
  project: Project,
  options: ConsoleListsRebuildOptions,
) => Promise<void>;

export type ConsoleListsRebuilderDeps = {
  consoleDataOutputDir: string;
  consoleProjectConfigDirectory: string | null;
  resolveProjectRepository: ConsoleProjectRepositoryResolver;
  resolveIssueRepository: ConsoleIssueRepositoryResolver;
  updateProjectCacheEntry:
    ((pjcode: string, updatedProject: Project) => void) | null;
};

class ConsoleProjectRebuildError extends Error {
  constructor(readonly cause: unknown) {
    super(String(cause));
  }
}

const readIssuesForConsoleLists = async (
  issueRepository: IssueRepository,
  projectId: Project['id'],
  options: ConsoleListsRebuildOptions,
): Promise<{ issues: Issue[]; issuesFetchedAt: string | null }> => {
  if (!options.refreshIssues) {
    const cached = await issueRepository.readCachedIssues(projectId);
    if (cached) {
      return { issues: cached.issues, issuesFetchedAt: cached.lastFetchedAt };
    }
  }
  const { issues } = await issueRepository.getAllIssues(projectId, {
    refresh: true,
  });
  return {
    issues,
    issuesFetchedAt: issueRepository.getLastIssuesFetchedAt(projectId),
  };
};

// The settings come from the per-project config file, through the same
// derivation the scheduled handler uses.
export const createConsoleListsRebuilder =
  (deps: ConsoleListsRebuilderDeps): ConsoleListsRebuilder =>
  async (pjcode, project, options) => {
    if (deps.consoleProjectConfigDirectory === null) {
      throw new Error(
        'consoleProjectConfigDirectory is not configured, so the console lists cannot be rebuilt',
      );
    }
    const projectOwner = extractProjectOwner(project.url);
    if (projectOwner === null) {
      throw new Error(
        `cannot determine project owner from project URL ${project.url}`,
      );
    }
    const issueRepository = deps.resolveIssueRepository(
      `https://github.com/${projectOwner}/${projectOwner}/issues/0`,
    );
    let freshProject: Project | null;
    try {
      freshProject = await deps
        .resolveProjectRepository(project.url)
        .getProject(project.id);
    } catch (error) {
      rethrowPressedRateLimit(error);
      throw new ConsoleProjectRebuildError(error);
    }
    if (freshProject === null) {
      throw new Error(`GitHub returned no project for ${project.url}`);
    }
    const { issues, issuesFetchedAt } = await readIssuesForConsoleLists(
      issueRepository,
      project.id,
      options,
    );
    if (issuesFetchedAt === null) {
      throw new Error(
        `No GitHub read time recorded for the project the console lists describe. projectId: ${project.id}`,
      );
    }
    const configFilePath = consoleListsProjectConfigPath(
      deps.consoleProjectConfigDirectory,
      pjcode,
    );
    const settings = readConsoleListsProjectSettings(configFilePath);
    if (settings.manager === null) {
      // writeConsoleLists skips the write without a manager, so the console
      // would keep serving the old lists with no error. Fail here instead.
      throw new Error(
        `manager is not set in ${configFilePath}, so the console lists cannot be written`,
      );
    }
    const written = writeConsoleLists({
      consoleDataOutputDir: deps.consoleDataOutputDir,
      pjcode,
      assigneeLogin: settings.manager,
      project: freshProject,
      issues,
      generatedAt: formatConsoleGeneratedAt(new Date(issuesFetchedAt)),
      refreshCachedList: options.refreshCachedList,
      itemReadStartedAt: options.itemReadStartedAt,
      workflowBlockerStoryName: settings.workflowBlockerStoryName,
      consoleVisibleAssigneeLogins: settings.consoleVisibleAssigneeLogins,
      urlOfStoryView: settings.urlOfStoryView,
      defaultTaskNameWithOwner: settings.defaultTaskNameWithOwner,
    });
    if (!written) {
      if (options.refreshCachedList)
        throw new Error(`Console list rewrite discarded for ${pjcode}`);
      return;
    }
    deps.updateProjectCacheEntry?.(pjcode, freshProject);
  };

export type ConsoleIssueCacheWarmDeps = {
  resolveProject: ConsoleProjectResolver;
  resolveIssueRepository: ConsoleIssueRepositoryResolver;
};

const issueCacheWarmUpsInFlight = new Map<string, Promise<void>>();

export const warmConsoleIssueCaches = async (
  pjcodes: readonly string[],
  deps: ConsoleIssueCacheWarmDeps,
): Promise<void> => {
  const failures: string[] = [];
  for (const pjcode of pjcodes) {
    try {
      const binding = await deps.resolveProject(pjcode);
      if (binding === null) {
        continue;
      }
      const projectOwner = extractProjectOwner(binding.project.url);
      if (projectOwner === null) {
        throw new Error(
          `cannot determine project owner from project URL ${binding.project.url}`,
        );
      }
      const issueRepository = deps.resolveIssueRepository(
        `https://github.com/${projectOwner}/${projectOwner}/issues/0`,
      );
      const warmUpPromise = issueRepository
        .getAllIssues(binding.project.id)
        .then(() => undefined);
      issueCacheWarmUpsInFlight.set(binding.project.id, warmUpPromise);
      try {
        await warmUpPromise;
      } finally {
        if (
          issueCacheWarmUpsInFlight.get(binding.project.id) === warmUpPromise
        ) {
          issueCacheWarmUpsInFlight.delete(binding.project.id);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${pjcode}: ${message}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Failed to warm the issue cache for ${failures.join('; ')}`,
    );
  }
};

let storyWriteQueue: Promise<unknown> = Promise.resolve();
let pendingStoryWrites = 0;

type StoryMove = {
  actionId?: string;
  storyOptionId: string;
  direction: 'up' | 'down';
  targetStoryOptionId?: string;
};

const queueStoryWrite = <T>(task: () => Promise<T>): Promise<T> => {
  pendingStoryWrites += 1;
  const runTask = async (): Promise<T> => {
    try {
      return await task();
    } finally {
      pendingStoryWrites -= 1;
    }
  };
  const run = storyWriteQueue.then(runTask, runTask);
  storyWriteQueue = run.catch(() => undefined);
  return run;
};

const runStoryWriteExclusively = <T>(task: () => Promise<T>): Promise<T> =>
  queueStoryWrite(task);

const isIssueCacheReadyForStoryWrite = (
  issueRepository: IssueRepository,
  project: Project,
): boolean =>
  !issueCacheWarmUpsInFlight.has(project.id) &&
  issueRepository.getLastIssuesFetchedAt(project.id) !== null;

// Called after a story write has reached GitHub. The GitHub write cannot be
// undone here, so a failed rebuild is returned as an error that says so.
const finishStoryWrite = async (
  context: ConsoleOperationContext,
  pjcode: string,
  project: Project,
  stories: FieldOption[] = project.story?.stories ?? [],
  response: ConsoleOperationResponse = ok(),
  options: ConsoleListsRebuildOptions = { refreshIssues: false },
): Promise<ConsoleOperationResponse> => {
  context.invalidateProject?.(pjcode);
  const projectOwner =
    typeof project.url === 'string' ? extractProjectOwner(project.url) : null;
  const issueRepository =
    projectOwner === null
      ? null
      : context.resolveIssueRepository(
          `https://github.com/${projectOwner}/${projectOwner}/issues/0`,
        );
  const ready =
    issueRepository === null ||
    isIssueCacheReadyForStoryWrite(issueRepository, project);
  if (!ready) {
    const warmUpPromise = issueCacheWarmUpsInFlight.get(project.id);
    const backgroundTask = (warmUpPromise ?? Promise.resolve())
      .then(() =>
        runStoryWriteExclusively(
          () =>
            context.rebuildConsoleLists?.(pjcode, project, options) ??
            Promise.resolve(),
        ),
      )
      .catch((error: unknown) => {
        console.error(
          'Failed to rebuild the console lists after a story write for pjcode:',
          pjcode,
          error,
        );
      });
    return { statusCode: 200, body: { ok: true, stories }, backgroundTask };
  }
  try {
    await context.rebuildConsoleLists?.(pjcode, project, options);
  } catch (error) {
    rethrowPressedRateLimit(error);
    if (error instanceof ConsoleProjectRebuildError) {
      const backgroundTask = Promise.resolve().then(() => {
        console.error(
          'Failed to rebuild the console lists after a story write for pjcode:',
          pjcode,
          error.cause,
        );
      });
      return { statusCode: 200, body: { ok: true, stories }, backgroundTask };
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `Failed to rebuild the console lists after a story write for ${pjcode}: ${message}`,
    );
    return badGateway(
      `The story change was written to GitHub, but rebuilding the console lists failed, so the screen may show the previous state. ${message}`,
    );
  }
  return { statusCode: response.statusCode, body: { ok: true, stories } };
};

const handleStoryColorUnlocked = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const storyOptionId = body.storyOptionId;
  const newColor = body.newColor;
  const nameWithOwner = body.nameWithOwner;

  if (!isNonEmptyString(storyOptionId)) {
    return badRequest('storyOptionId is required');
  }
  if (!isStoryColor(newColor)) {
    return badRequest(
      'newColor must be one of GRAY, BLUE, GREEN, YELLOW, ORANGE, RED, PINK, PURPLE',
    );
  }
  if (!isNonEmptyString(nameWithOwner)) {
    return badRequest('nameWithOwner is required');
  }
  if (parseNameWithOwner(nameWithOwner) === null) {
    return badRequest('nameWithOwner must be in owner/repo format');
  }

  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { project, pjcode } = binding;

  if (project.story === null) {
    return badRequest('project does not have a story field');
  }
  const story = project.story;
  const notFoundMessage = `story option "${storyOptionId}" not found in project`;

  if (context.resolveProjectRepository === null) {
    const cachedStoryOption = story.stories.find((s) => s.id === storyOptionId);
    if (cachedStoryOption === undefined) {
      return badRequest(notFoundMessage);
    }
    return badGateway('project repository is not configured');
  }

  const projectRepository = context.resolveProjectRepository(project.url);
  const resolved = await resolveFreshStoryOption(
    projectRepository,
    project,
    storyOptionId,
    notFoundMessage,
  );
  if (isOperationResponse(resolved)) {
    return resolved;
  }
  const { freshStories, projectWithFreshStoryFieldId } = resolved;

  const proxyUrl = `https://github.com/${nameWithOwner}/issues/0`;
  const issueRepositoryForColor = context.resolveIssueRepositoryForProjectUrl
    ? context.resolveIssueRepositoryForProjectUrl(project.url)
    : context.resolveIssueRepository(proxyUrl);
  await issueRepositoryForColor.updateStoryOptionColor(
    projectWithFreshStoryFieldId,
    storyOptionId,
    newColor,
  );

  const updatedStories = freshStories.map((s) =>
    s.id === storyOptionId ? { ...s, color: newColor } : s,
  );
  if (context.updateProjectCacheEntry !== null) {
    context.updateProjectCacheEntry(pjcode, {
      ...projectWithFreshStoryFieldId,
      story: { ...projectWithFreshStoryFieldId.story, stories: updatedStories },
    });
  }

  return finishStoryWrite(context, pjcode, project, updatedStories);
};

export const handleStoryColor = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  enqueueStoryChange(context, body, 'color');

export const handleIntmux = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const action = body.action;
  const issueUrl = body.issueUrl;
  const projectItemId = body.projectItemId;
  if (!isNonEmptyString(action)) {
    return badRequest('action is required');
  }
  if (action !== 'set_intmux') {
    return badRequest(`unknown intmux action "${action}"`);
  }
  if (!isNonEmptyString(issueUrl)) {
    return badRequest('issueUrl is required');
  }
  if (!isNonEmptyString(projectItemId)) {
    return badRequest('projectItemId is required');
  }
  const elapsedActionResult = readConsoleElapsedTimeAction(body);
  if (elapsedActionResult !== null && isOperationResponse(elapsedActionResult))
    return elapsedActionResult;
  const elapsedAction = elapsedActionResult;
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { project, pjcode } = binding;
  const linkFailure = await rejectWhenUrlIsNotProjectItemUrl(
    context.resolveIssueRepository(issueUrl),
    project,
    issueUrl,
    projectItemId,
  );
  if (linkFailure !== null) {
    return linkFailure;
  }
  const expectedStatusAtActionTime = readExpectedStatusAtActionTime(body);
  const failure = await runWithExpectedStatusAtActionTime(
    expectedStatusAtActionTime,
    () =>
      updateStatusByName(
        context.resolveIssueRepository(issueUrl),
        project,
        issueUrl,
        projectItemId,
        IN_TMUX_BY_HUMAN_STATUS_NAME,
        expectedStatusAtActionTime,
      ),
  );
  if (failure.kind === 'failed') {
    return failure.response;
  }
  if (failure.kind === 'skipped') {
    return skippedStatusWriteResponse();
  }
  recordDoneForStatusChange(context, pjcode, projectItemId);
  return successAfterElapsedTimeComment(
    context.resolveIssueRepository(issueUrl),
    issueUrl,
    elapsedAction,
  );
};

const readStoryMove = (
  body: Record<string, unknown>,
): StoryMove | ConsoleOperationResponse => {
  const storyOptionId = body.storyOptionId;
  const direction = body.direction;
  const targetStoryOptionId = body.targetStoryOptionId;
  if (!isNonEmptyString(storyOptionId)) {
    return badRequest('storyOptionId is required');
  }
  if (direction !== 'up' && direction !== 'down') {
    return badRequest('direction must be "up" or "down"');
  }
  if (
    targetStoryOptionId !== undefined &&
    !isNonEmptyString(targetStoryOptionId)
  ) {
    return badRequest('targetStoryOptionId must be a non-empty string');
  }
  return {
    ...(isNonEmptyString(body.actionId) ? { actionId: body.actionId } : {}),
    storyOptionId,
    direction,
    ...(targetStoryOptionId === undefined ? {} : { targetStoryOptionId }),
  };
};

const applyStoryMove = (
  stories: FieldOption[],
  move: StoryMove,
): { stories: FieldOption[]; error?: string } => {
  const reordered = moveFieldOption(
    stories,
    move.storyOptionId,
    move.direction,
    move.targetStoryOptionId,
  );
  if (reordered === null) {
    return {
      stories,
      error: stories.some((story) => story.id === move.storyOptionId)
        ? move.targetStoryOptionId !== undefined &&
          !stories.some((story) => story.id === move.targetStoryOptionId)
          ? 'target story option not found'
          : 'cannot move in that direction'
        : 'story option not found',
    };
  }
  return { stories: reordered };
};

type StoryChangeKind =
  'move' | 'add' | 'rename' | 'color' | 'description' | 'delete' | 'sort';

type StoryChangeEntry = {
  kind: StoryChangeKind;
  body: Record<string, unknown>;
  resolve: (response: ConsoleOperationResponse) => void;
  reject: (error: unknown) => void;
};

type StoryChangeGroup = {
  context: ConsoleOperationContext;
  pjcode: string;
  entries: StoryChangeEntry[];
};

const openStoryChangeGroups = new Map<string, StoryChangeGroup>();
let drainingStoryChangeGroups = false;

const storyChangePjcode = (body: Record<string, unknown>): string | null =>
  isNonEmptyString(body.pjcode) ? body.pjcode : null;

const toProvisionalFieldOptions = (
  stories: readonly (Omit<FieldOption, 'id'> & { id: string | null })[],
): FieldOption[] =>
  stories.map((story) => {
    const fieldOption: FieldOption = { ...story, id: story.id ?? '' };
    if (story.id === null) Reflect.set(fieldOption, 'id', null);
    return fieldOption;
  });

const applyStoryChange = async (
  entry: StoryChangeEntry,
  stories: FieldOption[],
): Promise<{
  stories: FieldOption[];
  error?: string;
  deleted?: FieldOption;
}> => {
  const { body } = entry;
  if (entry.kind === 'move') {
    const move = readStoryMove(body);
    if (isOperationResponse(move))
      return {
        stories,
        error:
          isRecord(move.body) && typeof move.body.error === 'string'
            ? move.body.error
            : 'invalid story move',
      };
    return applyStoryMove(stories, move);
  }
  if (entry.kind === 'add') {
    if (!isNonEmptyString(body.storyName))
      return { stories, error: 'storyName is required' };
    const color = body.color === undefined ? 'RED' : body.color;
    if (!isStoryColor(color))
      return { stories, error: 'color must be one of the story colors' };
    const next = [
      ...stories.slice(0, Math.min(1, stories.length)),
      { id: null, name: body.storyName, color, description: '' },
      ...stories.slice(Math.min(1, stories.length)),
    ];
    const provisionalStories = toProvisionalFieldOptions(next);
    return { stories: provisionalStories };
  }
  if (entry.kind === 'sort')
    return { stories: sortFieldOptionsByColor(stories) };
  const storyOptionId = body.storyOptionId;
  if (!isNonEmptyString(storyOptionId))
    return { stories, error: 'storyOptionId is required' };
  const index = stories.findIndex((story) => story.id === storyOptionId);
  if (index < 0)
    return {
      stories,
      error: `story option "${storyOptionId}" not found in project`,
    };
  if (entry.kind === 'rename') {
    if (!isNonEmptyString(body.newName))
      return { stories, error: 'newName is required' };
    const newName = body.newName;
    return {
      stories: stories.map((story) =>
        story.id === storyOptionId ? { ...story, name: newName } : story,
      ),
    };
  }
  if (entry.kind === 'color') {
    if (!isStoryColor(body.newColor))
      return {
        stories,
        error:
          'newColor must be one of GRAY, BLUE, GREEN, YELLOW, ORANGE, RED, PINK, PURPLE',
      };
    const newColor = body.newColor;
    return {
      stories: stories.map((story) =>
        story.id === storyOptionId ? { ...story, color: newColor } : story,
      ),
    };
  }
  if (entry.kind === 'description') {
    if (typeof body.description !== 'string')
      return { stories, error: 'description is required' };
    const description = body.description;
    return {
      stories: stories.map((story) =>
        story.id === storyOptionId ? { ...story, description } : story,
      ),
    };
  }
  if (entry.kind === 'delete') {
    if (stories[index].id === 'workflow-story')
      return { stories, error: 'cannot delete the workflow management story' };
    return {
      stories: stories.filter((story) => story.id !== storyOptionId),
      deleted: stories[index],
    };
  }
  return { stories };
};

const runStoryChangeGroup = async (group: StoryChangeGroup): Promise<void> => {
  const runningEntries = group.entries;
  const resolveAll = (response: ConsoleOperationResponse): void => {
    for (const entry of runningEntries) {
      entry.resolve(response);
    }
  };
  try {
    const bindings =
      group.pjcode === '' && group.context.listProjectBindings != null
        ? await group.context.listProjectBindings()
        : [];
    const pjcode = group.pjcode || bindings[0]?.pjcode || '';
    const binding =
      pjcode === '' ? null : await group.context.resolveProject(pjcode);
    if (binding === null)
      return resolveAll(
        badRequest(`no project configured for pjcode "${pjcode}"`),
      );
    if (binding.project.story === null)
      return resolveAll(badRequest('project does not have a story field'));
    if (group.context.resolveProjectRepository === null)
      return resolveAll(badGateway('project repository is not configured'));
    const repository = group.context.resolveProjectRepository(
      binding.project.url,
    );
    const fresh = requireFreshProjectWithStory(
      await repository.getProject(binding.project.id),
    );
    if (isOperationResponse(fresh)) return resolveAll(fresh);
    let stories = fresh.story.stories;
    const results = new Map<
      StoryChangeEntry,
      { ok: boolean; error?: string; deleted?: FieldOption }
    >();
    for (const [entryIndex, entry] of runningEntries.entries()) {
      const result =
        entry.kind === 'add' &&
        runningEntries.length === 1 &&
        isNonEmptyString(entry.body.storyName) &&
        (entry.body.color === undefined || isStoryColor(entry.body.color))
          ? {
              stories: toProvisionalFieldOptions(
                buildStoryListWithNew(
                  stories,
                  entry.body.storyName,
                  entry.body.color ?? 'RED',
                ),
              ),
            }
          : await applyStoryChange(entry, stories);
      if (result.error === undefined) {
        stories = result.stories;
        if (entry.kind === 'add') {
          const provisionalStory = stories.find((story) => story.id === null);
          const provisionalIndex = stories.findIndex(
            (story) => story.id === null,
          );
          const laterNeedsProvisionalId = runningEntries
            .slice(entryIndex + 1)
            .some(
              (laterEntry) =>
                laterEntry.body.storyOptionId ===
                `new-option-${provisionalIndex}`,
            );
          if (provisionalStory !== undefined && laterNeedsProvisionalId) {
            stories = stories.map((story, index) =>
              index === provisionalIndex
                ? { ...story, id: `new-option-${provisionalIndex}` }
                : story,
            );
          }
        }
      }
      results.set(
        entry,
        result.error === undefined
          ? { ok: true, deleted: result.deleted }
          : { ok: false, error: result.error },
      );
    }
    const changed =
      stories.length !== fresh.story.stories.length ||
      stories.some(
        (story, index) =>
          story.id !== fresh.story.stories[index]?.id ||
          JSON.stringify(story) !== JSON.stringify(fresh.story.stories[index]),
      );
    let response: ConsoleOperationResponse | null = null;
    let writeFailure: Error | null = null;
    let deleteStoryObjectMap: StoryObjectMap | null = null;
    const deleteFollowUps = new Map<
      StoryChangeEntry,
      { body: Record<string, unknown>; cleanup: Promise<void> }
    >();
    const deletedEntry = [...results.entries()].find(
      ([entry, result]) =>
        entry.kind === 'delete' && result.ok && result.deleted?.id !== null,
    );
    if (deletedEntry !== undefined) {
      const owner = extractProjectOwner(binding.project.url);
      if (owner !== null) {
        const issueRepository = group.context.resolveIssueRepository(
          `https://github.com/${owner}/${owner}/issues/0`,
        );
        deleteStoryObjectMap =
          (await issueRepository.getStoryObjectMap(binding.project)) ??
          new Map();
      }
    }
    if (changed) {
      const saved = await repository.updateStoryList(fresh, stories);
      stories =
        saved === undefined ||
        (saved.length === 0 &&
          runningEntries.every((entry) => entry.kind === 'move'))
          ? stories
          : saved;
      response = await finishStoryWrite(
        group.context,
        pjcode,
        binding.project,
        stories,
      );
      if (
        response.statusCode >= 400 ||
        (isRecord(response.body) && response.body.ok === false)
      ) {
        if (
          runningEntries.length > 1 &&
          runningEntries.some((entry) => entry.kind === 'move')
        ) {
          const message =
            isRecord(response.body) && typeof response.body.error === 'string'
              ? response.body.error
              : 'story list rebuild failed';
          writeFailure = new Error(message);
        } else {
          response = {
            statusCode: 200,
            body: { ok: true, stories },
            backgroundTask: response.backgroundTask,
          };
        }
      }
    }
    if (writeFailure !== null) {
      for (const entry of runningEntries) {
        entry.reject(writeFailure);
      }
      return;
    }
    for (const entry of runningEntries) {
      const result = results.get(entry);
      if (result?.ok !== true) {
        entry.resolve(badRequest(result?.error ?? 'story change failed'));
        continue;
      }
      if (
        entry.kind === 'delete' &&
        result.deleted !== undefined &&
        result.deleted.id !== null
      ) {
        const owner = extractProjectOwner(binding.project.url);
        if (owner !== null) {
          const issueRepository = group.context.resolveIssueRepository(
            `https://github.com/${owner}/${owner}/issues/0`,
          );
          const deletedStory = result.deleted;
          const project = binding.project;
          const storyFieldId = fresh.story.fieldId;
          const cleanup = (async () => {
            const issueMap =
              deleteStoryObjectMap ??
              (await issueRepository.getStoryObjectMap(project)) ??
              new Map();
            await handleDeletedStoryItemsInBackground(
              group.context,
              pjcode,
              deletedStory,
              project,
              storyFieldId,
              issueRepository,
              issueMap,
            );
          })();
          cleanup.catch((error) =>
            console.error('Background story cleanup failed:', error),
          );
          const deletedStoryObject = deleteStoryObjectMap?.get(deletedStory.id);
          deleteFollowUps.set(entry, {
            cleanup,
            body: {
              __deleteStoryFollowUp: {
                fieldId: storyFieldId,
                storyIssue:
                  deletedStoryObject?.storyIssue === null ||
                  deletedStoryObject?.storyIssue === undefined
                    ? null
                    : {
                        url: deletedStoryObject.storyIssue.url,
                        state: deletedStoryObject.storyIssue.state,
                      },
                tasks: (deletedStoryObject?.issues ?? [])
                  .filter((task) => !task.isClosed && !task.isPr)
                  .map((task) => ({ url: task.url, story: task.story })),
              },
            },
          });
        }
      }
      const entryResponse =
        entry.kind === 'add'
          ? {
              statusCode: 200,
              body: {
                ok: true,
                stories,
                storyOptionId: stories.find(
                  (story) => story.name === entry.body.storyName,
                )?.id,
              },
            }
          : (response ??
            (entry.kind === 'sort'
              ? ok()
              : { statusCode: 200, body: { ok: true, stories } }));
      const followUp = deleteFollowUps.get(entry);
      entry.resolve(
        followUp === undefined
          ? entryResponse
          : {
              ...entryResponse,
              replayBody: followUp.body,
              backgroundTask: Promise.all([
                entryResponse.backgroundTask,
                followUp.cleanup,
              ]).then(() => undefined),
            },
      );
    }
  } catch (error) {
    for (const entry of runningEntries) {
      entry.reject(error);
    }
  }
};

const drainStoryChangeGroups = async (): Promise<void> => {
  while (openStoryChangeGroups.size > 0) {
    const iterator = openStoryChangeGroups.entries().next();
    if (iterator.done) break;
    const [pjcode, group] = iterator.value;
    openStoryChangeGroups.delete(pjcode);
    const split = group.entries.findIndex(
      (entry, index) =>
        index > 0 &&
        entry.kind === 'move' &&
        group.entries[index - 1].kind === 'sort',
    );
    if (split > 0) {
      await runStoryChangeGroup({
        ...group,
        entries: group.entries.slice(0, split),
      });
      await runStoryChangeGroup({
        ...group,
        entries: group.entries.slice(split),
      });
    } else {
      await runStoryChangeGroup(group);
    }
  }
  drainingStoryChangeGroups = false;
  openStoryChangeGroups.clear();
};

const startStoryChangeDrain = (): void => {
  if (drainingStoryChangeGroups) return;
  drainingStoryChangeGroups = true;
  void queueStoryWrite(drainStoryChangeGroups);
};

const enqueueStoryChange = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
  kind: StoryChangeKind,
): Promise<ConsoleOperationResponse> => {
  if (body.__deleteStoryFollowUp !== undefined) {
    return runStoryWriteExclusively(() =>
      replayDeletedStoryItemsInBackground(context, body),
    );
  }
  if (
    kind !== 'move' &&
    !(kind === 'delete' && body.acceptsInProgress === true) &&
    pendingStoryWrites === 0 &&
    !drainingStoryChangeGroups &&
    openStoryChangeGroups.size === 0
  ) {
    return runStoryWriteExclusively(() => {
      switch (kind) {
        case 'color':
          return handleStoryColorUnlocked(context, body);
        case 'sort':
          return handleSortStoriesByColorUnlocked(context, body);
        case 'add':
          return handleStoryAddUnlocked(context, body);
        case 'delete':
          return handleDeleteStoryUnlocked(context, body);
        case 'rename':
          return handleStoryRenameUnlocked(context, body);
        case 'description':
          return handleStoryUpdateDescriptionUnlocked(context, body);
      }
    });
  }
  const pjcode = storyChangePjcode(body) ?? '';
  let resolve!: (response: ConsoleOperationResponse) => void;
  let reject!: (error: unknown) => void;
  const result = new Promise<ConsoleOperationResponse>(
    (resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    },
  );
  const entry = { kind, body, resolve, reject };
  const group = openStoryChangeGroups.get(pjcode);
  if (group === undefined) {
    openStoryChangeGroups.set(pjcode, { context, pjcode, entries: [entry] });
  } else {
    group.entries.push(entry);
  }
  startStoryChangeDrain();
  return result;
};

export const handleReorderStory = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (!isNonEmptyString(body.pjcode)) {
    return Promise.resolve(badRequest('pjcode is required'));
  }
  const move = readStoryMove(body);
  if (isOperationResponse(move)) {
    return Promise.resolve(move);
  }
  return enqueueStoryChange(context, body, 'move');
};

const handleSortStoriesByColorUnlocked = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const pjcode = body.pjcode;
  if (!isNonEmptyString(pjcode)) {
    return badRequest('pjcode is required');
  }
  if (context.resolveProjectRepository === null) {
    return badGateway('project repository is not configured');
  }
  const binding = await context.resolveProject(pjcode);
  if (binding === null) {
    return badRequest(`no project configured for pjcode "${pjcode}"`);
  }
  const { project } = binding;
  if (project.story === null) {
    return badRequest('project does not have a story field');
  }
  const projectRepository = context.resolveProjectRepository(project.url);
  const freshProject = requireFreshProjectWithStory(
    await projectRepository.getProject(project.id),
  );
  if (isOperationResponse(freshProject)) {
    return freshProject;
  }
  const freshStories = freshProject.story.stories;
  const sortedStories = sortFieldOptionsByColor(freshStories);
  if (sortedStories.every((story, index) => story === freshStories[index])) {
    return ok();
  }
  await projectRepository.updateStoryList(freshProject, sortedStories);
  return finishStoryWrite(context, pjcode, project, sortedStories);
};

export const handleSortStoriesByColor = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (!isNonEmptyString(body.pjcode)) {
    return Promise.resolve(badRequest('pjcode is required'));
  }
  if (context.resolveProjectRepository === null) {
    return Promise.resolve(badGateway('project repository is not configured'));
  }
  return enqueueStoryChange(context, body, 'sort');
};

const handleStoryAddUnlocked = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (context.resolveProjectRepository === null) {
    return badGateway('project repository is not configured');
  }
  const storyName = body.storyName;
  if (!isNonEmptyString(storyName)) {
    return badRequest('storyName is required');
  }
  const color = body.color === undefined ? 'RED' : body.color;
  if (!isStoryColor(color)) {
    return badRequest('color must be one of the story colors');
  }
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { pjcode, project } = binding;
  if (project.story === null) {
    return badRequest('project does not have a story field');
  }
  const projectRepository = context.resolveProjectRepository(project.url);
  const freshProject = requireFreshProjectWithStory(
    await projectRepository.getProject(project.id),
  );
  if (isOperationResponse(freshProject)) {
    return freshProject;
  }
  const newStoryList = buildStoryListWithNew(
    freshProject.story.stories,
    storyName,
    color,
  );
  const savedStories = await projectRepository.updateStoryList(
    freshProject,
    newStoryList,
  );
  return finishStoryWrite(context, pjcode, project, savedStories, {
    statusCode: 200,
    body: { ok: true, stories: savedStories },
  });
};

export const handleStoryAdd = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  enqueueStoryChange(context, body, 'add');

const GITHUB_ISSUE_OR_PULL_REQUEST_URL_PATTERN =
  /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/\d+$/;

const splitDependedIssueUrlEntries = (value: string): string[] =>
  value.split(',').map((entry) => entry.trim());

const loadStoredDependedIssueUrls = async (
  context: ConsoleOperationContext,
  issueUrl: string,
): Promise<string[]> => {
  const issue = await context
    .resolveIssueRepository(issueUrl)
    .getIssueByUrl(issueUrl);
  return issue?.dependedIssueUrls ?? [];
};

const isNewDependedIssueUrlEntryRejected = async (
  context: ConsoleOperationContext,
  issueUrl: string,
  entries: string[],
): Promise<boolean> => {
  const invalidEntries = entries.filter(
    (entry) => !GITHUB_ISSUE_OR_PULL_REQUEST_URL_PATTERN.test(entry),
  );
  if (invalidEntries.length === 0) {
    return false;
  }
  const storedEntries = (
    await loadStoredDependedIssueUrls(context, issueUrl)
  ).map((entry) => entry.trim());
  return invalidEntries.some((entry) => !storedEntries.includes(entry));
};

export const handleSetDependedIssueUrl = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const issueUrl = body.issueUrl;
  const dependedIssueUrl = body.dependedIssueUrl;
  const projectItemId = body.projectItemId;
  const replaceExisting = body.replaceExisting === true;
  const elapsedActionResult = readConsoleElapsedTimeAction(body);
  if (elapsedActionResult !== null && isOperationResponse(elapsedActionResult))
    return elapsedActionResult;
  const elapsedAction = elapsedActionResult;
  if (!isNonEmptyString(issueUrl)) {
    return badRequest('issueUrl is required');
  }
  if (replaceExisting) {
    if (typeof dependedIssueUrl !== 'string') {
      return badRequest('dependedIssueUrl is required');
    }
  } else if (!isNonEmptyString(dependedIssueUrl)) {
    return badRequest('dependedIssueUrl is required');
  }
  {
    const repositoryReference = extractRepositoryReference(issueUrl);
    if (repositoryReference === null) {
      return badRequest('issueUrl must be a github issue or pull request url');
    }
    const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
      context,
      repositoryReference.owner,
      repositoryReference.repo,
    );
    if (repositoryFailure !== null) {
      return repositoryFailure;
    }
  }
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { project } = binding;
  if (project.dependedIssueUrlSeparatedByComma === null) {
    return badRequest(
      'project does not have a depended issue URL field configured',
    );
  }
  if (replaceExisting) {
    if (
      typeof dependedIssueUrl === 'string' &&
      dependedIssueUrl !== '' &&
      (await isNewDependedIssueUrlEntryRejected(
        context,
        issueUrl,
        splitDependedIssueUrlEntries(dependedIssueUrl),
      ))
    ) {
      return badRequest(
        'dependedIssueUrl must be a comma-separated list of https://github.com/{owner}/{repo}/issues/{number} or https://github.com/{owner}/{repo}/pull/{number} URLs',
      );
    }
    if (!isNonEmptyString(projectItemId)) {
      return badRequest('projectItemId is required');
    }
    const linkFailure = await rejectWhenUrlIsNotProjectItemUrl(
      context.resolveIssueRepository(issueUrl),
      project,
      issueUrl,
      projectItemId,
    );
    if (linkFailure !== null) {
      return linkFailure;
    }
    const issueRepository = context.resolveIssueRepository(issueUrl);
    const ownerSeen = await ownerSeenForProjectField(
      issueRepository,
      issueUrl,
      'dependedIssueUrls',
    );
    try {
      await runWithOwnerSeen(ownerSeen, () =>
        issueRepository.replaceDependedIssueUrlField(
          project,
          projectItemReference(issueUrl, projectItemId),
          dependedIssueUrl === '' ? null : dependedIssueUrl,
        ),
      );
    } catch (error) {
      if (!(error instanceof StaleProjectItemError)) throw error;
      return badRequest(
        `project item "${projectItemId}" no longer exists in GitHub`,
      );
    }
    return successAfterElapsedTimeComment(
      context.resolveIssueRepository(issueUrl),
      issueUrl,
      elapsedAction,
    );
  }
  if (!isNonEmptyString(dependedIssueUrl)) {
    return badRequest('dependedIssueUrl is required');
  }
  if (isNonEmptyString(projectItemId)) {
    const linkFailure = await rejectWhenUrlIsNotProjectItemUrl(
      context.resolveIssueRepository(issueUrl),
      project,
      issueUrl,
      projectItemId,
    );
    if (linkFailure !== null) {
      return linkFailure;
    }
  }
  const issueRepository = context.resolveIssueRepository(issueUrl);
  const ownerSeen = await ownerSeenForProjectField(
    issueRepository,
    issueUrl,
    'dependedIssueUrls',
  );
  await runWithOwnerSeen(ownerSeen, () =>
    issueRepository.setDependedIssueUrl(issueUrl, project, dependedIssueUrl),
  );
  return successAfterElapsedTimeComment(
    context.resolveIssueRepository(issueUrl),
    issueUrl,
    elapsedAction,
  );
};

export const handleDeleteAllComments = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const issueUrl = body.issueUrl;
  if (!isNonEmptyString(issueUrl)) {
    return badRequest('issueUrl is required');
  }
  const repositoryReference = extractRepositoryReference(issueUrl);
  if (repositoryReference === null) {
    return badRequest('issueUrl must be a github issue or pull request url');
  }
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    repositoryReference.owner,
    repositoryReference.repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  const issueRepository = context.resolveIssueRepository(issueUrl);
  const comments =
    (await issueRepository.getIssueOrPullRequestComments(issueUrl)) ?? [];
  await runWithOwnerSeen(
    { commentIds: comments.map((comment) => comment.id) },
    () => issueRepository.deleteAllCommentsByUrl(issueUrl),
  );
  return ok();
};

const removeFromConsoleLists = (
  context: ConsoleOperationContext,
  pjcode: string,
  projectItemId: string,
): void => {
  if (context.consoleDataOutputDir === null || !projectItemId) {
    return;
  }
  const consoleDataOutputDir = context.consoleDataOutputDir;
  const movedAtMs = Date.now();
  applyConsoleOwnerListMove(consoleDataOutputDir, pjcode, () => {
    removeItemFromConsoleLists(consoleDataOutputDir, pjcode, projectItemId);
    appendConsoleOwnerMove(consoleDataOutputDir, pjcode, {
      projectItemId,
      tabs: CONSOLE_OWNER_REMOVAL_TABS,
      movedAtMs,
    });
  });
};

const handleDeletedStoryItemsInBackground = async (
  context: ConsoleOperationContext,
  pjcode: string,
  storyOption: FieldOption,
  project: Project,
  storyFieldId: string,
  issueRepository: IssueRepository,
  storyObjectMap: StoryObjectMap,
  onCompleted?: (method: string, target: string) => void,
): Promise<void> => {
  const errors: unknown[] = [];
  const storyIssue = storyObjectMap.get(storyOption.id)?.storyIssue ?? null;
  if (storyIssue !== null) {
    try {
      await issueRepository.closeIssueByUrl(storyIssue.url, 'completed');
      onCompleted?.('closeIssueByUrl', storyIssue.url);
    } catch (e) {
      rethrowPressedRateLimit(e);
      console.error('Failed to close story issue after story deletion:', e);
    }
    try {
      removeFromConsoleLists(context, pjcode, storyIssue.itemId);
    } catch (error) {
      errors.push(error);
    }
  }
  const storyTasks = storyObjectMap.get(storyOption.id)?.issues ?? [];
  for (const task of storyTasks) {
    if (!task.isClosed && !task.isPr) {
      try {
        await issueRepository.clearProjectField(project, storyFieldId, task);
        onCompleted?.('clearProjectField', task.url);
      } catch (e) {
        rethrowPressedRateLimit(e);
        console.error(
          `Failed to clear story field on task after story deletion: ${task.url}`,
          e,
        );
      }
      try {
        removeFromConsoleLists(context, pjcode, task.itemId);
      } catch (error) {
        errors.push(error);
      }
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      'Failed to remove deleted story items from console lists',
    );
  }
};

const replayDeletedStoryItemsInBackground = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const followUp = body.__deleteStoryFollowUp;
  if (!isRecord(followUp))
    return badRequest('delete story follow-up is invalid');
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) return binding;
  const projectOwner = extractProjectOwner(binding.project.url);
  if (projectOwner === null) {
    return badGateway('cannot determine project owner from project URL');
  }
  const issueRepository = context.resolveIssueRepository(
    `https://github.com/${projectOwner}/${projectOwner}/issues/0`,
  );
  const completedWrites = Array.isArray(body.__completedWrites)
    ? body.__completedWrites.filter(isRecord)
    : [];
  const completedWriteMatches = (method: string, target: string): boolean =>
    completedWrites.some((write) => {
      if (write.method !== method || typeof write.argsJson !== 'string') {
        return false;
      }
      try {
        const args: unknown = JSON.parse(write.argsJson);
        return (
          Array.isArray(args) &&
          args.some(
            (argument) =>
              argument === target ||
              (isRecord(argument) && argument.url === target),
          )
        );
      } catch {
        return false;
      }
    });
  const storyIssue = followUp.storyIssue;
  const recordChanged = async (
    target: string,
    field: string,
    seen: unknown,
    live: unknown,
  ): Promise<ConsoleOperationResponse> => {
    await issueRepository.createCommentByUrl(
      target,
      `The operation queued because of the GitHub rate limit was not sent because the item had changed. Route: /api/deletestory; changed field: ${field}; value seen: ${JSON.stringify(seen)}; live value: ${JSON.stringify(live)}; press time: ${typeof body.acceptedAt === 'string' ? body.acceptedAt : ''}.`,
    );
    return ok();
  };
  if (
    isRecord(storyIssue) &&
    typeof storyIssue.url === 'string' &&
    !completedWriteMatches('closeIssueByUrl', storyIssue.url)
  ) {
    const issue = await issueRepository.getIssueByUrl(storyIssue.url, {
      bypassCache: true,
    });
    if (issue !== null && issue.state !== storyIssue.state) {
      return recordChanged(
        storyIssue.url,
        'deleteStoryFollowUpState',
        storyIssue.state,
        issue.state,
      );
    }
    await issueRepository.closeIssueByUrl(storyIssue.url, 'completed');
  }
  const fieldId = followUp.fieldId;
  const tasks = followUp.tasks;
  if (typeof fieldId !== 'string' || !Array.isArray(tasks)) return ok();
  for (const task of tasks) {
    if (
      !isRecord(task) ||
      typeof task.url !== 'string' ||
      completedWriteMatches('clearProjectField', task.url)
    )
      continue;
    const issue = await issueRepository.getIssueByUrl(task.url, {
      bypassCache: true,
    });
    if (issue !== null) {
      if (issue.story !== task.story) {
        return recordChanged(
          task.url,
          `deleteStoryFollowUpTask:${task.url}`,
          task.story,
          issue.story,
        );
      }
      await issueRepository.clearProjectField(binding.project, fieldId, issue);
    }
  }
  return ok();
};

// Background story cleanup changes issues after the response has been sent, so
// the lists the first rebuild read may still show the state before that
const refetchIssuesAfterBackgroundCleanup = async (
  context: ConsoleOperationContext,
  project: Project,
): Promise<void> => {
  const projectOwner = extractProjectOwner(project.url);
  if (projectOwner === null) {
    throw new Error(
      `cannot determine project owner from project URL ${project.url}`,
    );
  }
  await context
    .resolveIssueRepository(
      `https://github.com/${projectOwner}/${projectOwner}/issues/0`,
    )
    .getAllIssues(project.id, { refresh: true });
};

const rebuildConsoleListsAfterBackgroundCleanup = (
  context: ConsoleOperationContext,
  pjcode: string,
  project: Project,
  backgroundTask: Promise<void>,
): void => {
  backgroundTask
    .then(() => refetchIssuesAfterBackgroundCleanup(context, project))
    .then(() =>
      runStoryWriteExclusively(async () => {
        await context.rebuildConsoleLists?.(pjcode, project, {
          refreshIssues: false,
        });
      }),
    )
    .catch((error: unknown) => {
      console.error(
        `Failed to rebuild the console lists after the background story cleanup for ${pjcode}:`,
        error,
      );
    });
};

const handleDeleteStoryUnlocked = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (body.__deleteStoryFollowUp !== undefined) {
    return replayDeletedStoryItemsInBackground(context, body);
  }
  if (context.resolveProjectRepository === null) {
    return badGateway('project repository is not configured');
  }
  const storyOptionId = body.storyOptionId;
  if (!isNonEmptyString(storyOptionId)) {
    return badRequest('storyOptionId is required');
  }
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { pjcode, project } = binding;
  if (project.story === null) {
    return badRequest('project does not have a story field');
  }
  const projectStory = project.story;
  if (projectStory.workflowManagementStory.id === storyOptionId) {
    return badRequest('cannot delete the workflow management story');
  }
  const projectOwner = extractProjectOwner(project.url);
  if (projectOwner === null) {
    return badGateway('cannot determine project owner from project URL');
  }
  const projectRepository = context.resolveProjectRepository(project.url);
  const proxyUrl = `https://github.com/${projectOwner}/${projectOwner}/issues/0`;
  const issueRepository = context.resolveIssueRepository(proxyUrl);
  const [resolved, cachedStoryObjectMap, freshIssuesResult] = await Promise.all(
    [
      resolveFreshStoryOption(
        projectRepository,
        project,
        storyOptionId,
        `story option "${storyOptionId}" not found in project`,
      ),
      issueRepository.getStoryObjectMap(project),
      issueRepository.getAllIssues(project.id, { refresh: true }),
    ],
  );
  if (isOperationResponse(resolved)) {
    return resolved;
  }
  const { storyOption, freshStories, projectWithFreshStoryFieldId } = resolved;
  const freshStoryObjectMap = buildStoryObjectMap({
    project: projectWithFreshStoryFieldId,
    issues: freshIssuesResult.issues,
  });
  const storyObjectMap: StoryObjectMap = new Map(freshStoryObjectMap);
  const freshStoryObject = freshStoryObjectMap.get(storyOption.id);
  if (freshStoryObject !== undefined) {
    const cachedStoryObject = cachedStoryObjectMap.get(storyOption.id);
    const freshIssueUrls = new Set(
      (freshIssuesResult.issues ?? [])
        .filter((issue) => typeof issue.storyOptionId === 'string')
        .map((issue) => issue.url),
    );
    const cachedIssues = (cachedStoryObject?.issues ?? []).filter(
      (issue) => !freshIssueUrls.has(issue.url),
    );
    storyObjectMap.set(storyOption.id, {
      ...freshStoryObject,
      issues: [...(freshStoryObject.issues ?? []), ...cachedIssues],
      storyIssue: cachedStoryObject?.storyIssue ?? null,
    });
  }
  const filteredStories = freshStories.filter((s) => s.id !== storyOptionId);
  await projectRepository.updateStoryList(
    projectWithFreshStoryFieldId,
    filteredStories,
  );
  context.invalidateProject?.(pjcode);
  const completedWrites: Record<string, unknown>[] = [];
  const savedStoryIssue =
    storyObjectMap.get(storyOption.id)?.storyIssue ?? null;
  const followUp = {
    __deleteStoryFollowUp: {
      fieldId: projectWithFreshStoryFieldId.story.fieldId,
      storyIssue:
        savedStoryIssue === null
          ? null
          : { url: savedStoryIssue.url, state: savedStoryIssue.state },
      tasks: (storyObjectMap.get(storyOption.id)?.issues ?? [])
        .filter((task) => !task.isClosed && !task.isPr)
        .map((task) => ({ url: task.url, story: task.story })),
    },
    __completedWrites: completedWrites,
  };
  body.__deleteStoryFollowUp = followUp.__deleteStoryFollowUp;
  body.__completedWrites = completedWrites;
  const backgroundTask = handleDeletedStoryItemsInBackground(
    context,
    pjcode,
    storyOption,
    projectWithFreshStoryFieldId,
    projectWithFreshStoryFieldId.story.fieldId,
    issueRepository,
    storyObjectMap,
    (method, target) =>
      completedWrites.push({
        method,
        argsJson: JSON.stringify([target]),
        result: null,
      }),
  );
  backgroundTask.catch((e) =>
    console.error('Background delete story cleanup failed:', e),
  );
  rebuildConsoleListsAfterBackgroundCleanup(
    context,
    pjcode,
    project,
    backgroundTask,
  );
  const finished = await finishStoryWrite(
    context,
    pjcode,
    project,
    filteredStories,
  );
  if (finished.statusCode !== 200) {
    return finished;
  }
  return {
    statusCode: 200,
    body: finished.body,
    backgroundTask,
    replayBody: followUp,
  };
};

export const handleDeleteStory = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  enqueueStoryChange(context, body, 'delete');

export const handleIssueRename = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const issueUrl = body.issueUrl;
  const newTitle = body.newTitle;
  if (!isNonEmptyString(issueUrl)) {
    return badRequest('issueUrl is required');
  }
  if (!isNonEmptyString(newTitle)) {
    return badRequest('newTitle is required');
  }
  const repositoryReference = extractRepositoryReference(issueUrl);
  if (repositoryReference === null) {
    return badRequest('issueUrl must be a github issue or pull request url');
  }
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    repositoryReference.owner,
    repositoryReference.repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  const issueRepository = context.resolveIssueRepository(issueUrl);
  const issue = await readIssueForWritePreRead(issueRepository, issueUrl);
  if (issue === null) {
    return { statusCode: 404, body: { error: 'issue not found' } };
  }
  const seenTitle =
    typeof body.seenTitle === 'string' ? body.seenTitle : issue.title;
  const updateResult = await runWithOwnerSeen({ title: seenTitle }, () =>
    issueRepository.updateIssueTitle(issue, newTitle),
  );
  return isQueuedRateLimitWriteResult(updateResult)
    ? { statusCode: 200, body: { ok: true, queued: true } }
    : ok();
};

export const handleIssueBodyUpdate = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const issueUrl = body.issueUrl;
  const newBody = body.body;
  if (!isNonEmptyString(issueUrl)) {
    return badRequest('issueUrl is required');
  }
  if (typeof newBody !== 'string') {
    return badRequest('body is required');
  }
  const repositoryReference = extractRepositoryReference(issueUrl);
  if (repositoryReference === null) {
    return badRequest('issueUrl must be a github issue or pull request url');
  }
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    repositoryReference.owner,
    repositoryReference.repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  const issueRepository = context.resolveIssueRepository(issueUrl);
  const issueForWrite = await readIssueForWritePreRead(
    issueRepository,
    issueUrl,
  );
  let currentIssue =
    body.issueBodyUpdateFromOutbox === true
      ? await issueRepository.getIssueByUrl(issueUrl, { bypassCache: true })
      : issueForWrite;
  if (issueForWrite === null || currentIssue === null) {
    return { statusCode: 404, body: { error: 'issue not found' } };
  }
  const outbox = context.attachmentOutbox;
  const resolution =
    outbox === undefined
      ? { ids: [], pending: false, text: newBody }
      : body.issueBodyUpdateFromOutbox === true
        ? await outbox.resolveText(currentIssue.body)
        : await outbox.resolveText(newBody);
  if (
    body.issueBodyUpdateFromOutbox === true &&
    !hasPendingAttachmentLine(
      currentIssue.body,
      Array.isArray(body.attachmentIds)
        ? body.attachmentIds.filter(
            (id): id is string => typeof id === 'string',
          )
        : [],
    )
  ) {
    if (body.awaitingPostedText === true)
      return {
        statusCode: 409,
        body: { ok: false, error: 'posted text not applied yet' },
      };
    return ok();
  }
  if (body.issueBodyUpdateFromOutbox === true && outbox !== undefined) {
    await outbox.resolveTextAfterUploads(currentIssue.body, 1_000);
    const rereadIssue = await issueRepository.getIssueByUrl(issueUrl, {
      bypassCache: true,
    });
    if (rereadIssue === null) {
      return { statusCode: 404, body: { error: 'issue not found' } };
    }
    currentIssue = rereadIssue;
  }
  const postedText = resolution.text;
  const deferredResolution =
    body.issueBodyUpdateFromOutbox === true && outbox !== undefined
      ? await outbox.resolveText(currentIssue.body)
      : resolution;
  const resolvedPostedText = deferredResolution.text;
  const updateResult =
    body.issueBodyUpdateFromOutbox === true
      ? await runWithOwnerSeen({ body: currentIssue.body }, () =>
          issueRepository.updateIssueBody(issueForWrite, resolvedPostedText),
        )
      : await postTextWithAttachmentUpdates(
          context,
          issueUrl,
          postedText,
          [{ kind: 'issueBody' }],
          async () => {
            const result = await runWithOwnerSeen(
              { body: currentIssue.body },
              () => issueRepository.updateIssueBody(issueForWrite, postedText),
            );
            return {
              result,
              targets: [
                {
                  kind: 'issueBody',
                  awaitingPostedText: isQueuedRateLimitWriteResult(result),
                },
              ],
            };
          },
        );
  return isQueuedRateLimitWriteResult(updateResult)
    ? { statusCode: 200, body: { ok: true, queued: true } }
    : ok();
};

export const handleIssueCommentBodyUpdate = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const issueUrl = body.issueUrl;
  const commentId = body.commentId;
  const newBody = body.body;
  const isDeferredAttachmentUpdate = body.commentBodyUpdateFromOutbox === true;
  const deferredAttachmentIds = Array.isArray(body.attachmentIds)
    ? body.attachmentIds.filter((id): id is string => typeof id === 'string')
    : [];
  if (!isNonEmptyString(issueUrl)) {
    return badRequest('issueUrl is required');
  }
  if (!isDeferredAttachmentUpdate && !isPositiveInteger(commentId)) {
    return badRequest('commentId is required');
  }
  if (
    isDeferredAttachmentUpdate &&
    !isPositiveInteger(commentId) &&
    deferredAttachmentIds.length === 0
  ) {
    return badRequest('comment identity is required');
  }
  if (!isDeferredAttachmentUpdate && typeof newBody !== 'string') {
    return badRequest('body is required');
  }
  const repositoryReference = extractRepositoryReference(issueUrl);
  if (repositoryReference === null) {
    return badRequest('issueUrl must be a github issue or pull request url');
  }
  const repositoryFailure = rejectWhenRepositoryIsNotConfigured(
    context,
    repositoryReference.owner,
    repositoryReference.repo,
  );
  if (repositoryFailure !== null) {
    return repositoryFailure;
  }
  const issueRepository = context.resolveIssueRepository(issueUrl);
  const issue = isDeferredAttachmentUpdate
    ? await issueRepository.getIssueByUrl(issueUrl, { bypassCache: true })
    : await issueRepository.getIssueByUrl(issueUrl);
  if (issue === null) {
    return { statusCode: 404, body: { error: 'issue not found' } };
  }
  let resolution =
    context.attachmentOutbox === undefined
      ? {
          ids: [],
          pending: false,
          text: typeof newBody === 'string' ? newBody : '',
        }
      : typeof newBody === 'string'
        ? await context.attachmentOutbox.resolveText(newBody)
        : { ids: deferredAttachmentIds, pending: true, text: '' };
  let commentBody = typeof newBody === 'string' ? newBody : '';
  let currentCommentId = isPositiveInteger(commentId) ? commentId : null;
  if (isDeferredAttachmentUpdate) {
    const attachmentOutbox = context.attachmentOutbox;
    if (attachmentOutbox === undefined) return ok();
    const commentsValue =
      body.commentKind === 'review'
        ? await issueRepository.listPullRequestReviewComments(issueUrl)
        : await issueRepository.getIssueOrPullRequestComments(issueUrl, {
            bypassCache: true,
          });
    const comments = commentsValue;
    const currentComment: { id?: number; body: string } | undefined =
      comments.find((comment) =>
        Number.isInteger(commentId)
          ? comment.id === commentId
          : deferredAttachmentIds.length > 0 &&
            deferredAttachmentIds.every((id) =>
              comment.body.includes(`server-attachment:${id}`),
            ),
      );
    if (currentComment === undefined) {
      return { statusCode: 404, body: { error: 'comment not found' } };
    }
    if (
      typeof currentComment.id !== 'number' ||
      !Number.isInteger(currentComment.id)
    ) {
      return { statusCode: 404, body: { error: 'comment not found' } };
    }
    currentCommentId = currentComment.id;
    commentBody = currentComment.body;
    if (!hasPendingAttachmentLine(commentBody, deferredAttachmentIds)) {
      return ok();
    }
    resolution = await attachmentOutbox.resolveText(commentBody);
  }
  if (resolution.pending && context.attachmentOutbox !== undefined) {
    const boundedResolution =
      await context.attachmentOutbox.resolveTextAfterUploads(
        commentBody,
        1_000,
      );
    if (!boundedResolution.pending) resolution = boundedResolution;
  }
  if (isDeferredAttachmentUpdate && context.attachmentOutbox !== undefined) {
    const latestComments =
      body.commentKind === 'review'
        ? await issueRepository.listPullRequestReviewComments(issueUrl)
        : await issueRepository.getIssueOrPullRequestComments(issueUrl, {
            bypassCache: true,
          });
    const latestComment = latestComments.find((comment) =>
      currentCommentId !== null
        ? comment.id === currentCommentId
        : deferredAttachmentIds.every((id) =>
            comment.body.includes(`server-attachment:${id}`),
          ),
    );
    if (latestComment === undefined) {
      return { statusCode: 404, body: { error: 'comment not found' } };
    }
    if (typeof latestComment.id !== 'number') {
      return { statusCode: 404, body: { error: 'comment not found' } };
    }
    currentCommentId = latestComment.id;
    commentBody = latestComment.body;
    resolution = await context.attachmentOutbox.resolveText(commentBody);
  }
  if (currentCommentId === null) {
    return badRequest('comment identity is required');
  }
  const postedText = resolution.text;
  const updateComment = () =>
    issueRepository.updateIssueCommentBody(
      {
        org: repositoryReference.owner,
        repo: repositoryReference.repo,
        commentId: currentCommentId,
      },
      postedText,
    );
  if (isDeferredAttachmentUpdate) {
    await updateComment();
  } else {
    await postTextWithAttachmentUpdates(
      context,
      issueUrl,
      postedText,
      [
        {
          kind: body.commentKind === 'review' ? 'review' : 'issue',
          id: currentCommentId,
        },
      ],
      async () => ({
        result: await updateComment(),
        targets: [
          {
            kind: body.commentKind === 'review' ? 'review' : 'issue',
            id: currentCommentId,
          },
        ],
      }),
    );
  }
  return ok();
};

const handleRenamedStoryIssueInBackground = async (
  issueRepository: IssueRepository,
  project: Project,
  storyOptionId: string,
  newName: string,
): Promise<void> => {
  try {
    const storyObjectMap = await issueRepository.getStoryObjectMap(project);
    const storyIssue = storyObjectMap.get(storyOptionId)?.storyIssue ?? null;
    if (storyIssue === null) {
      return;
    }
    await issueRepository.updateIssue({ ...storyIssue, title: newName });
  } catch (e) {
    console.error('Background story issue rename failed:', e);
  }
};

const handleStoryRenameUnlocked = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (context.resolveProjectRepository === null) {
    return badGateway('project repository is not configured');
  }
  const storyOptionId = body.storyOptionId;
  const newName = body.newName;
  if (!isNonEmptyString(storyOptionId)) {
    return badRequest('storyOptionId is required');
  }
  if (!isNonEmptyString(newName)) {
    return badRequest('newName is required');
  }
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { pjcode, project } = binding;
  if (project.story === null) {
    return badRequest('project does not have a story field');
  }
  const projectRepository = context.resolveProjectRepository(project.url);
  const resolved = await resolveFreshStoryOption(
    projectRepository,
    project,
    storyOptionId,
    `story option "${storyOptionId}" not found in project`,
  );
  if (isOperationResponse(resolved)) {
    return resolved;
  }
  const { freshStories, projectWithFreshStoryFieldId } = resolved;
  const projectOwner = extractProjectOwner(project.url);
  if (projectOwner === null) {
    return badGateway('cannot determine project owner from project URL');
  }
  const proxyUrl = `https://github.com/${projectOwner}/${projectOwner}/issues/0`;
  const issueRepository = context.resolveIssueRepository(proxyUrl);
  const renamedStories = freshStories.map((s) =>
    s.id === storyOptionId ? { ...s, name: newName } : s,
  );
  await projectRepository.updateStoryList(
    projectWithFreshStoryFieldId,
    renamedStories,
  );
  context.invalidateProject?.(pjcode);
  const backgroundTask = handleRenamedStoryIssueInBackground(
    issueRepository,
    project,
    storyOptionId,
    newName,
  );
  rebuildConsoleListsAfterBackgroundCleanup(
    context,
    pjcode,
    project,
    backgroundTask,
  );
  const finished = await finishStoryWrite(
    context,
    pjcode,
    project,
    renamedStories,
  );
  if (finished.statusCode !== 200) {
    return finished;
  }
  return { statusCode: 200, body: finished.body, backgroundTask };
};

export const handleStoryRename = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  enqueueStoryChange(context, body, 'rename');

const handleStoryUpdateDescriptionUnlocked = async (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (context.resolveProjectRepository === null) {
    return badGateway('project repository is not configured');
  }
  const storyOptionId = body.storyOptionId;
  const description = body.description;
  if (!isNonEmptyString(storyOptionId)) {
    return badRequest('storyOptionId is required');
  }
  if (typeof description !== 'string') {
    return badRequest('description is required');
  }
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { pjcode, project } = binding;
  if (project.story === null) {
    return badRequest('project does not have a story field');
  }
  const projectRepository = context.resolveProjectRepository(project.url);
  const resolved = await resolveFreshStoryOption(
    projectRepository,
    project,
    storyOptionId,
    `story option "${storyOptionId}" not found in project`,
  );
  if (isOperationResponse(resolved)) {
    return resolved;
  }
  const { freshStories, projectWithFreshStoryFieldId } = resolved;
  const updatedStories = freshStories.map((s) =>
    s.id === storyOptionId ? { ...s, description } : s,
  );
  await projectRepository.updateStoryList(
    projectWithFreshStoryFieldId,
    updatedStories,
  );
  return finishStoryWrite(context, pjcode, project, updatedStories);
};

export const handleStoryUpdateDescription = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> =>
  enqueueStoryChange(context, body, 'description');

export const handleTimer = (
  context: ConsoleOperationContext,
  body: Record<string, unknown>,
): ConsoleOperationResponse => {
  const pjcode = body.pjcode;
  if (!isNonEmptyString(pjcode)) {
    return badRequest('pjcode is required');
  }
  if (!context.isPjcodeConfigured(pjcode)) {
    return badRequest('pjcode is not configured');
  }
  const consoleDataOutputDir = context.consoleDataOutputDir;
  if (consoleDataOutputDir === null) {
    return badGateway('consoleDataOutputDir is not configured');
  }
  if (body.action === 'stop') {
    deleteProjectTimer(consoleDataOutputDir, pjcode);
    return ok();
  }
  const durationSeconds = body.durationSeconds;
  if (
    typeof durationSeconds !== 'number' ||
    !Number.isInteger(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return badRequest('durationSeconds must be a positive integer');
  }
  writeProjectTimer(consoleDataOutputDir, pjcode, {
    startedAt: new Date().toISOString(),
    durationSeconds,
  });
  return ok();
};

export const handleProjectMaxPreparingUpdate = async (
  context: ConsoleOperationContext,
  resolveGithubToken: ((owner: string) => string) | null,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  if (resolveGithubToken === null) {
    return badGateway('github token is not configured');
  }
  const count = body.maximumPreparingIssuesCount;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
    return badRequest(
      'maximumPreparingIssuesCount must be a non-negative integer',
    );
  }
  const binding = await resolveBinding(context, body);
  if (isOperationResponse(binding)) {
    return binding;
  }
  const { project } = binding;
  const projectOwner = extractProjectOwner(project.url);
  if (projectOwner === null) {
    return badGateway('cannot determine project owner from project URL');
  }
  const githubToken = resolveGithubToken(projectOwner);
  try {
    const updateReadme = async (token: string): Promise<void> => {
      const existingReadme = await fetchProjectReadme(project.url, token);
      const updatedReadme = setProjectReadmeMaxPreparingIssuesCount(
        existingReadme ?? '',
        count,
      );
      await updateProjectV2Readme(project.id, updatedReadme, token);
    };
    await runWithRateLimitFallback(
      () => updateReadme(githubToken),
      () =>
        (context.resolveGithubTokenCandidates?.(projectOwner) ?? [])
          .filter((token) => token !== githubToken)
          .map((token) => () => updateReadme(token)),
    );
  } catch (error) {
    rethrowPressedRateLimit(error);
    return badGateway(
      error instanceof Error
        ? error.message
        : 'failed to update project README',
    );
  }
  return ok();
};
